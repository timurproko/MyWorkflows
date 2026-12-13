import { resolve } from "node:path";
import { cleanupLocalBranches, defaultFindPulls } from "./branch-cleanup.mjs";
import { cleanupItem, firstLine, slash } from "./cleanup-items.mjs";
import { canonical, cleanupWorktrees, defaultGit, parseWorktrees } from "./worktree-cleanup.mjs";
import { defaultPool } from "./worktree-pool.mjs";

/**
 * `delivery cleanup`: safe maintenance of one repository on this machine.
 *
 * Phases, in order: merged task worktrees, local branches whose upstream is gone. Preview is the default;
 * `apply` acts. Every resource that is looked at becomes one item with an action, a result and a reason, so
 * what is left alone is always named.
 *
 * Invariant: `only` (`--path`) limits every destructive phase to that one task. Repository-wide phases are
 * then reported as `out-of-scope` and act on nothing.
 */
export async function cleanupRepository({ cwd = process.cwd(), apply = false, only = null, git = defaultGit,
  findPulls = defaultFindPulls, findMergedPull, remove, pool = defaultPool } = {}) {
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

  finishStatus(report);
  return report;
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

const ACTED = { applied: { delete: "deleted", remove: "removed", return: "returned" }, planned: { delete: "would delete", remove: "would remove", return: "would return" } };

/** The report for a reader: what was done, what would be done, and what is left alone with its reason. */
export function formatCleanup(report) {
  const lines = [];
  const name = item => `${item.kind} ${item.name ?? item.path ?? ""}${item.kind !== "branch" && item.path && item.name ? ` (${item.path})` : ""}`;
  for (const item of report.items.filter(item => item.action !== "keep" && item.action !== "none")) {
    lines.push(`${ACTED[item.result]?.[item.action] ?? `${item.action} ${item.result}`} ${name(item)}: ${item.reason}`);
  }
  const kept = report.items.filter(item => item.action === "keep");
  if (kept.length) {
    lines.push("Left alone:");
    for (const item of kept) lines.push(`  ${name(item)}: ${item.reason}${item.result === "failed" ? " (failed)" : ""}`);
  }
  for (const failure of report.errors) lines.push(`error (${failure.phase}): ${failure.message}`);
  for (const [phase, state] of Object.entries(report.phases)) if (state === "out-of-scope") lines.push(`${phase}: out of scope for --path; not inspected`);
  if (report.mode === "preview" && report.items.some(item => item.result === "planned")) {
    lines.push("Nothing was changed. Run again with --apply to act on the items listed as `would ...`.");
  }
  return lines.length ? lines.join("\n") : "Nothing to clean up.";
}
