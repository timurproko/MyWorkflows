// The rule under test: docs/commit-addresses.md. Commits name people only by GitHub no-reply addresses, and the
// refusals name commits and fields, never the address. The push cases port the pre-push tests the rule first had in
// one repository; each pushes for real to a bare remote through the hook a clone actually gets.
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { inspectCommitAddresses, RULE_SINCE } from "../scripts/commit-addresses.mjs";
import { installPrePushHook, prePushHook } from "../scripts/pre-push-hook.mjs";

const CHECKOUT = resolve(".");
const TEMPLATE = join(CHECKOUT, "templates", "workflow-bootstrap.mjs").replaceAll("\\", "/");
const PERSONAL = "jane.doe@example.com";
const NO_REPLY = "41532519+jane-doe@users.noreply.github.com";
const DAY = 24 * 60 * 60 * 1000;
const AFTER = new Date(RULE_SINCE + DAY).toISOString();
const BEFORE = new Date(RULE_SINCE - DAY).toISOString();
// Git LFS writes this hook into a clone that uses it.
const LFS_HOOK = "#!/bin/sh\ncommand -v git-lfs >/dev/null 2>&1 || { printf >&2 \"\\n%s\\n\\n\" \"This repository is configured for Git LFS but 'git-lfs' was not found on your path. If you no longer wish to use Git LFS, remove this hook by deleting the 'pre-push' file in the hooks directory (set by 'core.hookspath'; usually '.git/hooks').\"; exit 2; }\ngit lfs pre-push \"$@\"\n";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 3 }); });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "commit-addresses-"));
  roots.push(root);
  const repo = join(root, "work");
  const remote = join(root, "remote.git");
  const run = (cwd: string, args: string[], env: Record<string, string> = {}) => spawnSync("git", args, {
    cwd, encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...env },
  });
  const ok = (cwd: string, args: string[], env?: Record<string, string>) => {
    const result = run(cwd, args, env);
    expect(result.status, `git ${args.join(" ")}: ${result.stderr}`).toBe(0);
    return result.stdout.trim();
  };
  ok(root, ["init", "--quiet", "--bare", "-b", "main", remote]);
  ok(root, ["init", "--quiet", "-b", "main", repo]);
  ok(repo, ["remote", "add", "origin", remote]);
  const commit = (message: string, { author = NO_REPLY, committer = author, date = AFTER, committed = date } = {}) => {
    appendFileSync(join(repo, "notes.txt"), `${message}\n`);
    ok(repo, ["add", "notes.txt"]);
    ok(repo, ["commit", "--quiet", "-m", message], {
      GIT_AUTHOR_NAME: "Jane Doe", GIT_AUTHOR_EMAIL: author, GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_NAME: "Jane Doe", GIT_COMMITTER_EMAIL: committer, GIT_COMMITTER_DATE: committed,
    });
    return ok(repo, ["rev-parse", "HEAD"]);
  };
  const push = (extra: string[] = [], env: Record<string, string> = {}) => run(repo, ["push", ...extra, "origin", "HEAD:refs/heads/topic"], env);
  const remoteTopic = () => run(remote, ["rev-parse", "--verify", "--quiet", "refs/heads/topic"]).stdout.trim();
  return { root, repo, ok, commit, push, remoteTopic };
}

/** A clone whose pre-push hook is the one `delivery bootstrap` writes, running this checkout's `delivery pre-push`. */
async function hooked() {
  const clone = fixture();
  expect(await installPrePushHook({ cwd: clone.repo, root: CHECKOUT })).toMatch(/^installed the shared pre-push hook /);
  return clone;
}

describe("commit address check before a push", () => {
  it("refuses a push whose new commits carry a personal address, naming commits and fields but no address", async () => {
    const { commit, push, remoteTopic } = await hooked();
    commit("base");
    const byAuthor = commit("written elsewhere", { author: PERSONAL, committer: NO_REPLY });
    const byCommitter = commit("rebased elsewhere", { author: NO_REPLY, committer: PERSONAL });
    const byTrailer = commit(`paired work\n\nCo-authored-by: Jane Doe <${PERSONAL}>`);
    const result = push();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(new RegExp(`${byAuthor.slice(0, 12)} author\\r?\\n`));
    expect(result.stderr).toMatch(new RegExp(`${byCommitter.slice(0, 12)} committer\\r?\\n`));
    expect(result.stderr).toMatch(new RegExp(`${byTrailer.slice(0, 12)} trailer\\r?\\n`));
    expect(result.stderr).not.toContain(PERSONAL);
    expect(remoteTopic()).toBe("");
  });

  it("lets a push through whose new commits carry only GitHub no-reply addresses", async () => {
    const { commit, push, remoteTopic } = await hooked();
    commit("base");
    const head = commit(`paired work\n\nCo-authored-by: Jane Doe <${NO_REPLY}>`);
    expect(push().status).toBe(0);
    expect(remoteTopic()).toBe(head);
  });

  it("does not hold a push for commits the remote already has, or authored before the rule began", async () => {
    const { commit, push, remoteTopic } = await hooked();
    commit("published before the check existed", { author: PERSONAL });
    expect(push(["--no-verify"]).status).toBe(0);
    commit("older work rebased today", { author: PERSONAL, committer: NO_REPLY, date: BEFORE, committed: AFTER });
    const head = commit("new work");
    expect(push().status).toBe(0);
    expect(remoteTopic()).toBe(head);
  });
});

// A repository that keeps its own hooks folder runs the shared check through the bootstrap file it carries.
describe("repository bootstrap template in pre-push mode", () => {
  it("passes a clean push, fails a refused one, and fails when the shared check is not on the machine", () => {
    const { root, repo, ok, commit, push, remoteTopic } = fixture();
    const hooks = join(root, "hooks");
    mkdirSync(hooks);
    writeFileSync(join(hooks, "pre-push"), `#!/bin/sh\nnode "${TEMPLATE}" pre-push "$1" || exit 1\n`, { mode: 0o755 });
    ok(repo, ["config", "core.hooksPath", hooks]);
    // The machine's managed copy, standing in for a download: its command is this checkout's.
    const home = join(root, "home");
    mkdirSync(join(home, ".workflow", "bin"), { recursive: true });
    writeFileSync(join(home, ".workflow", "bin", "delivery.mjs"), `await import(${JSON.stringify(pathToFileURL(join(CHECKOUT, "bin", "delivery.mjs")).href)});\n`);
    const machine = (folder: string) => ({ HOME: folder, USERPROFILE: folder, CI: "", WORKFLOW_BOOTSTRAP_SKIP: "1" });

    const clean = commit("base");
    expect(push([], machine(home)).status).toBe(0);
    expect(remoteTopic()).toBe(clean);

    const personal = commit("written elsewhere", { author: PERSONAL, committer: NO_REPLY });
    const refused = push([], machine(home));
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toMatch(new RegExp(`${personal.slice(0, 12)} author\\r?\\n`));
    expect(refused.stderr).not.toContain(PERSONAL);

    const bare = join(root, "bare-home");
    mkdirSync(bare);
    const missing = push([], machine(bare));
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toContain("Push refused: the shared commit address check is not on this machine");
    expect(remoteTopic()).toBe(clean);
  });
});

describe("where the bootstrap writes the pre-push hook", () => {
  it("writes it only into the clone's own hooks folder, over nothing but an older hook of its own", async () => {
    const { root, repo, ok } = fixture();
    const own = join(repo, ".git", "hooks", "pre-push");
    const older = prePushHook(join(root, "earlier-home", ".workflow"));
    writeFileSync(own, older, { mode: 0o755 });
    expect(await installPrePushHook({ cwd: repo, root: CHECKOUT })).toMatch(/^updated the shared pre-push hook /);
    expect(readFileSync(own, "utf8")).toBe(prePushHook(CHECKOUT));

    writeFileSync(own, LFS_HOOK);
    expect(await installPrePushHook({ cwd: repo, root: CHECKOUT })).toMatch(/^left the existing pre-push hook /);
    expect(readFileSync(own, "utf8")).toBe(LFS_HOOK);

    rmSync(own);
    mkdirSync(join(repo, ".git", "lfs"));
    expect(await installPrePushHook({ cwd: repo, root: CHECKOUT })).toMatch(/this clone uses Git LFS/);
    expect(() => readFileSync(own)).toThrow();

    // A folder core.hooksPath names belongs to the repository or the machine, even when it has no pre-push hook.
    const shared = join(root, "machine-hooks");
    mkdirSync(shared);
    ok(repo, ["config", "core.hooksPath", shared]);
    expect(await installPrePushHook({ cwd: repo, root: CHECKOUT })).toMatch(/does not run the shared commit address check/);
    expect(() => readFileSync(join(shared, "pre-push"))).toThrow();
    writeFileSync(join(shared, "pre-push"), "#!/bin/sh\nnode tools/workflow-bootstrap/workflow-bootstrap.mjs pre-push \"$1\" || exit 1\n");
    expect(await installPrePushHook({ cwd: repo, root: CHECKOUT })).toBeNull();

    expect(await installPrePushHook({ cwd: root, root: CHECKOUT })).toBeNull();
  });
});

describe("commit address check on a pull request", () => {
  const dependabot = JSON.parse(readFileSync("test/fixtures/commit-addresses/dependabot-commit.json", "utf8"));
  // GitHub's pull-request commit list, one entry per commit, as the Delivery check reads it.
  const entry = (sha: string, { author = NO_REPLY, committer = "noreply@github.com", date = AFTER, message = "fix: keep the total" } = {}) => ({
    sha: sha.repeat(40), commit: { author: { name: "Jane Doe", email: author, date }, committer: { name: "GitHub", email: committer, date }, message },
  });
  const reader = (commits: unknown[]) => ({ pages: async (path: string) => { expect(path).toBe("/pulls/7/commits"); return commits; } });

  it("names each commit and field that carries a personal address, never the address", async () => {
    const commits = [
      entry("a"),
      // The real Dependabot commit, dated after the rule began: its Signed-off-by names GitHub's own address.
      { ...dependabot, commit: { ...dependabot.commit, author: { ...dependabot.commit.author, date: AFTER } } },
      entry("b", { author: PERSONAL }),
      entry("c", { committer: PERSONAL }),
      entry("d", { message: `fix: paired\n\nCo-authored-by: Jane Doe <${PERSONAL}>` }),
      entry("e", { author: PERSONAL, date: BEFORE }),
    ];
    const detail = await inspectCommitAddresses(reader(commits), { number: 7, commits: commits.length });
    expect(detail).toBe(`${"b".repeat(12)} author; ${"c".repeat(12)} committer; ${"d".repeat(12)} trailer`);
    expect(detail).not.toContain(PERSONAL);
    expect(await inspectCommitAddresses(reader(commits.slice(0, 2)), { number: 7, commits: 2 })).toBeNull();
  });

  it("refuses a pull request with more commits than GitHub lists", async () => {
    const listed = Array.from({ length: 250 }, () => entry("a"));
    expect(await inspectCommitAddresses(reader(listed), { number: 7, commits: 260 })).toBe("10 more commits than GitHub lists could not be read");
  });
});
