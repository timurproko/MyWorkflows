import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupRepository, formatCleanup } from "../scripts/repository-cleanup.mjs";
import { defaultGit } from "../scripts/worktree-cleanup.mjs";
import { readCleanupIdleSlots, writeCleanupIdleSlots, writePoolSetting } from "../scripts/worktree-pool.mjs";
import { existsSync } from "node:fs";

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

/** Slots like treehouse's: real detached worktrees outside the repository, listed by status --json, removed by destroy. */
async function fakePool(root: string, primary: string, count: number, { leased = [] as number[], busy = [] as number[] } = {}) {
  const slots: any[] = [];
  for (let number = 1; number <= count; number++) {
    const path = join(root, "pool", String(number), "primary");
    await git(primary, "worktree", "add", "--quiet", "--detach", path);
    slots.push({ name: String(number), path, status: leased.includes(number) ? "leased" : "available",
      lease_holder: leased.includes(number) ? "crew" : "", leased_at: leased.includes(number) ? "2026-12-13T10:00:00Z" : undefined,
      processes: busy.includes(number) ? [{ pid: 1, name: "node.exe" }] : [] });
  }
  const calls: string[][] = [];
  const refuse = new Set<string>();
  const pool = { calls, refuse,
    slots: async () => slots.map(slot => ({ ...slot })),
    inspect: async () => slots.map(slot => ({ ...slot })),
    async destroySafe(_cwd: string, path: string) {
      calls.push(["destroy", path, "--yes"]);
      if (refuse.has(path)) throw new Error("skipped: worktree has unlanded work (use --include-unlanded)");
      await git(primary, "worktree", "remove", path);
      slots.splice(slots.findIndex(slot => slot.path === path), 1);
    } };
  return { pool, paths: slots.map(slot => slot.path) };
}

describe("repository cleanup: idle pool slots", { timeout: 60_000 }, () => {
  const none = async () => [];
  it("keeps two warm idle slots and destroys only the excess with treehouse's single-slot safe destroy", async () => {
    const { root, primary } = await repository();
    const settingsFile = join(root, "settings.json");
    const { pool, paths } = await fakePool(root, primary, 5, { leased: [5] });
    const preview = await cleanupRepository({ cwd: primary, findPulls: none, pool, settingsFile, findMergedPull: async () => null, now: Date.parse("2026-12-13T12:00:00Z") });
    const slot = (report: any, name: string) => report.items.filter((item: any) => item.kind === "slot" && item.name === name);
    expect(preview.pool).toMatchObject({ inspected: true, total: 5, leased: 1, idle: 4, keepIdle: 2 });
    expect(slot(preview, "1")[0]).toMatchObject({ action: "keep", reasonCode: "warm-reserve", policy: true });
    expect(slot(preview, "3")[0]).toMatchObject({ action: "destroy", result: "planned" });
    // A leased slot is its task's worktree item, with the lease's holder and age added.
    const leased = preview.items.filter((item: any) => item.path?.toLowerCase() === paths[4].replaceAll("\\", "/").toLowerCase());
    expect(leased).toHaveLength(1);
    expect(leased[0]).toMatchObject({ kind: "slot", reasonCode: "no-branch", holder: "crew", ageSeconds: 7200, leasedAt: "2026-12-13T10:00:00Z" });
    expect(pool.calls).toEqual([]);

    pool.refuse.add(paths[3]);
    const applied = await cleanupRepository({ cwd: primary, apply: true, findPulls: none, pool, settingsFile, findMergedPull: async () => null });
    expect(pool.calls).toEqual([["destroy", paths[2], "--yes"], ["destroy", paths[3], "--yes"]]);
    expect(slot(applied, "3")[0]).toMatchObject({ result: "applied" });
    expect(typeof slot(applied, "3")[0].bytes).toBe("number");
    expect(slot(applied, "4")[0]).toMatchObject({ action: "keep", reasonCode: "treehouse-refused" });
    expect(applied.pool.trimmed).toBe(1);
    expect(formatCleanup(applied)).toContain("destroyed slot 3");
    expect(existsSync(paths[0]) && existsSync(paths[1]) && existsSync(paths[3]) && existsSync(paths[4])).toBe(true);
    expect(existsSync(paths[2])).toBe(false);
  });

  it("follows the machine setting, keeps dirty or busy idle slots, and refuses an unreadable setting or pool", async () => {
    const { root, primary } = await repository();
    const settingsFile = join(root, "settings.json");
    await writePoolSetting(true, settingsFile);
    await writeCleanupIdleSlots(0, settingsFile);
    expect(JSON.parse(await readFile(settingsFile, "utf8"))).toEqual({ pooledWorktrees: true, cleanupIdleSlots: 0 });
    const { pool, paths } = await fakePool(root, primary, 3, { busy: [2] });
    await writeFile(join(paths[0], "loose.txt"), "loose");
    await mkdir(join(paths[2], ".artifacts"));
    await writeFile(join(paths[2], ".artifacts", "KEEP"), "");
    const report = await cleanupRepository({ cwd: primary, apply: true, findPulls: none, pool, settingsFile, findMergedPull: async () => null });
    const codes = report.items.filter((item: any) => item.kind === "slot").map((item: any) => [item.name, item.reasonCode]);
    expect(codes).toEqual(expect.arrayContaining([["1", "uncommitted"], ["2", "slot-in-use"], ["3", "keep-marker"]]));
    expect(pool.calls).toEqual([]);

    await writeFile(settingsFile, JSON.stringify({ cleanupIdleSlots: 1.5 }));
    await expect(readCleanupIdleSlots(settingsFile)).rejects.toThrow("whole number");
    const refused = await cleanupRepository({ cwd: primary, apply: true, findPulls: none, pool, settingsFile, findMergedPull: async () => null });
    expect(refused.phases.pool).toBe("error");
    const broken = { ...pool, inspect: async () => { throw new Error("treehouse status --json did not print a list of slots"); } };
    await writeCleanupIdleSlots(0, settingsFile);
    const unreadable = await cleanupRepository({ cwd: primary, apply: true, findPulls: none, pool: broken, settingsFile, findMergedPull: async () => null });
    expect(unreadable.errors).toEqual(expect.arrayContaining([{ phase: "pool", message: expect.stringContaining("did not print a list") }]));
    expect(pool.calls).toEqual([]);
  });

  it("keeps a merged leased slot while a process still runs in it", async () => {
    const { root, primary } = await repository();
    const settingsFile = join(root, "settings.json");
    const { pool, paths } = await fakePool(root, primary, 1, { leased: [1], busy: [1] });
    await git(paths[0], "checkout", "--quiet", "-b", "feature/held");
    const head = await git(paths[0], "rev-parse", "HEAD");
    const report = await cleanupRepository({ cwd: primary, apply: true, findPulls: none, pool, settingsFile,
      findMergedPull: async () => ({ number: 9, head }) });
    expect(report.items.find((item: any) => item.name === "feature/held")).toMatchObject({ kind: "slot", action: "keep", reasonCode: "slot-in-use", holder: "crew" });
    expect(existsSync(paths[0])).toBe(true);
  });

  it("path scope leaves excess idle slots unchanged", async () => {
    const { root, primary } = await repository();
    const { pool } = await fakePool(root, primary, 4);
    await git(primary, "worktree", "add", "--quiet", "-b", "feature/task", join(primary, ".worktrees", "task"));
    const report = await cleanupRepository({ cwd: primary, apply: true, only: join(primary, ".worktrees", "task"), findPulls: none, pool,
      settingsFile: join(root, "settings.json"), findMergedPull: async () => null });
    expect(report.phases.pool).toBe("out-of-scope");
    expect(pool.calls).toEqual([]);
  });
});

describe("repository cleanup: one worktree solution", { timeout: 60_000 }, () => {
  const none = async () => [];
  it("prunes a stale registration only when its folder is positively absent, and never a locked one", async () => {
    const { root, primary } = await repository();
    const gone = join(primary, ".worktrees", "gone"), held = join(primary, ".worktrees", "held");
    await git(primary, "worktree", "add", "--quiet", "--detach", gone);
    await git(primary, "worktree", "add", "--quiet", "--detach", held);
    await git(primary, "worktree", "lock", held);
    await rm(gone, { recursive: true, force: true });
    await rm(held, { recursive: true, force: true });
    const settingsFile = join(root, "settings.json");
    const registrations = (report: any) => report.items.filter((item: any) => item.kind === "registration");
    const preview = await cleanupRepository({ cwd: primary, findPulls: none, pool: noPool, settingsFile });
    expect(registrations(preview)).toMatchObject([{ path: gone.replaceAll("\\", "/"), action: "prune", result: "planned" }]);
    expect(preview.items.find((item: any) => item.reasonCode === "locked")).toMatchObject({ action: "keep", path: held.replaceAll("\\", "/") });

    let report = await cleanupRepository({ cwd: primary, apply: true, findPulls: none, pool: noPool, settingsFile });
    expect(registrations(report)).toMatchObject([{ result: "applied", reasonCode: "registration-stale" }]);
    const listed = await git(primary, "worktree", "list");
    expect(listed).not.toContain("gone");
    expect(listed).toContain("held");
    expect(existsSync(join(primary, ".worktrees"))).toBe(true);

    await git(primary, "worktree", "unlock", held);
    report = await cleanupRepository({ cwd: primary, apply: true, findPulls: none, pool: noPool, settingsFile });
    expect(await git(primary, "worktree", "list")).not.toContain(".worktrees");
    // The parent was emptied; it goes too, but only because it is empty.
    expect(report.items.find((item: any) => item.reasonCode === "empty-parent")).toMatchObject({ result: "applied" });
    expect(existsSync(join(primary, ".worktrees"))).toBe(false);
  });

  it("prunes nothing while one stale registration outside .worktrees/ cannot be checked against the pool", async () => {
    const { root, primary } = await repository();
    const gone = join(primary, ".worktrees", "gone"), outside = join(root, "elsewhere");
    await git(primary, "worktree", "add", "--quiet", "--detach", gone);
    await git(primary, "worktree", "add", "--quiet", "--detach", outside);
    await rm(gone, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
    const report = await cleanupRepository({ cwd: primary, apply: true, findPulls: none, pool: noPool, settingsFile: join(root, "settings.json") });
    expect(report.items.filter((item: any) => item.kind === "registration").map((item: any) => item.reasonCode).sort()).toEqual(["pool-unverified", "prune-blocked"]);
    expect(await git(primary, "worktree", "list")).toContain("gone");
  });

  it("keeps an unregistered .worktrees folder and the parent that holds it", async () => {
    const { root, primary } = await repository();
    await mkdir(join(primary, ".worktrees", "by-hand"), { recursive: true });
    await writeFile(join(primary, ".worktrees", "by-hand", "notes.txt"), "work");
    const report = await cleanupRepository({ cwd: primary, apply: true, findPulls: none, pool: noPool, settingsFile: join(root, "settings.json") });
    expect(report.items.find((item: any) => item.kind === "folder")).toMatchObject({ name: "by-hand", action: "keep", reasonCode: "unregistered-folder" });
    expect(existsSync(join(primary, ".worktrees", "by-hand", "notes.txt"))).toBe(true);
  });

  it("removes a merged clean legacy worktree on a pooled machine and reports the solution as exclusive", async () => {
    const { root, primary } = await repository();
    const settingsFile = join(root, "settings.json");
    const legacy = join(primary, ".worktrees", "old");
    await git(primary, "worktree", "add", "--quiet", "-b", "feature/old", legacy);
    const head = await git(legacy, "rev-parse", "HEAD");
    const pool = { slots: async () => [], inspect: async () => [], version: async () => "v3.1.8" };
    const before = await cleanupRepository({ cwd: primary, findPulls: none, pool, settingsFile, findMergedPull: async () => ({ number: 1, head }) });
    expect(before.worktreeSolution).toMatchObject({ mode: "pooled", legacyCount: 1, outsideCount: 0, exclusive: false });
    const after = await cleanupRepository({ cwd: primary, apply: true, findPulls: none, pool, settingsFile, findMergedPull: async () => ({ number: 1, head }) });
    expect(after.items.find((item: any) => item.name === "feature/old")).toMatchObject({ kind: "worktree", action: "remove", result: "applied" });
    expect(after.worktreeSolution).toMatchObject({ legacyCount: 0, exclusive: true });
    expect(existsSync(join(primary, ".worktrees"))).toBe(false);
  });

  it("path scope leaves registrations and the parent alone", async () => {
    const { root, primary } = await repository();
    const gone = join(primary, ".worktrees", "gone");
    await git(primary, "worktree", "add", "--quiet", "--detach", gone);
    await rm(gone, { recursive: true, force: true });
    await git(primary, "worktree", "add", "--quiet", "-b", "feature/task", join(primary, ".worktrees", "task"));
    const report = await cleanupRepository({ cwd: primary, apply: true, only: join(primary, ".worktrees", "task"), findPulls: none, pool: noPool,
      settingsFile: join(root, "settings.json"), findMergedPull: async () => null });
    expect(report.phases.registrations).toBe("out-of-scope");
    expect(await git(primary, "worktree", "list")).toContain("gone");
  });
});
