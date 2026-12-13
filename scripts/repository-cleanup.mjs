import { lstat } from "node:fs/promises";
import { resolve } from "node:path";
import { cleanupLocalBranches, defaultFindPulls } from "./branch-cleanup.mjs";
import { cleanupItem, firstLine, slash } from "./cleanup-items.mjs";
import { canonical, cleanupWorktrees, defaultGit, parseWorktrees } from "./worktree-cleanup.mjs";
import { trimIdleSlots } from "./pool-cleanup.mjs";
import { defaultPool, readCleanupIdleSlots, SETTINGS_FILE } from "./worktree-pool.mjs";

/**
 * `delivery cleanup`: safe maintenance of one repository on this machine.
 *
 * Phases, in order: merged task worktrees, local branches whose upstream is gone, the primary default branch,
 * idle pool slots beyond the warm reserve. Preview is the default;
 * `apply` acts. Every resource that is looked at becomes one item with an action, a result and a reason, so
 * what is left alone is always named.
 *
 * Invariant: `only` (`--path`) limits every destructive phase to that one task. Repository-wide phases are
 * then reported as `out-of-scope` and act on nothing.
 */
export async function cleanupRepository({ cwd = process.cwd(), apply = false, only = null, git = defaultGit,
  findPulls = defaultFindPulls, findMergedPull, remove, pool = defaultPool, settingsFile = SETTINGS_FILE, now = Date.now() } = {}) {
  const worktrees = parseWorktrees(await git(cwd, ["worktree", "list", "--porcelain"]));
  const primary = worktrees[0];
  if (!primary) throw new Error("not inside a Git repository");
  const report = {
    version: 1, repository: { root: slash(primary.path), defaultBranch: null }, mode: apply ? "apply" : "preview",
    scope: { worktree: only ? slash(await canonical(resolve(cwd, only))) : null }, status: "ok", phases: {}, items: [], errors: [],
  };
  const error = (phase, message) => { report.errors.push({ phase, message }); report.phases[phase] = "error"; };

  // Phase: task worktrees (today's merged-worktree cleanup), always scoped by `only`.
  try {
    const worktreeReport = await cleanupWorktrees({ cwd, apply, only, git, pool,
      ...(findMergedPull ? { findMergedPull } : {}), ...(remove ? { remove } : {}) });
    for (const result of worktreeReport.results) report.items.push(worktreeItem(result));
    report.phases.worktrees = "done";
  } catch (failure) { error("worktrees", firstLine(failure)); }

  // Remote facts every repository-wide phase needs: a fresh, pruned view of origin and its default branch.
  let remote = { available: false, reason: "out-of-scope" };
  if (!only) remote = await readRemote({ git, primary: primary.path, error });
  report.repository.defaultBranch = remote.defaultBranch ?? null;

  // Phase: local branches whose upstream is gone.
  if (only) report.phases.branches = "out-of-scope";
  else if (!remote.available) report.phases.branches = remote.failed ? "skipped" : "unavailable";
  else {
    try {
      // A branch checked out in a worktree is that worktree's item; it is never selected here.
      const branches = await cleanupLocalBranches({ primary: primary.path, defaultBranch: remote.defaultBranch, apply, git, findPulls });
      report.items.push(...branches.filter(item => item.reasonCode !== "checked-out"));
      report.phases.branches = "done";
    } catch (failure) { error("branches", firstLine(failure)); }
  }

  // Phase: the primary checkout's default branch, advanced only by a pure fast-forward.
  if (only) report.phases.default = "out-of-scope";
  else if (!remote.available) report.phases.default = remote.failed ? "skipped" : "unavailable";
  else {
    try {
      report.items.push(await updateDefault({ primary, defaultBranch: remote.defaultBranch, apply, git }));
      report.phases.default = "done";
    } catch (failure) { error("default", firstLine(failure)); }
  }

  // Phase: idle pool slots beyond the machine's warm reserve.
  report.pool = { inspected: false, total: 0, leased: 0, idle: 0, keepIdle: null, trimmed: 0 };
  if (only) report.phases.pool = "out-of-scope";
  else {
    try {
      const keepIdle = await readCleanupIdleSlots(settingsFile);
      const trimmed = await trimIdleSlots({ worktrees: parseWorktrees(await git(cwd, ["worktree", "list", "--porcelain"])), apply, pool, keepIdle, git, now });
      report.pool = trimmed.summary;
      mergeSlotItems(report, trimmed.items);
      report.phases.pool = trimmed.summary.inspected ? "done" : "not-used";
    } catch (failure) { error("pool", firstLine(failure)); }
  }

  finishStatus(report);
  return report;
}

/**
 * The pool phase knows each slot; the worktree phase already named the leased ones by their task. A leased slot's
 * holder, lease time, age and processes are added to its worktree item; an idle slot is the pool phase's alone.
 */
function mergeSlotItems(report, slotItems) {
  const samePlace = (left, right) => left && right && (process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right);
  report.items = report.items.filter(item => !(item.reasonCode === "idle-slot" && slotItems.some(slot => samePlace(slot.path, item.path))));
  for (const slot of slotItems) {
    const task = slot.reasonCode === "leased" && report.items.find(item => item.kind === "slot" && samePlace(item.path, slot.path));
    if (task) Object.assign(task, { holder: slot.holder, leasedAt: slot.leasedAt, ageSeconds: slot.ageSeconds, processes: slot.processes });
    else report.items.push(slot);
  }
}

/**
 * Fast-forward the local default branch in the primary checkout to freshly fetched origin.
 *
 * Invariant: only when the primary checkout is on the default branch, holds no tracked, staged or untracked
 * change, has no merge, rebase, cherry-pick or revert in progress, and local is an ancestor of origin.
 * Otherwise the counts and the refusal are reported. Never stash, switch, reset or rebase; a task checkout
 * is never touched.
 */
export async function updateDefault({ primary, defaultBranch, apply, git }) {
  const base = { kind: "default", name: defaultBranch, path: slash(primary.path), upstream: `origin/${defaultBranch}` };
  const keep = (reasonCode, reason, extra = {}) => cleanupItem({ ...base, action: "keep", result: "kept", reasonCode, reason, ...extra });
  const origin = await revParse(git, primary.path, `refs/remotes/origin/${defaultBranch}`);
  if (!origin) return cleanupItem({ ...base, action: "keep", result: "failed", reasonCode: "default-origin-missing", reason: `origin/${defaultBranch} is missing after the fetch` });
  const local = await revParse(git, primary.path, `refs/heads/${defaultBranch}`);
  if (!local) return keep("default-missing", `there is no local ${defaultBranch} branch; it is not created`, { policy: true });
  const count = async range => Number.parseInt((await git(primary.path, ["rev-list", "--count", range])).trim(), 10);
  const ahead = await count(`${origin}..${local}`), behind = await count(`${local}..${origin}`);
  const counts = { head: local, ahead, behind };
  if (behind === 0) return cleanupItem({ ...base, ...counts, action: "none", result: "unchanged", reasonCode: ahead ? "default-ahead" : "up-to-date",
    reason: ahead ? `${ahead} local commit${ahead === 1 ? "" : "s"} not on origin` : "up to date with origin" });
  if (ahead) return keep("default-diverged", `${ahead} local commit${ahead === 1 ? "" : "s"} not on origin and ${behind} behind; only a fast-forward is ever done`, counts);
  if (primary.branch !== defaultBranch) {
    return keep("primary-not-on-default", `the primary checkout is on ${primary.branch ?? "a detached HEAD"}, not ${defaultBranch}; ${behind} behind`, counts);
  }
  const operation = await operationInProgress(git, primary.path);
  if (operation) return keep("operation-in-progress", `a ${operation} is in progress in the primary checkout; ${behind} behind`, counts);
  if ((await git(primary.path, ["status", "--porcelain", "--untracked-files=all"])).trim()) {
    return keep("primary-dirty", `the primary checkout has uncommitted or untracked files; ${behind} behind`, counts);
  }
  const reason = `${behind} commit${behind === 1 ? "" : "s"} behind origin`;
  if (!apply) return cleanupItem({ ...base, ...counts, action: "fast-forward", result: "planned", reasonCode: "default-behind", reason });
  try {
    await git(primary.path, ["merge", "--ff-only", "--quiet", origin]);
    return cleanupItem({ ...base, ...counts, head: origin, action: "fast-forward", result: "applied", reasonCode: "default-behind", reason });
  } catch (failure) {
    return cleanupItem({ ...base, ...counts, action: "fast-forward", result: "failed", reasonCode: "fast-forward-failed", reason: `fast-forward failed: ${firstLine(failure)}` });
  }
}

const OPERATIONS = [["MERGE_HEAD", "merge"], ["rebase-merge", "rebase"], ["rebase-apply", "rebase"], ["CHERRY_PICK_HEAD", "cherry-pick"], ["REVERT_HEAD", "revert"]];

async function operationInProgress(git, cwd) {
  for (const [file, name] of OPERATIONS) {
    const path = (await git(cwd, ["rev-parse", "--git-path", file])).trim();
    if (await present(resolve(cwd, path))) return name;
  }
  return null;
}

async function present(path) {
  try { await lstat(path); return true; } catch { return false; }
}

async function revParse(git, cwd, ref) {
  try { return (await git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).trim() || null; } catch { return null; }
}

/**
 * `git fetch --prune origin` (remote-tracking metadata only) and the remote's default branch.
 * Invariant: a failed fetch is an error, never proof that an upstream is gone; the phases that need it are skipped.
 */
async function readRemote({ git, primary, error }) {
  try { await git(primary, ["remote", "get-url", "origin"]); } catch { return { available: false, reason: "no origin remote" }; }
  try { await git(primary, ["fetch", "--quiet", "--prune", "origin"]); } catch (failure) {
    error("fetch", `git fetch --prune origin failed: ${firstLine(failure)}`);
    return { available: false, failed: true };
  }
  try {
    // Rationale: origin's HEAD symref is the repository's default branch on GitHub; never assume a name.
    const listed = await git(primary, ["ls-remote", "--symref", "origin", "HEAD"]);
    const defaultBranch = /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(listed)?.[1];
    if (!defaultBranch) throw new Error("origin does not name its default branch (HEAD)");
    return { available: true, defaultBranch };
  } catch (failure) {
    error("fetch", `could not read origin's default branch: ${firstLine(failure)}`);
    return { available: false, failed: true };
  }
}

function worktreeItem(result) {
  const removing = result.action === "remove";
  return cleanupItem({ kind: result.pooled ? "slot" : "worktree", name: result.branch, path: slash(result.path), pull: result.pull ?? null,
    action: removing ? (result.pooled ? "return" : "remove") : "keep",
    result: removing ? (result.removed ? "applied" : "planned") : result.failed ? "failed" : "kept",
    reasonCode: result.reasonCode ?? null, reason: result.reason, policy: Boolean(result.policy),
    prunable: Boolean(result.prunable), locked: Boolean(result.locked) });
}

function finishStatus(report) {
  const failed = report.items.some(item => item.result === "failed");
  if (report.errors.length || failed) {
    const acted = report.items.some(item => item.result === "applied");
    report.status = acted || failed ? "partial" : "error";
  }
}

const ACTED = {
  applied: { delete: "deleted", remove: "removed", return: "returned", "fast-forward": "fast-forwarded", destroy: "destroyed" },
  planned: { delete: "would delete", remove: "would remove", return: "would return", "fast-forward": "would fast-forward", destroy: "would destroy" },
};

/** A leased slot's holder, age and running processes, for a reader deciding whether to finish it. */
function lease(item) {
  if (!item.leasedAt) return "";
  const age = item.ageSeconds == null ? "for an unknown time" : `for ${duration(item.ageSeconds)}`;
  const processes = item.processes?.length ? `, running ${item.processes.join(", ")}` : "";
  return ` [leased by ${item.holder ?? "an unnamed holder"} ${age} since ${item.leasedAt}${processes}]`;
}

export function duration(seconds) {
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
  if (seconds < 172800) return `${Math.round(seconds / 3600)}h`;
  return `${Math.round(seconds / 86400)}d`;
}

/** The report for a reader: what was done, what would be done, and what is left alone with its reason. */
export function formatCleanup(report) {
  const lines = [];
  const name = item => `${item.kind} ${item.name ?? item.path ?? ""}${item.kind !== "branch" && item.path && item.name ? ` (${item.path})` : ""}`;
  for (const item of report.items.filter(item => item.action !== "keep" && item.action !== "none")) {
    lines.push(`${ACTED[item.result]?.[item.action] ?? `${item.action} ${item.result}`} ${name(item)}: ${item.reason}`);
  }
  for (const item of report.items.filter(item => item.action === "none")) lines.push(`${name(item)}: ${item.reason}${lease(item)}`);
  const kept = report.items.filter(item => item.action === "keep");
  if (kept.length) {
    lines.push("Left alone:");
    for (const item of kept) lines.push(`  ${name(item)}: ${item.reason}${item.result === "failed" ? " (failed)" : ""}${lease(item)}`);
  }
  for (const failure of report.errors) lines.push(`error (${failure.phase}): ${failure.message}`);
  for (const [phase, state] of Object.entries(report.phases)) if (state === "out-of-scope") lines.push(`${phase}: out of scope for --path; not inspected`);
  if (report.mode === "preview" && report.items.some(item => item.result === "planned")) {
    lines.push("Nothing was changed. Run again with --apply to act on the items listed as `would ...`.");
  }
  return lines.length ? lines.join("\n") : "Nothing to clean up.";
}
