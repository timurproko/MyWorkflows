import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const retrySha = (value) => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
// A receipt issued before recovery support could only have come from attempt two.
export const retryReceiptAttempt = (receipt) => receipt?.attempt === undefined ? 2 : receipt.attempt;
export const retryNeed = (condition, message) => { if (!condition) throw new Error(`PR CI retry refused: ${message}`); };

export function withRetryMerge(env, { branch, number, base, head, staleBase }, use, remote) {
  const repo = env.GITHUB_REPOSITORY;
  retryNeed(typeof repo === "string" && /^[\w.-]+\/[\w.-]+$/.test(repo), "invalid repository for the Git merge");
  retryNeed(typeof branch === "string" && branch && Number.isSafeInteger(number) && number > 0 && [base, head].every(retrySha)
    && base !== head && (staleBase === undefined || (retrySha(staleBase) && base !== staleBase)), "invalid inputs for the Git merge");
  const root = mkdtempSync(join(tmpdir(), "ci-retry-merge-"));
  try {
    // Even in the check-writing job, PR attributes must not be able to select local merge drivers or hooks.
    const gitEnv = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: root, USERPROFILE: root,
      GIT_CONFIG_GLOBAL: join(root, "no-config"), GIT_CONFIG_NOSYSTEM: "1", GIT_ATTR_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
    const server = new URL(env.GITHUB_SERVER_URL);
    retryNeed(server.protocol === "https:" && !server.username && !server.password && server.href === `${server.origin}/`,
      "invalid GitHub server for the Git merge");
    if (!remote && env.GH_TOKEN) Object.assign(gitEnv, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `http.${server.origin}/.extraheader`,
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${env.GH_TOKEN}`).toString("base64")}` });
    // Exit status 1 is Git's own "no" (a conflict, not an ancestor, no such commit); any other failure is missing evidence.
    const answer = (args, no) => {
      try {
        return execFileSync("git", ["--no-replace-objects", "--no-lazy-fetch", "-c", "http.followRedirects=false", ...args], {
          cwd: root, env: gitEnv, encoding: "utf8", maxBuffer: 32 << 20, timeout: 120_000, stdio: ["ignore", "pipe", "pipe"],
        });
      } catch (error) {
        if (error.status === 1 && no) return no();
        retryNeed(false, `cannot verify Git ${args[0]} evidence for the retry`);
      }
    };
    const git = (...args) => answer(args);
    const contains = (tip, commit) => answer(["rev-parse", "--quiet", "--verify", `${commit}^{commit}`], () => false) !== false
      && answer(["merge-base", "--is-ancestor", commit, tip], () => false) !== false;
    const mergeTree = (from, conflict) => answer(["merge-tree", "--write-tree", "--no-messages", from, head],
      () => retryNeed(false, conflict)).trimEnd();
    git("init", "--bare", "--template=", "--object-format=sha1");
    git("check-ref-format", `refs/heads/${branch}`);
    git("fetch", "--no-tags", "--no-recurse-submodules", "--no-auto-maintenance", "--", remote ?? `${server.origin}/${repo}.git`,
      `refs/heads/${branch}:refs/heads/target`, `refs/pull/${number}/head:refs/heads/topic`);
    const [target, topic, ...extra] = git("for-each-ref", "--format=%(objectname) %(objecttype) %(refname)", "refs/heads/").trimEnd().split("\n");
    const tip = /^([a-f0-9]{40}) commit refs\/heads\/target$/.exec(target)?.[1];
    retryNeed(tip && !extra.length, "cannot verify Git fetch evidence for the retry");
    retryNeed(topic === `${head} commit refs/heads/topic`, "the PR head changed during Git fetch");
    // The default branch may move on after the plan read it; the planned base must stay in its history.
    retryNeed(contains(tip, base), "the planned base is no longer on the default branch");
    retryNeed(staleBase === undefined || contains(base, staleBase), "the stale test merge base is not an ancestor of the current base");
    const tree = mergeTree(base, "the current base and unchanged PR head conflict");
    retryNeed(retrySha(tree), "Git did not identify the current test merge tree");
    // Independent jobs must produce exactly the same checkout commit from the same tree and parents.
    Object.assign(gitEnv, { GIT_AUTHOR_NAME: "CI retry", GIT_AUTHOR_EMAIL: "ci-retry@users.noreply.github.com",
      GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z", GIT_COMMITTER_NAME: "CI retry", GIT_COMMITTER_EMAIL: "ci-retry@users.noreply.github.com",
      GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z" });
    const merge = git("commit-tree", tree, "-p", base, "-p", head, "-m", "CI retry test merge").trimEnd();
    retryNeed(retrySha(merge), "Git did not identify the current test merge commit");
    const files = () => git("ls-tree", "-r", "-z", tree).split("\0").flatMap((entry) => {
      const tab = entry.indexOf("\t");
      return /^100(?:644|755) blob /.test(entry.slice(0, tab)) ? [entry.slice(tab + 1)] : [];
    });
    return use({ merge, tree, files, tip, contains: (commit) => contains(tip, commit),
      mergeWithTip: () => mergeTree(tip, "the moved default branch and unchanged PR head conflict"),
      expose: () => { git("update-ref", "refs/heads/retry", merge); return root; } });
  } finally { rmSync(root, { force: true, recursive: true }); }
}
