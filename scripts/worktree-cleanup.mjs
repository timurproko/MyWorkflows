import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { lstat, readdir, rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { defaultPool } from "./worktree-pool.mjs";

const run = promisify(execFile);
export const KEEP_MARKER = join(".artifacts", "KEEP");
const NESTED_SCAN_DEPTH = 2;
const SKIPPED_DIRECTORIES = new Set(["node_modules", ".git"]);

/**
 * Local cleanup after delivery, for any agent and any repository.
 *
 * A linked worktree and its local branch are removed only when the branch's pull request merged,
 * the checkout holds nothing that pull request does not, and nothing in it is marked to keep.
 * Everything else is kept and reported with the reason, so a blocker is never worked around.
 * Without `apply` nothing is deleted: the report says what would happen.
 */
export async function cleanupWorktrees({ cwd = process.cwd(), apply = false, only = null, waitForIdle = false,
  git = defaultGit, findMergedPull = defaultFindMergedPull, remove = defaultRemove, pool = defaultPool,
  clock = { now: () => performance.now(), sleep } } = {}) {
  if (waitForIdle) {
    if (!apply || !only?.trim()) throw new Error("--wait-for-idle requires --apply and --path");
    const result = await completeScoped({ cwd, only, git, findMergedPull, pool, clock });
    if (result) return result;
    // The target was positively identified as a plain worktree. No pool status is needed for it.
  }
  // Rationale: `treehouse return` terminates the processes still running in a slot, so cleanup leaves a slot
  // in use for its holder; `finish` names one task on purpose and still returns it.
  const worktrees = parseWorktrees(await git(cwd, ["worktree", "list", "--porcelain"]));
  const primary = worktrees[0];
  if (!primary) throw new Error("not inside a Git repository");
  const here = await canonical(cwd);
  const slots = waitForIdle ? [] : await poolSlots(pool, worktrees);
  const results = [];
  for (const worktree of worktrees.slice(1)) {
    if (only && !samePath(await canonical(worktree.path), await canonical(resolve(cwd, only)))) continue;
    if (waitForIdle) {
      const plain = (await canonical(join(primary.path, ".worktrees"))) + sep;
      if (!samePath((await canonical(worktree.path)).slice(0, plain.length), plain)) continue;
    }
    const slot = await slotOf(slots, worktree);
    const decision = await inspectWorktree({ worktree, primary, here, git, findMergedPull, slot });
    if (decision.action === "remove" && slot?.processes?.length) {
      const names = slot.processes.map(process => process.name ?? process.pid).join(", ");
      Object.assign(decision, { action: "keep", reasonCode: "slot-in-use", policy: true,
        reason: `${decision.reason}, but ${slot.processes.length} process${slot.processes.length === 1 ? "" : "es"} still run in the slot (${names}); \`delivery finish\` returns it` });
    }
    if (decision.action === "remove" && apply) {
      try {
        await discard({ worktree, slot, primary, git, remove, pool });
        await git(primary.path, ["branch", "-D", worktree.branch]);
        decision.removed = true;
      } catch (error) {
        Object.assign(decision, { action: "keep", reasonCode: "removal-failed", failed: true, reason: `removal failed: ${firstLine(error)}` });
      }
    }
    results.push({ path: worktree.path, branch: worktree.branch ?? null, pooled: Boolean(slot), prunable: Boolean(worktree.prunable),
      locked: Boolean(worktree.locked), ...decision });
  }
  return { primary: primary.path, apply, results };
}

const IDLE_WAIT_MS = 10_000;

function deferred(reasonCode, reason, extra = {}) {
  return { action: "keep", deferred: true, reasonCode, reason, policy: false, ...extra };
}

function holders(processes) {
  if (!Array.isArray(processes) || processes.some(p => !Number.isSafeInteger(p?.pid) || p.pid <= 0 || typeof p.name !== "string")) return null;
  return processes.map(({ pid, name }) => ({ pid, name: name.replaceAll("\\", "/").split("/").at(-1)
    .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "").slice(0, 120) || "unknown" }));
}

function busy(processes) {
  return deferred("slot-in-use", `slot still held by ${processes.map(({ pid, name }) => `${name} (PID ${pid})`).join(", ")}; run scoped cleanup again after they exit`, { processes });
}

async function completeScoped({ cwd, only, git, findMergedPull, pool, clock }) {
  const list = async () => parseWorktrees(await git(cwd, ["worktree", "list", "--porcelain"]));
  const [primary, ...linked] = await list();
  if (!primary) throw new Error("not inside a Git repository");
  const path = await canonical(resolve(cwd, only));
  const match = async entries => {
    for (const entry of entries) if (samePath(await canonical(entry.path), path)) return entry;
    return null;
  };
  const initial = await match(linked);
  const plain = (await canonical(join(primary.path, ".worktrees"))) + sep;
  const inPlain = samePath(path.slice(0, plain.length), plain);
  if (initial && !initial.prunable && inPlain) return null;
  const report = result => ({ primary: primary.path, apply: true, results: [{ path: initial?.path ?? path,
    branch: initial?.branch ?? null, pooled: Boolean(initial), prunable: Boolean(initial?.prunable), locked: Boolean(initial?.locked), ...result }] });
  const changed = () => report(deferred("changed-during-cleanup", "the slot's lease, branch or worktree changed; nothing was returned"));
  const unverified = () => report(deferred("slot-unverified", "could not verify the selected slot or the lease-guarded Treehouse operation; nothing was returned"));
  if (!initial || initial.prunable) return report(deferred("folder-missing", "no live linked worktree at the requested path; nothing was returned"));
  const here = await canonical(cwd);
  if (samePath(here, path) || samePath(here.slice(0, path.length + 1), path + sep)) {
    return report({ action: "keep", reasonCode: "current-worktree", reason: "the command is running inside this worktree", policy: true });
  }
  if (initial.locked || initial.bare || initial.detached || !initial.branch) {
    return report(await inspectWorktree({ worktree: initial, primary, here, git, findMergedPull }));
  }

  let scoped, expected, leaseId, pull, decision;
  const readCheckout = async () => {
    const [top, gitDir, common, head] = (await git(path, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir", "HEAD"])).trim().split(/\r?\n/);
    const branch = (await git(path, ["symbolic-ref", "--quiet", "HEAD"])).trim();
    if (!top || !gitDir || !common || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(head ?? "")) throw new Error("invalid Git worktree identity");
    return { top: await canonical(top), gitDir: await canonical(gitDir), common: await canonical(common), head, branch };
  };
  const scan = async timeout => {
    const slot = await scoped.status(path, timeout);
    if (!slot) return { refusal: changed() };
    if (typeof slot.lease_id !== "string" || !slot.lease_id.trim() || slot.recovery_reason || slot.branch_error || slot.lock_error || slot.detached) return { refusal: unverified() };
    if (slot.status !== "leased" || slot.branch !== initial.branch || (leaseId && slot.lease_id !== leaseId)) return { refusal: changed() };
    const processes = holders(slot.processes);
    if (!processes) return { refusal: unverified() };
    return { lease: slot.lease_id, processes };
  };
  try {
    expected = await readCheckout();
    const common = (await git(primary.path, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).trim();
    if (!common || !samePath(expected.top, path) || !samePath(expected.common, await canonical(common)) || expected.branch !== `refs/heads/${initial.branch}`) return changed();
    scoped = await pool.scopedReturn(primary.path);
    const first = await scan();
    if (first.refusal) return first.refusal;
    leaseId = first.lease;
    decision = await inspectWorktree({ worktree: initial, primary, here, git, findMergedPull: async (...args) => (pull = await findMergedPull(...args)) });
    if (decision.action !== "remove") return report(decision);

    const deadline = clock.now() + IDLE_WAIT_MS;
    let delay = 250;
    while (true) {
      const sample = await scan(Math.max(1, Math.min(3000, Math.ceil(deadline - clock.now()))));
      if (sample.refusal) return sample.refusal;
      if (!sample.processes.length) break;
      const remaining = deadline - clock.now();
      if (remaining <= 0) return report(busy(sample.processes));
      await clock.sleep(Math.min(delay, remaining));
      if (clock.now() >= deadline) return report(busy(sample.processes));
      delay = Math.min(delay * 2, 1000);
    }

    const [currentPrimary, ...currentLinked] = await list();
    if (!currentPrimary || !samePath(currentPrimary.path, primary.path)) return changed();
    const current = await match(currentLinked);
    if (!current || current.prunable || current.branch !== initial.branch || !samePath(current.path, initial.path)) return changed();
    decision = await inspectWorktree({ worktree: current, primary, here, git, findMergedPull: async () => pull });
    if (decision.action !== "remove") return report(decision);
    const tip = await readCheckout();
    if (tip.head !== expected.head || tip.branch !== expected.branch || !samePath(tip.top, path)
      || !samePath(tip.gitDir, expected.gitDir) || !samePath(tip.common, expected.common)) return changed();
    const final = await scan();
    if (final.refusal) return final.refusal;
    if (final.processes.length) return report(busy(final.processes));
    // Deliberately do not touch ignored scratch here or at the reusable path after return.
    // Ordinary Treehouse return is lease-guarded, but a newcomer after this scan can still be terminated.
    try { await scoped.giveBack(path, leaseId); } catch {
      const after = await scan().catch(() => null);
      if (after?.refusal) return after.refusal;
      if (after?.processes.length) return report(busy(after.processes));
      return report(deferred("treehouse-refused", "Treehouse did not confirm the guarded return; the branch was not deleted"));
    }
  } catch { return unverified(); }

  // Do not delete a changed branch or one that another worktree checked out between return and deletion.
  try {
    if ((await list()).some(entry => entry.branch === initial.branch)) throw new Error("branch is checked out");
    await git(primary.path, ["update-ref", "-d", expected.branch, expected.head]);
    return report({ ...decision, removed: true });
  } catch {
    return report({ ...decision, removed: true, branchRetained: true,
      reason: `${decision.reason}; slot returned but branch deletion could not be verified` });
  }
}

/**
 * Give up one checkout. A plain worktree is deleted. A pool slot is kept for the next task: its
 * scratch folder is cleared, because treehouse keeps ignored files, and it goes back to the pool.
 *
 * Invariant: only this checkout's own registration is removed (`git worktree remove <path>` once its folder is
 * gone). Never a repository-wide `git worktree prune`: that would drop other tasks' and unverified records.
 */
async function discard({ worktree, slot, primary, git, remove, pool, force = false }) {
  if (slot) {
    await remove(join(worktree.path, ".artifacts"));
    await pool.giveBack(worktree.path, { force });
    return;
  }
  await remove(worktree.path);
  await git(primary.path, ["worktree", "remove", worktree.path]);
}

/**
 * The pool's slots among these worktrees. Treehouse is asked only when a worktree lies outside the
 * primary checkout's `.worktrees/`, where a slot always does: asking makes treehouse create a
 * state folder for the repository, which a repository that never used the pool should not get.
 */
export async function poolSlots(pool, worktrees) {
  const [primary, ...linked] = worktrees;
  const plain = (await canonical(join(primary.path, ".worktrees"))) + sep;
  const outside = [];
  for (const worktree of linked) if (!(await canonical(worktree.path)).startsWith(plain)) outside.push(worktree);
  return outside.length ? await pool.slots(primary.path) : [];
}

async function slotOf(slots, worktree) {
  if (!slots.length) return null;
  const real = await canonical(worktree.path);
  return slots.find(slot => samePath(slot.path, real)) ?? null;
}

/**
 * Finish one task: remove its worktree and, when its pull request merged, its local branch.
 *
 * Without `force` this is cleanup for exactly one worktree and keeps whatever cleanup keeps.
 * `force` is the maintainer's word to discard files: uncommitted, untracked and ignored files go
 * with the folder, also past a keep marker. It never discards commits: a branch whose commits are
 * not in a merged pull request stays. A lock, a separate repository inside the worktree and the
 * worktree the command runs in are never forced.
 */
export async function finishWorktree({ cwd = process.cwd(), target, force = false,
  git = defaultGit, findMergedPull = defaultFindMergedPull, remove = defaultRemove, pool = defaultPool } = {}) {
  const worktrees = parseWorktrees(await git(cwd, ["worktree", "list", "--porcelain"]));
  const primary = worktrees[0];
  if (!primary) throw new Error("not inside a Git repository");
  const worktree = await findWorktree(worktrees, cwd, target);
  if (!worktree) throw new Error(`no linked worktree matches ${target}; \`git worktree list\` shows them`);
  const slot = await slotOf(await poolSlots(pool, worktrees), worktree);
  const decision = await inspectWorktree({ worktree, primary, here: await canonical(cwd), git, findMergedPull, slot });
  const result = { path: worktree.path, branch: worktree.branch ?? null, pooled: Boolean(slot), ...decision, removed: false, branchRemoved: false };
  if (decision.action === "keep" && !(force && decision.forceable)) return result;
  result.forced = decision.action === "keep";
  try {
    // Invariant: decided before the checkout goes; afterwards its head can no longer be read.
    const branchMerged = !result.forced || await isMerged({ worktree, primary, git, findMergedPull });
    await discard({ worktree, slot, primary, git, remove, pool, force: result.forced });
    result.removed = true;
    if (worktree.branch && branchMerged) {
      await git(primary.path, ["branch", "-D", worktree.branch]);
      result.branchRemoved = true;
    }
  } catch (error) {
    result.failure = `removal failed: ${firstLine(error)}`;
  }
  return result;
}

export function formatFinish(result) {
  const name = `${result.path} (${result.branch ?? "no branch"})`;
  const gone = result.pooled ? "slot returned to the pool" : "worktree removed";
  if (result.failure) return `failed ${name}: ${result.failure}${result.removed ? `; ${gone}, the branch is still there` : ""}`;
  if (!result.removed) {
    const discards = result.pooled ? "returns the slot and discards its uncommitted and untracked files" : "removes the worktree with its uncommitted, untracked and ignored files";
    return [`kept ${name}: ${result.reason}. Nothing was removed.`,
      ...(result.forceable ? [`\`--force\` ${discards}; commits that are not merged stay on the branch. Only when the maintainer asks.`] : [])].join("\n");
  }
  const branch = result.branchRemoved ? "branch deleted" : result.branch ? `branch ${result.branch} kept, its commits are not in a merged pull request` : "no branch";
  return `finished ${name}: ${result.forced ? `forced past "${result.reason}"` : result.reason}; ${gone}, ${branch}`;
}

/** A worktree named by its path, by its folder under `.worktrees/`, or by its branch. */
async function findWorktree(worktrees, cwd, target) {
  if (!target) return null;
  const [primary, ...linked] = worktrees;
  const wanted = [await canonical(resolve(cwd, target)), await canonical(join(primary.path, ".worktrees", target))];
  for (const worktree of linked) {
    const real = await canonical(worktree.path);
    if (wanted.some(path => samePath(path, real)) || worktree.branch === target) return worktree;
  }
  return null;
}

// Rationale: a failed lookup or comparison counts as not merged, so a forced finish keeps the branch.
async function isMerged({ worktree, primary, git, findMergedPull }) {
  if (!worktree.branch) return false;
  try {
    const pull = await findMergedPull(primary.path, worktree.branch);
    if (!pull) return false;
    const head = (await git(worktree.path, ["rev-parse", "HEAD"])).trim();
    return head === pull.head || await contains(git, primary.path, pull, head) === true;
  } catch {
    return false;
  }
}

/**
 * Decide one worktree. Every refusal names the fact that blocked it, with a stable `reasonCode`; `forceable` marks
 * the ones `finish --force` may pass, and `policy` the ones kept on purpose rather than for a problem to fix.
 */
export async function inspectWorktree({ worktree, primary, here, git, findMergedPull, slot = null }) {
  const keep = (reasonCode, reason, { forceable = false, policy = false } = {}) => ({ action: "keep", reason, reasonCode, forceable, policy });
  if (worktree.locked) return keep("locked", "the worktree is locked", { policy: true });
  if (worktree.prunable) return keep("folder-missing", "the worktree folder is missing; `git worktree prune` clears the record");
  // Invariant: a slot nobody leased holds no task; it belongs to the pool and is never removed from here.
  if (slot && slot.status !== "leased") return keep("idle-slot", `a pool slot that no task holds (${slot.status}); \`treehouse prune\` reclaims it`, { policy: true });
  const root = await canonical(worktree.path);
  if (here === root || here.startsWith(root + sep)) return keep("current-worktree", "the command is running inside this worktree", { policy: true });
  if (worktree.bare) return keep("no-branch", "no branch is checked out");
  const nested = await findNestedRepository(worktree.path);
  if (nested) return keep("nested-repository", `holds a separate Git repository at ${nested.replaceAll("\\", "/")}`);
  if (worktree.detached || !worktree.branch) return keep("no-branch", "no branch is checked out", { forceable: true });
  if ((await git(worktree.path, ["status", "--porcelain", "--untracked-files=all"])).trim()) {
    return keep("uncommitted", "uncommitted or untracked files", { forceable: true });
  }
  if (await exists(join(worktree.path, KEEP_MARKER))) return keep("keep-marker", `marked to keep by ${KEEP_MARKER.replaceAll("\\", "/")}`, { forceable: true, policy: true });

  let pull;
  // Rationale: no GitHub remote or no network is a fact about this worktree, not a reason to stop the whole pass.
  try { pull = await findMergedPull(primary.path, worktree.branch); } catch (error) {
    return keep("pull-lookup-failed", `could not ask for a merged pull request (${firstLine(error)})`, { forceable: true });
  }
  if (!pull) return keep("no-merged-pull", "no merged pull request for this branch", { forceable: true });
  const head = (await git(worktree.path, ["rev-parse", "HEAD"])).trim();
  if (head !== pull.head) {
    const merged = await contains(git, primary.path, pull, head);
    if (merged === null) return keep("comparison-unavailable", `could not compare with pull request #${pull.number}; run cleanup again`);
    if (!merged) return keep("unmerged-commits", `has commits that pull request #${pull.number} did not merge`, { forceable: true });
  }
  return { action: "remove", reason: `pull request #${pull.number} merged`, reasonCode: "pull-merged", policy: false, pull: pull.number };
}

/** Parse `git worktree list --porcelain`; the first entry is the primary checkout. */
export function parseWorktrees(output) {
  const worktrees = [];
  for (const block of output.split(/\r?\n\r?\n/)) {
    const entry = {};
    for (const line of block.split(/\r?\n/)) {
      const [key, ...rest] = line.split(" ");
      const value = rest.join(" ");
      if (key === "worktree") entry.path = resolve(value);
      else if (key === "branch") entry.branch = value.replace(/^refs\/heads\//, "");
      else if (["bare", "detached", "locked", "prunable"].includes(key)) entry[key] = true;
    }
    if (entry.path) worktrees.push(entry);
  }
  return worktrees;
}

export function formatReport(report) {
  if (report.results.length === 0) return "No linked worktrees.";
  // A pool slot is returned for the next task, not deleted.
  const verb = result => result.action === "keep" ? "keep  "
    : result.pooled ? (result.removed ? "returned" : "would return") : result.removed ? "removed" : "would remove";
  const lines = report.results.map(result => `${verb(result)} ${result.path} (${result.branch ?? "no branch"}): ${result.reason}`);
  const pending = report.results.some(result => result.action === "remove" && !result.removed);
  return [...lines, ...(pending ? ["Nothing was deleted. Run again with --apply to remove the worktrees listed as `would remove` and return the slots listed as `would return`."] : [])].join("\n");
}

// Rationale: the remote branch is usually deleted after a merge, so the merged head is fetched by its pull-request ref.
async function contains(git, primary, pull, head) {
  try { await git(primary, ["fetch", "--quiet", "origin", `refs/pull/${pull.number}/head`]); } catch { /* the merged head may already be local */ }
  try {
    await git(primary, ["merge-base", "--is-ancestor", head, pull.head]);
    return true;
  } catch (error) {
    // Invariant: only exit code 1 of merge-base means "not an ancestor"; a missing merged head or a busy repository is unknown.
    return error?.code === 1 ? false : null;
  }
}

export async function findNestedRepository(root, relative = "", depth = 0) {
  let entries;
  try { entries = await readdir(join(root, relative), { withFileTypes: true }); } catch { return null; }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || SKIPPED_DIRECTORIES.has(entry.name)) continue;
    const child = join(relative, entry.name);
    if (await exists(join(root, child, ".git"))) return child;
    if (depth + 1 < NESTED_SCAN_DEPTH) {
      const found = await findNestedRepository(root, child, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

export async function defaultGit(cwd, args) {
  return (await run("git", args, { cwd, windowsHide: true, maxBuffer: 16 * 1024 * 1024 })).stdout;
}

async function defaultFindMergedPull(cwd, branch) {
  const { stdout } = await run("gh", ["pr", "list", "--head", branch, "--state", "merged", "--limit", "1",
    "--json", "number,headRefOid"], { cwd, windowsHide: true });
  const [pull] = JSON.parse(stdout);
  return pull ? { number: pull.number, head: pull.headRefOid } : null;
}

// Rationale: Node removes a junction or symlink as a link, so shared folders linked into a worktree survive.
async function defaultRemove(path) {
  await rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}

export async function exists(path) {
  try { await lstat(path); return true; } catch { return false; }
}

export async function canonical(path) {
  try { return realpathSync.native(path); } catch { return resolve(path); }
}

export function samePath(left, right) {
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function firstLine(error) {
  return String(error?.stderr || error?.message || error).trim().split(/\r?\n/)[0];
}
