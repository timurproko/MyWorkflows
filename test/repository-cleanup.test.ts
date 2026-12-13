import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupRepository, formatCleanup } from "../scripts/repository-cleanup.mjs";
import { defaultGit } from "../scripts/worktree-cleanup.mjs";

const run = promisify(execFile);
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 3 }); });

async function git(cwd: string, ...args: string[]) {
  return (await run("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", "-c", "commit.gpgsign=false", ...args], { cwd })).stdout.trim();
}

async function repository() {
  const root = realpathSync.native(await mkdtemp(join(tmpdir(), "delivery-repo-cleanup-")));
  roots.push(root);
  const origin = join(root, "origin.git"), primary = join(root, "primary");
  await git(root, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  await git(root, "clone", "--quiet", origin, primary);
  await writeFile(join(primary, ".gitignore"), ".artifacts/\n.worktrees/\n");
  await git(primary, "add", "-A");
  await git(primary, "commit", "--quiet", "-m", "initial");
  await git(primary, "push", "--quiet", "origin", "HEAD:main");
  return { root, origin, primary };
}

async function publishedThenDeleted(primary: string, name: string, number: number) {
  await git(primary, "checkout", "--quiet", "-b", name, "main");
  await writeFile(join(primary, `${number}.txt`), name);
  await git(primary, "add", "-A");
  await git(primary, "commit", "--quiet", "-m", name);
  await git(primary, "push", "--quiet", "-u", "origin", name);
  const head = await git(primary, "rev-parse", "HEAD");
  await git(primary, "push", "--quiet", "origin", `${head}:refs/pull/${number}/head`);
  await git(primary, "checkout", "--quiet", "main");
  await git(primary, "push", "--quiet", "origin", "--delete", name);
  return head;
}

const exists = async (primary: string, branch: string) => (await git(primary, "branch", "--list", branch)) !== "";
const noPool = { slots: async () => { throw new Error("the pool was asked"); }, inspect: async () => { throw new Error("the pool was asked"); } };
const item = (report: any, name: string) => report.items.find((candidate: any) => candidate.name === name);
const defaultItem = (report: any) => report.items.find((candidate: any) => candidate.kind === "default");

/** Publish one commit to origin's main from a second clone, so the primary checkout is one behind. */
async function advanceOrigin(root: string, origin: string, file = "newer.txt") {
  const other = join(root, `other-${file}`);
  await git(root, "clone", "--quiet", origin, other);
  await writeFile(join(other, file), file);
  await git(other, "add", "-A");
  await git(other, "commit", "--quiet", "-m", file);
  await git(other, "push", "--quiet", "origin", "HEAD:main");
  return git(other, "rev-parse", "HEAD");
}

describe("repository cleanup: branches", { timeout: 60_000 }, () => {
  it("previews a verified stale branch without deleting it, then deletes it on apply and reads the default from origin", async () => {
    const { primary } = await repository();
    const head = await publishedThenDeleted(primary, "feature/done", 3);
    const findPulls = async () => [{ number: 3, state: "MERGED", head, base: "main" }];
    const preview = await cleanupRepository({ cwd: primary, findPulls, pool: noPool });
    expect(preview).toMatchObject({ version: 1, mode: "preview", status: "ok", repository: { defaultBranch: "main" }, phases: { branches: "done" } });
    expect(item(preview, "feature/done")).toMatchObject({ kind: "branch", action: "delete", result: "planned" });
    expect(formatCleanup(preview)).toContain("would delete branch feature/done");
    expect(await exists(primary, "feature/done")).toBe(true);

    const applied = await cleanupRepository({ cwd: primary, apply: true, findPulls, pool: noPool });
    expect(item(applied, "feature/done")).toMatchObject({ result: "applied" });
    expect(await exists(primary, "feature/done")).toBe(false);
  });

  it("treats a failed fetch as an error, never as a gone upstream", async () => {
    const { primary, origin } = await repository();
    const head = await publishedThenDeleted(primary, "feature/done", 4);
    await git(primary, "remote", "set-url", "origin", join(origin, "..", "missing.git"));
    const report = await cleanupRepository({ cwd: primary, apply: true, findPulls: async () => [{ number: 4, state: "MERGED", head, base: "main" }], pool: noPool });
    expect(report.status).toBe("error");
    expect(report.phases).toMatchObject({ fetch: "error", branches: "skipped" });
    expect(report.errors[0].message).toContain("git fetch --prune origin failed");
    expect(await exists(primary, "feature/done")).toBe(true);
  });

  it("reports a repository without origin as unavailable for branch cleanup", async () => {
    const { primary } = await repository();
    await git(primary, "branch", "feature/local");
    await git(primary, "remote", "remove", "origin");
    const report = await cleanupRepository({ cwd: primary, apply: true, findPulls: async () => { throw new Error("asked"); }, pool: noPool });
    expect(report).toMatchObject({ status: "ok", phases: { branches: "unavailable" } });
    expect(await exists(primary, "feature/local")).toBe(true);
  });

  it("path scope leaves unrelated branches unchanged", async () => {
    const { primary } = await repository();
    const head = await publishedThenDeleted(primary, "feature/unrelated", 5);
    const calls: string[][] = [];
    const recording = async (cwd: string, args: string[]) => { calls.push(args); return defaultGit(cwd, args); };
    await git(primary, "worktree", "add", "--quiet", "-b", "feature/task", join(primary, ".worktrees", "task"));
    const report = await cleanupRepository({ cwd: primary, apply: true, only: join(primary, ".worktrees", "task"), git: recording,
      findPulls: async () => [{ number: 5, state: "MERGED", head, base: "main" }], findMergedPull: async () => null, pool: noPool });
    expect(report.phases.branches).toBe("out-of-scope");
    expect(item(report, "feature/unrelated")).toBeUndefined();
    expect(calls.some(args => args[0] === "update-ref" || args[0] === "fetch")).toBe(false);
    expect(await exists(primary, "feature/unrelated")).toBe(true);
  });
});

describe("repository cleanup: default branch", { timeout: 60_000 }, () => {
  const none = async () => [];
  it("fast-forwards a clean primary default only on apply", async () => {
    const { root, origin, primary } = await repository();
    const before = await git(primary, "rev-parse", "HEAD");
    const published = await advanceOrigin(root, origin);
    const preview = await cleanupRepository({ cwd: primary, findPulls: none, pool: noPool });
    expect(defaultItem(preview)).toMatchObject({ name: "main", action: "fast-forward", result: "planned", ahead: 0, behind: 1 });
    expect(await git(primary, "rev-parse", "HEAD")).toBe(before);
    const applied = await cleanupRepository({ cwd: primary, apply: true, findPulls: none, pool: noPool });
    expect(defaultItem(applied)).toMatchObject({ result: "applied", head: published });
    expect(formatCleanup(applied)).toContain("fast-forwarded default main");
    expect(await git(primary, "rev-parse", "HEAD")).toBe(published);
    const again = await cleanupRepository({ cwd: primary, apply: true, findPulls: none, pool: noPool });
    expect(defaultItem(again)).toMatchObject({ action: "none", reasonCode: "up-to-date", behind: 0 });
  });

  it("refuses a dirty, elsewhere or diverged primary and reports the counts", async () => {
    const { root, origin, primary } = await repository();
    await advanceOrigin(root, origin);
    const before = await git(primary, "rev-parse", "HEAD");
    await writeFile(join(primary, "loose.txt"), "loose");
    let report = await cleanupRepository({ cwd: primary, apply: true, findPulls: none, pool: noPool });
    expect(defaultItem(report)).toMatchObject({ action: "keep", reasonCode: "primary-dirty", behind: 1 });
    await rm(join(primary, "loose.txt"));

    await git(primary, "checkout", "--quiet", "-b", "feature/elsewhere");
    report = await cleanupRepository({ cwd: primary, apply: true, findPulls: none, pool: noPool });
    expect(defaultItem(report)).toMatchObject({ action: "keep", reasonCode: "primary-not-on-default", behind: 1 });
    await git(primary, "checkout", "--quiet", "main");

    await writeFile(join(primary, "mine.txt"), "mine");
    await git(primary, "add", "-A");
    await git(primary, "commit", "--quiet", "-m", "mine");
    report = await cleanupRepository({ cwd: primary, apply: true, findPulls: none, pool: noPool });
    expect(defaultItem(report)).toMatchObject({ action: "keep", reasonCode: "default-diverged", ahead: 1, behind: 1 });
    expect(await git(primary, "rev-parse", "HEAD~1")).toBe(before);
  });

  it("path scope leaves a behind primary unchanged", async () => {
    const { root, origin, primary } = await repository();
    await advanceOrigin(root, origin);
    const before = await git(primary, "rev-parse", "HEAD");
    await git(primary, "worktree", "add", "--quiet", "-b", "feature/task", join(primary, ".worktrees", "task"));
    const report = await cleanupRepository({ cwd: primary, apply: true, only: join(primary, ".worktrees", "task"),
      findPulls: none, findMergedPull: async () => null, pool: noPool });
    expect(report.phases.default).toBe("out-of-scope");
    expect(defaultItem(report)).toBeUndefined();
    expect(await git(primary, "rev-parse", "HEAD")).toBe(before);
  });
});
