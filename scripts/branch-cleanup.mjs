import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cleanupItem, firstLine } from "./cleanup-items.mjs";
import { managedGitEnvironment } from "./git-environment.mjs";

const run = promisify(execFile);

/**
 * Local branches whose origin upstream is gone after a fresh `fetch --prune`.
 *
 * Invariant: a branch is deleted only when nothing it holds can be lost. A merged pull request must
 * contain every local commit (the tip equals, or is an ancestor of, the pull request's head); a closed
 * pull request must have exactly the local tip as its head. Either head is read from origin's retained
 * `refs/pull/<n>/head`, which survives the branch's deletion and is how the branch is restored.
 * Everything else is kept and named. Nothing is ever pushed.
 *
 * The caller has fetched origin with --prune; this module never fetches branches itself.
 */
export async function cleanupLocalBranches({ primary, defaultBranch, apply = false, only = null,
  git, findPulls = defaultFindPulls } = {}) {
  const items = [];
  for (const branch of await listLocalBranches(git, primary)) {
    if (branch.name === defaultBranch) continue;
    if (only && !only.includes(branch.name)) continue;
    const item = await inspectLocalBranch({ branch, primary, defaultBranch, git, findPulls });
    if (item.action === "delete" && apply) await deleteVerifiedBranch({ item, primary, git });
    items.push(item);
  }
  return items;
}

/** Every local branch with its tip, upstream and last commit date, read in one NUL-separated pass. */
export async function listLocalBranches(git, primary) {
  const format = ["%(refname)", "%(objectname)", "%(upstream)", "%(upstream:remotename)", "%(committerdate:iso-strict)"].join("%00");
  const output = await git(primary, ["for-each-ref", `--format=${format}`, "refs/heads"]);
  return output.split(/\r?\n/).filter(Boolean).map(line => {
    const [ref, head, upstream, remote, date] = line.split("\0");
    return { name: ref.replace(/^refs\/heads\//, ""), head, upstream: upstream || null, remote: remote || null, lastCommitAt: date || null };
  });
}

/** Branches checked out in any worktree, the primary checkout included. Read fresh each time. */
export async function checkedOutBranches(git, primary) {
  const output = await git(primary, ["worktree", "list", "--porcelain"]);
  return new Set([...output.matchAll(/^branch refs\/heads\/(.+)$/gm)].map(match => match[1].trim()));
}

export async function inspectLocalBranch({ branch, primary, defaultBranch, git, findPulls }) {
  const base = { kind: "branch", name: branch.name, head: branch.head, upstream: branch.upstream, lastCommitAt: branch.lastCommitAt };
  const keep = (reasonCode, reason, extra = {}) => cleanupItem({ ...base, action: "keep", result: "kept", reasonCode, reason, ...extra });
  const fail = (reasonCode, reason, extra = {}) => cleanupItem({ ...base, action: "keep", result: "failed", reasonCode, reason, ...extra });

  if ((await checkedOutBranches(git, primary)).has(branch.name)) return keep("checked-out", "checked out in a worktree", { policy: true });
  // Rationale: a branch that was never published may be the only copy of its work, whatever GitHub says.
  if (!branch.upstream) return keep("no-upstream", `never published; last commit ${branch.lastCommitAt ?? "unknown"}`, { policy: true });
  if (branch.remote !== "origin") return keep("other-remote", `tracks ${branch.upstream}, not origin`, { policy: true });
  if (await succeeds(git, primary, ["rev-parse", "--verify", "--quiet", `${branch.upstream}^{commit}`])) {
    return keep("upstream-present", `${branch.upstream.replace(/^refs\/remotes\//, "")} still exists`, { policy: true });
  }

  let pulls;
  try { pulls = (await findPulls(primary, branch.name)) ?? []; } catch (error) {
    return fail("pull-lookup-failed", `could not ask GitHub for its pull requests (${firstLine(error)})`);
  }
  const own = pulls.filter(pull => !pull.crossRepository);
  const open = own.find(pull => pull.state === "OPEN");
  if (open) return keep("pull-open", `pull request #${open.number} is open`, { pull: summary(open) });
  const terminal = own.filter(pull => (pull.state === "MERGED" || pull.state === "CLOSED") && pull.base === defaultBranch)
    .sort((left, right) => (left.state === right.state ? right.number - left.number : left.state === "MERGED" ? -1 : 1));
  if (!terminal.length) return keep("no-terminal-pull", "upstream is gone, but no merged or closed pull request into the default branch has this head branch");

  let compared = null;
  let unverified = null;
  for (const pull of terminal) {
    const retained = await retainedHead(git, primary, pull.number);
    if (retained !== pull.head) { unverified ??= { pull, retained }; continue; }
    if (branch.head === pull.head) return planned(base, pull);
    if (pull.state === "MERGED") {
      const contained = await isAncestor(git, primary, branch.head, pull.head);
      if (contained === true) return planned(base, pull);
      if (contained === null) return fail("comparison-unavailable", `could not compare with pull request #${pull.number}`, { pull: summary(pull) });
    }
    compared ??= pull;
  }
  if (compared) {
    const extraCommits = await countExtraCommits(git, primary, compared.head, branch.head);
    const what = extraCommits === null ? "commits" : `${extraCommits} commit${extraCommits === 1 ? "" : "s"}`;
    return keep("unpublished-commits", `holds ${what} that pull request #${compared.number} (${compared.state.toLowerCase()}) does not`,
      { pull: summary(compared), extraCommits });
  }
  const { pull, retained } = unverified;
  return fail("pull-head-unverified", retained
    ? `origin's refs/pull/${pull.number}/head is ${retained.slice(0, 12)}, not the head GitHub reports (${pull.head.slice(0, 12)})`
    : `could not read origin's refs/pull/${pull.number}/head`, { pull: summary(pull) });
}

function planned(base, pull) {
  const how = pull.state === "MERGED" ? "merged" : "closed at exactly this tip";
  return cleanupItem({ ...base, action: "delete", result: "planned", reasonCode: pull.state === "MERGED" ? "pull-merged" : "pull-closed",
    reason: `pull request #${pull.number} ${how}; restore it from the pull request page or refs/pull/${pull.number}/head`, pull: summary(pull) });
}

/**
 * Delete one branch only if it is still at the inspected tip and still not checked out anywhere.
 * `update-ref -d <ref> <old>` is Git's compare-and-delete: a tip that moved since inspection is refused.
 */
export async function deleteVerifiedBranch({ item, primary, git }) {
  if ((await checkedOutBranches(git, primary)).has(item.name)) {
    Object.assign(item, { action: "keep", result: "kept", reasonCode: "changed-during-cleanup", reason: "was checked out during cleanup" });
    return;
  }
  try {
    await git(primary, ["update-ref", "-d", `refs/heads/${item.name}`, item.head]);
    item.result = "applied";
  } catch (error) {
    const now = await revParse(git, primary, `refs/heads/${item.name}`);
    if (now && now !== item.head) Object.assign(item, { action: "keep", result: "kept", reasonCode: "changed-during-cleanup", reason: `moved to ${now.slice(0, 12)} during cleanup` });
    else Object.assign(item, { result: "failed", reasonCode: "delete-failed", reason: `could not delete: ${firstLine(error)}` });
  }
}

/** The head origin retains for a pull request, fetched so it can be compared; null when unreadable. */
async function retainedHead(git, primary, number) {
  try {
    const listed = (await git(primary, ["ls-remote", "origin", `refs/pull/${number}/head`])).trim().split(/\s+/)[0] || null;
    if (listed) await git(primary, ["fetch", "--quiet", "--no-write-fetch-head", "origin", `refs/pull/${number}/head`]);
    return listed;
  } catch { return null; }
}

/** True, false, or null when Git cannot tell (missing objects, a busy repository). */
async function isAncestor(git, primary, commit, of) {
  try { await git(primary, ["merge-base", "--is-ancestor", commit, of]); return true; } catch (error) {
    return error?.code === 1 ? false : null;
  }
}

/** Commits on the local tip that the pull request's head lacks; null, never zero, when unknown. */
export async function countExtraCommits(git, primary, pullHead, tip) {
  try { return Number.parseInt((await git(primary, ["rev-list", "--count", `${pullHead}..${tip}`])).trim(), 10); } catch { return null; }
}

async function revParse(git, cwd, ref) {
  try { return (await git(cwd, ["rev-parse", "--verify", "--quiet", ref])).trim() || null; } catch { return null; }
}

async function succeeds(git, cwd, args) {
  try { await git(cwd, args); return true; } catch { return false; }
}

const summary = pull => ({ number: pull.number, state: pull.state, head: pull.head });

/** Every pull request of this repository with the branch as its head, in all states. */
export async function defaultFindPulls(cwd, branch) {
  const { stdout } = await run("gh", ["pr", "list", "--head", branch, "--state", "all", "--limit", "100",
    "--json", "number,state,headRefOid,baseRefName,isCrossRepository"], { cwd, windowsHide: true, env: managedGitEnvironment() });
  return JSON.parse(stdout).map(pull => ({ number: pull.number, state: pull.state, head: pull.headRefOid,
    base: pull.baseRefName, crossRepository: Boolean(pull.isCrossRepository) }));
}
