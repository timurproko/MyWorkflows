import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupLocalBranches } from "../scripts/branch-cleanup.mjs";
import { defaultGit } from "../scripts/worktree-cleanup.mjs";

const run = promisify(execFile);
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 3 }); });

async function git(cwd: string, ...args: string[]) {
  return (await run("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", "-c", "commit.gpgsign=false", ...args], { cwd })).stdout.trim();
}

async function repository() {
  const root = realpathSync.native(await mkdtemp(join(tmpdir(), "delivery-branches-")));
  roots.push(root);
  const origin = join(root, "origin.git"), primary = join(root, "primary");
  await git(root, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  await git(root, "clone", "--quiet", origin, primary);
  await writeFile(join(primary, "readme.txt"), "one");
  await git(primary, "add", "-A");
  await git(primary, "commit", "--quiet", "-m", "initial");
  await git(primary, "push", "--quiet", "origin", "HEAD:main");
  return { root, primary };
}

/** A published branch with one commit, its pull-request head retained by origin, then the branch deleted on origin. */
async function publishedThenDeleted(primary: string, name: string, number: number, { deleteRemote = true } = {}) {
  await git(primary, "checkout", "--quiet", "-b", name, "main");
  await writeFile(join(primary, `${number}.txt`), name);
  await git(primary, "add", "-A");
  await git(primary, "commit", "--quiet", "-m", name);
  await git(primary, "push", "--quiet", "-u", "origin", name);
  const head = await git(primary, "rev-parse", "HEAD");
  await git(primary, "push", "--quiet", "origin", `${head}:refs/pull/${number}/head`);
  await git(primary, "checkout", "--quiet", "main");
  if (deleteRemote) await git(primary, "push", "--quiet", "origin", "--delete", name);
  return head;
}

async function commitOn(primary: string, branch: string, file: string) {
  await git(primary, "checkout", "--quiet", branch);
  await writeFile(join(primary, file), file);
  await git(primary, "add", "-A");
  await git(primary, "commit", "--quiet", "-m", file);
  await git(primary, "checkout", "--quiet", "main");
}

const pulls = (table: Record<string, object[]>) => async (_cwd: string, branch: string) => table[branch] ?? [];
const sweep = async (primary: string, findPulls: any, apply = false) => {
  await git(primary, "fetch", "--quiet", "--prune", "origin");
  return cleanupLocalBranches({ primary, defaultBranch: "main", apply, git: defaultGit, findPulls });
};
const byName = (items: any[]) => Object.fromEntries(items.map(item => [item.name, item]));
const exists = async (primary: string, branch: string) => (await git(primary, "branch", "--list", branch)) !== "";

describe("branch cleanup", { timeout: 60_000 }, () => {
  it("reports a gone-upstream squash-merged branch without deleting in preview, then deletes it on apply", async () => {
    const { primary } = await repository();
    const head = await publishedThenDeleted(primary, "feature/done", 7);
    const findPulls = pulls({ "feature/done": [{ number: 7, state: "MERGED", head, base: "main" }] });
    const preview = byName(await sweep(primary, findPulls));
    expect(preview["feature/done"]).toMatchObject({ action: "delete", result: "planned", reasonCode: "pull-merged", pull: { number: 7 } });
    expect(await exists(primary, "feature/done")).toBe(true);
    const applied = byName(await sweep(primary, findPulls, true));
    expect(applied["feature/done"]).toMatchObject({ result: "applied" });
    expect(await exists(primary, "feature/done")).toBe(false);
  });

  it("keeps a merged branch with a commit after the pull request and counts it", async () => {
    const { primary } = await repository();
    const head = await publishedThenDeleted(primary, "feature/ahead", 8);
    await commitOn(primary, "feature/ahead", "later.txt");
    const items = byName(await sweep(primary, pulls({ "feature/ahead": [{ number: 8, state: "MERGED", head, base: "main" }] }), true));
    expect(items["feature/ahead"]).toMatchObject({ action: "keep", reasonCode: "unpublished-commits", extraCommits: 1 });
    expect(await exists(primary, "feature/ahead")).toBe(true);
  });

  it("deletes a closed branch only at GitHub's exact retained head, and keeps extra commits with their count", async () => {
    const { primary } = await repository();
    const exact = await publishedThenDeleted(primary, "fix/closed", 9);
    const extra = await publishedThenDeleted(primary, "fix/extra", 10);
    await commitOn(primary, "fix/extra", "a.txt");
    await commitOn(primary, "fix/extra", "b.txt");
    const items = byName(await sweep(primary, pulls({
      "fix/closed": [{ number: 9, state: "CLOSED", head: exact, base: "main" }],
      "fix/extra": [{ number: 10, state: "CLOSED", head: extra, base: "main" }] }), true));
    expect(items["fix/closed"]).toMatchObject({ result: "applied", reasonCode: "pull-closed" });
    expect(items["fix/extra"]).toMatchObject({ result: "kept", reasonCode: "unpublished-commits", extraCommits: 2 });
    expect(await exists(primary, "fix/closed")).toBe(false);
    // The closed head is still recoverable from origin.
    expect(await git(primary, "ls-remote", "origin", "refs/pull/9/head")).toContain(exact);
  });

  it("keeps a branch when the retained head disagrees with GitHub or the lookup fails", async () => {
    const { primary } = await repository();
    const head = await publishedThenDeleted(primary, "fix/mismatch", 11);
    await publishedThenDeleted(primary, "fix/offline", 12);
    const findPulls = async (_cwd: string, branch: string) => {
      if (branch === "fix/offline") throw new Error("no network");
      return [{ number: 11, state: "CLOSED", head: head.replace(/^./, c => (c === "0" ? "1" : "0")), base: "main" }];
    };
    const items = byName(await sweep(primary, findPulls, true));
    expect(items["fix/mismatch"]).toMatchObject({ result: "failed", reasonCode: "pull-head-unverified" });
    expect(items["fix/offline"]).toMatchObject({ result: "failed", reasonCode: "pull-lookup-failed" });
    expect(await exists(primary, "fix/mismatch") && await exists(primary, "fix/offline")).toBe(true);
  });

  it("keeps checked-out, never-published, still-published, open and pull-less branches", async () => {
    const { primary } = await repository();
    const out = await publishedThenDeleted(primary, "feature/out", 13);
    await git(primary, "worktree", "add", "--quiet", join(primary, "..", "linked"), "feature/out");
    await git(primary, "branch", "feature/private");
    await publishedThenDeleted(primary, "feature/live", 14, { deleteRemote: false });
    const open = await publishedThenDeleted(primary, "feature/open", 15);
    await publishedThenDeleted(primary, "feature/nopull", 16);
    const items = byName(await sweep(primary, pulls({
      "feature/out": [{ number: 13, state: "MERGED", head: out, base: "main" }],
      "feature/open": [{ number: 15, state: "OPEN", head: open, base: "main" }] }), true));
    expect(items["feature/out"].reasonCode).toBe("checked-out");
    expect(items["feature/private"]).toMatchObject({ reasonCode: "no-upstream", policy: true });
    expect(items["feature/private"].lastCommitAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(items["feature/live"].reasonCode).toBe("upstream-present");
    expect(items["feature/open"].reasonCode).toBe("pull-open");
    expect(items["feature/nopull"].reasonCode).toBe("no-terminal-pull");
    expect(items.main).toBeUndefined();
    for (const name of ["feature/out", "feature/private", "feature/live", "feature/open", "feature/nopull"]) expect(await exists(primary, name)).toBe(true);
  });

  it("refuses to delete a branch whose tip moved after inspection", async () => {
    const { primary } = await repository();
    const head = await publishedThenDeleted(primary, "feature/moving", 17);
    let moved = false;
    const git2 = async (cwd: string, args: string[]) => {
      if (args[0] === "update-ref" && !moved) { moved = true; await commitOn(primary, "feature/moving", "race.txt"); }
      return defaultGit(cwd, args);
    };
    await git(primary, "fetch", "--quiet", "--prune", "origin");
    const [item] = await cleanupLocalBranches({ primary, defaultBranch: "main", apply: true, git: git2,
      findPulls: pulls({ "feature/moving": [{ number: 17, state: "MERGED", head, base: "main" }] }) });
    expect(item).toMatchObject({ result: "kept", reasonCode: "changed-during-cleanup" });
    expect(await exists(primary, "feature/moving")).toBe(true);
  });
});
