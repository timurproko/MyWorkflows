import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupRepository, exitCode, formatCleanup, summaryLine } from "../scripts/repository-cleanup.mjs";
import { listPending } from "../scripts/cleanup-pending.mjs";
import { defaultGit } from "../scripts/worktree-cleanup.mjs";
import { defaultPool, readCleanupIdleSlots, writeCleanupIdleSlots, writePoolSetting } from "../scripts/worktree-pool.mjs";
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

/** Every run in these tests uses a journal and settings beside the repository, never the machine's. */
const clean = (options: any) => cleanupRepository({ pendingFile: join(options.cwd, "..", "pending.json"),
  settingsFile: join(options.cwd, "..", "settings.json"), ...options });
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
    const preview = await clean({ cwd: primary, findPulls, pool: noPool });
    expect(preview).toMatchObject({ version: 1, mode: "preview", status: "ok", repository: { defaultBranch: "main" }, phases: { branches: "done" } });
    expect(item(preview, "feature/done")).toMatchObject({ kind: "branch", action: "delete", result: "planned" });
    expect(formatCleanup(preview)).toContain("would delete branch feature/done");
    expect(await exists(primary, "feature/done")).toBe(true);

    const applied = await clean({ cwd: primary, apply: true, findPulls, pool: noPool });
    expect(item(applied, "feature/done")).toMatchObject({ result: "applied" });
    expect(await exists(primary, "feature/done")).toBe(false);
  });

  it("treats a failed fetch as an error, never as a gone upstream", async () => {
    const { primary, origin } = await repository();
    const head = await publishedThenDeleted(primary, "feature/done", 4);
    await git(primary, "remote", "set-url", "origin", join(origin, "..", "missing.git"));
    const report = await clean({ cwd: primary, apply: true, findPulls: async () => [{ number: 4, state: "MERGED", head, base: "main" }], pool: noPool });
    expect(report.status).toBe("error");
    expect(report.phases).toMatchObject({ fetch: "error", branches: "skipped" });
    expect(report.errors[0].message).toContain("git fetch --prune origin failed");
    expect(await exists(primary, "feature/done")).toBe(true);
  });

  it("reports a repository without origin as unavailable for branch cleanup", async () => {
    const { primary } = await repository();
    await git(primary, "branch", "feature/local");
    await git(primary, "remote", "remove", "origin");
    const report = await clean({ cwd: primary, apply: true, findPulls: async () => { throw new Error("asked"); }, pool: noPool });
    expect(report).toMatchObject({ status: "ok", phases: { branches: "unavailable" } });
    expect(await exists(primary, "feature/local")).toBe(true);
  });

  it("path scope leaves unrelated branches unchanged", async () => {
    const { primary } = await repository();
    const head = await publishedThenDeleted(primary, "feature/unrelated", 5);
    const calls: string[][] = [];
    const recording = async (cwd: string, args: string[]) => { calls.push(args); return defaultGit(cwd, args); };
    await git(primary, "worktree", "add", "--quiet", "-b", "feature/task", join(primary, ".worktrees", "task"));
    const report = await clean({ cwd: primary, apply: true, only: join(primary, ".worktrees", "task"), git: recording,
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
    const preview = await clean({ cwd: primary, findPulls: none, pool: noPool });
    expect(defaultItem(preview)).toMatchObject({ name: "main", action: "fast-forward", result: "planned", ahead: 0, behind: 1 });
    expect(await git(primary, "rev-parse", "HEAD")).toBe(before);
    const applied = await clean({ cwd: primary, apply: true, findPulls: none, pool: noPool });
    expect(defaultItem(applied)).toMatchObject({ result: "applied", head: published });
    expect(formatCleanup(applied)).toContain("fast-forwarded default main");
    expect(await git(primary, "rev-parse", "HEAD")).toBe(published);
    const again = await clean({ cwd: primary, apply: true, findPulls: none, pool: noPool });
    expect(defaultItem(again)).toMatchObject({ action: "none", reasonCode: "up-to-date", behind: 0 });
  });

  it("refuses a dirty, elsewhere or diverged primary and reports the counts", async () => {
    const { root, origin, primary } = await repository();
    await advanceOrigin(root, origin);
    const before = await git(primary, "rev-parse", "HEAD");
    await writeFile(join(primary, "loose.txt"), "loose");
    let report = await clean({ cwd: primary, apply: true, findPulls: none, pool: noPool });
    expect(defaultItem(report)).toMatchObject({ action: "keep", reasonCode: "primary-dirty", behind: 1 });
    await rm(join(primary, "loose.txt"));

    await git(primary, "checkout", "--quiet", "-b", "feature/elsewhere");
    report = await clean({ cwd: primary, apply: true, findPulls: none, pool: noPool });
    expect(defaultItem(report)).toMatchObject({ action: "keep", reasonCode: "primary-not-on-default", behind: 1 });
    await git(primary, "checkout", "--quiet", "main");

    await writeFile(join(primary, "mine.txt"), "mine");
    await git(primary, "add", "-A");
    await git(primary, "commit", "--quiet", "-m", "mine");
    report = await clean({ cwd: primary, apply: true, findPulls: none, pool: noPool });
    expect(defaultItem(report)).toMatchObject({ action: "keep", reasonCode: "default-diverged", ahead: 1, behind: 1 });
    expect(await git(primary, "rev-parse", "HEAD~1")).toBe(before);
  });

  it("refuses when the primary switches to a task branch during the fetch, and touches neither branch", async () => {
    const { root, origin, primary } = await repository();
    await advanceOrigin(root, origin);
    const before = await git(primary, "rev-parse", "HEAD");
    await git(primary, "branch", "feature/task");
    const switching = async (cwd: string, args: string[]) => {
      const out = await defaultGit(cwd, args);
      if (args[0] === "fetch") await git(primary, "checkout", "--quiet", "feature/task");
      return out;
    };
    const report = await clean({ cwd: primary, apply: true, git: switching, findPulls: none, pool: noPool });
    expect(defaultItem(report)).toMatchObject({ name: "main", action: "keep", result: "kept", reasonCode: "primary-not-on-default", behind: 1 });
    expect(report.summary.defaultCommits).toBe(0);
    expect(await git(primary, "rev-parse", "refs/heads/feature/task")).toBe(before);
    expect(await git(primary, "rev-parse", "refs/heads/main")).toBe(before);
  });

  it("refuses when the primary switches branch right before the merge", async () => {
    const { root, origin, primary } = await repository();
    await advanceOrigin(root, origin);
    const before = await git(primary, "rev-parse", "HEAD");
    await git(primary, "branch", "feature/task");
    const switching = async (cwd: string, args: string[]) => {
      const out = await defaultGit(cwd, args);
      if (args[0] === "status" && args.includes("--porcelain")) await git(primary, "checkout", "--quiet", "feature/task");
      return out;
    };
    const report = await clean({ cwd: primary, apply: true, git: switching, findPulls: none, pool: noPool });
    expect(defaultItem(report)).toMatchObject({ action: "keep", reasonCode: "changed-during-cleanup" });
    expect(await git(primary, "rev-parse", "refs/heads/feature/task")).toBe(before);
    expect(await git(primary, "rev-parse", "refs/heads/main")).toBe(before);
  });

  it("path scope leaves a behind primary unchanged", async () => {
    const { root, origin, primary } = await repository();
    await advanceOrigin(root, origin);
    const before = await git(primary, "rev-parse", "HEAD");
    await git(primary, "worktree", "add", "--quiet", "-b", "feature/task", join(primary, ".worktrees", "task"));
    const report = await clean({ cwd: primary, apply: true, only: join(primary, ".worktrees", "task"),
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
  return { pool, slots, paths: slots.map(slot => slot.path) };
}

describe("repository cleanup: idle pool slots", { timeout: 60_000 }, () => {
  const none = async () => [];
  it("keeps two warm idle slots and destroys only the excess with treehouse's single-slot safe destroy", async () => {
    const { root, primary } = await repository();
    const settingsFile = join(root, "settings.json");
    const { pool, paths } = await fakePool(root, primary, 5, { leased: [5] });
    const preview = await clean({ cwd: primary, findPulls: none, pool, settingsFile, findMergedPull: async () => null, now: Date.parse("2026-12-13T12:00:00Z") });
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
    const applied = await clean({ cwd: primary, apply: true, findPulls: none, pool, settingsFile, findMergedPull: async () => null });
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
    const report = await clean({ cwd: primary, apply: true, findPulls: none, pool, settingsFile, findMergedPull: async () => null });
    const codes = report.items.filter((item: any) => item.kind === "slot").map((item: any) => [item.name, item.reasonCode]);
    expect(codes).toEqual(expect.arrayContaining([["1", "uncommitted"], ["2", "slot-in-use"], ["3", "keep-marker"]]));
    expect(report.status).toBe("deferred");
    expect(exitCode(report)).toBe(1);
    expect(item(report, "2")).toMatchObject({ result: "deferred", policy: false, processes: [{ pid: 1, name: "node.exe" }] });
    expect(pool.calls).toEqual([]);

    await writeFile(settingsFile, JSON.stringify({ cleanupIdleSlots: 1.5 }));
    await expect(readCleanupIdleSlots(settingsFile)).rejects.toThrow("whole number");
    const refused = await clean({ cwd: primary, apply: true, findPulls: none, pool, settingsFile, findMergedPull: async () => null });
    expect(refused.phases.pool).toBe("error");
    const broken = { ...pool, inspect: async () => { throw new Error("treehouse status --json did not print a list of slots"); } };
    await writeCleanupIdleSlots(0, settingsFile);
    const unreadable = await clean({ cwd: primary, apply: true, findPulls: none, pool: broken, settingsFile, findMergedPull: async () => null });
    expect(unreadable.errors).toEqual(expect.arrayContaining([{ phase: "pool", message: expect.stringContaining("did not print a list") }]));
    expect(pool.calls).toEqual([]);
  });

  it("defers the current busy task, refreshes the journal when a slot is reused, and retries on a later apply", async () => {
    const { root, primary } = await repository();
    const pendingFile = join(root, "pending.json");
    const { pool, paths: [path], slots: [slot] } = await fakePool(root, primary, 1, { leased: [1], busy: [1] });
    const adapter = { ...pool, async giveBack(target: string) {
      pool.calls.push(["return", target]);
      await git(target, "checkout", "--quiet", "--detach");
      slot.status = "available";
    } };
    await git(path, "checkout", "--quiet", "-b", "feature/old");
    slot.branch = "feature/old";
    const head = await git(path, "rev-parse", "HEAD");
    const options = { cwd: primary, findPulls: none, pool: adapter, pendingFile, findMergedPull: async () => ({ number: 9, head }) };
    const first = await clean({ ...options, apply: true, only: path });
    expect(first).toMatchObject({ status: "deferred", pending: { total: 1 }, summary: { slotsReturned: 0 } });
    expect(item(first, "feature/old")).toMatchObject({ kind: "slot", result: "deferred", reasonCode: "slot-in-use", processes: [{ pid: 1, name: "node.exe" }] });
    expect(exitCode(first)).toBe(1);
    expect(await exists(primary, "feature/old")).toBe(true);

    await git(path, "checkout", "--quiet", "-b", "feature/current");
    slot.branch = "feature/current";
    slot.processes = [{ pid: 22, name: "C:/some/path/runner.exe\n", argv: ["private argument"] }];
    const busy = await clean({ ...options, apply: true });
    expect(busy).toMatchObject({ status: "deferred", pending: { total: 1 }, summary: { slotsReturned: 0 } });
    expect(item(busy, "feature/current")).toMatchObject({ kind: "slot", action: "keep", result: "deferred", policy: false,
      reasonCode: "slot-in-use", holder: "crew", processes: [{ pid: 22, name: "runner.exe" }] });
    expect(formatCleanup(busy)).toContain("runner.exe (PID 22)");
    expect(formatCleanup(busy)).not.toContain("[object Object]");
    const pending = (await listPending({ file: pendingFile })).repositories[0].items.find(item => item.kind === "slot");
    expect(pending).toMatchObject({ name: "feature/current", result: "deferred", processes: [{ pid: 22, name: "runner.exe" }], observations: 1 });
    expect(JSON.stringify({ busy, pending })).not.toContain("private argument");
    expect(pool.calls).toEqual([]);

    slot.processes = [];
    const preview = await clean({ ...options });
    expect(item(preview, "feature/current")).toMatchObject({ action: "return", result: "planned" });
    expect(preview.pending.items.find(item => item.kind === "slot")).toMatchObject({ result: "deferred", name: "feature/current", processes: [] });
    expect(pool.calls).toEqual([]);
    const applied = await clean({ ...options, apply: true, only: path });
    expect(applied).toMatchObject({ status: "ok", pending: { total: 0 }, summary: { slotsReturned: 1 } });
    expect(pool.calls).toEqual([["return", path]]);
    expect(await exists(primary, "feature/current")).toBe(false);
    expect(await exists(primary, "feature/old")).toBe(true);
  });

  it("keeps a busy retry record when a scoped preview cannot read the pool", async () => {
    const { root, primary } = await repository();
    const pendingFile = join(root, "pending.json");
    const { pool, paths: [path], slots: [slot] } = await fakePool(root, primary, 1, { leased: [1], busy: [1] });
    await git(path, "checkout", "--quiet", "-b", "fix/held");
    slot.branch = "fix/held";
    const head = await git(path, "rev-parse", "HEAD");
    const options = { cwd: primary, only: path, pendingFile, findMergedPull: async () => ({ number: 9, head }) };
    const first = await clean({ ...options, pool, apply: true });
    expect(first).toMatchObject({ status: "deferred", pending: { total: 1 } });
    const before = await readFile(pendingFile, "utf8");
    const broken = { ...pool, slots: defaultPool.slots, async inspect() { throw new Error("Treehouse status unreadable"); } };
    const preview = await clean({ ...options, pool: broken });
    expect(preview.pending).toMatchObject({ total: 1, deferred: 1, items: [{ kind: "slot", name: "fix/held", result: "deferred",
      reasonCode: "slot-in-use", processes: [{ pid: 1, name: "node.exe" }] }] });
    expect(await readFile(pendingFile, "utf8")).toBe(before);
    expect(await git(path, "branch", "--show-current")).toBe("fix/held");
    expect(pool.calls).toEqual([]);
  });

  it("journals the current task and holders when a slot is reused between bulk scans", async () => {
    const { root, primary } = await repository();
    const pendingFile = join(root, "pending.json");
    const { pool, paths: [path], slots: [slot] } = await fakePool(root, primary, 1, { leased: [1] });
    await git(path, "checkout", "--quiet", "-b", "fix/old");
    Object.assign(slot, { branch: "fix/old", processes: [{ pid: 11, name: "old.exe" }] });
    const head = await git(path, "rev-parse", "HEAD");
    const findMergedPull = async (_primary: string, branch: string) => {
      expect(branch).toBe("fix/old");
      return { number: 9, head };
    };
    const options = { cwd: primary, pendingFile, findPulls: none, findMergedPull, apply: true };
    await clean({ ...options, pool, only: path });
    const neverReturn = async (target: string) => { pool.calls.push(["return", target]); throw new Error("must not return a replacement"); };
    const report = await clean({ ...options, pool: { ...pool, giveBack: neverReturn, async inspect() {
      await git(path, "checkout", "--quiet", "-b", "fix/new");
      Object.assign(slot, { branch: "fix/new", processes: [{ pid: 22, name: "new.exe", argv: ["private argument"] }] });
      return pool.inspect();
    } } });
    expect(report).toMatchObject({ status: "deferred", pending: { total: 1 }, summary: { slotsReturned: 0 } });
    expect(report.items.filter(item => item.kind === "slot")).toMatchObject([{ name: "fix/new", action: "keep", result: "deferred",
      reasonCode: "slot-in-use", pull: null, processes: [{ pid: 22, name: "new.exe" }] }]);
    const pending = (await listPending({ file: pendingFile })).repositories[0].items.filter(item => item.kind === "slot");
    expect(pending).toMatchObject([{ name: "fix/new", result: "deferred", observations: 1, processes: [{ pid: 22, name: "new.exe" }] }]);
    expect(JSON.stringify(pending)).not.toMatch(/old\.exe|private argument/);
    expect(pool.calls).toEqual([]);
    expect(await git(path, "branch", "--show-current")).toBe("fix/new");
    expect(await exists(primary, "fix/old")).toBe(true);
  });

  it("defers an unleased in-use slot even without process details", async () => {
    const { root, primary } = await repository();
    const { pool, slots: [slot] } = await fakePool(root, primary, 1);
    slot.status = "in-use";
    const report = await clean({ cwd: primary, apply: true, findPulls: none, pool, findMergedPull: none });
    expect(report).toMatchObject({ status: "deferred", pending: { total: 1 } });
    expect(item(report, "1")).toMatchObject({ result: "deferred", reasonCode: "slot-in-use", processes: [] });
    expect(pool.calls).toEqual([]);
  });

  it("path scope leaves excess idle slots unchanged", async () => {
    const { root, primary } = await repository();
    const { pool } = await fakePool(root, primary, 4);
    await git(primary, "worktree", "add", "--quiet", "-b", "feature/task", join(primary, ".worktrees", "task"));
    const report = await clean({ cwd: primary, apply: true, only: join(primary, ".worktrees", "task"), findPulls: none, pool,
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
    const preview = await clean({ cwd: primary, findPulls: none, pool: noPool, settingsFile });
    expect(registrations(preview)).toMatchObject([{ path: gone.replaceAll("\\", "/"), action: "prune", result: "planned" }]);
    expect(preview.items.find((item: any) => item.reasonCode === "locked")).toMatchObject({ action: "keep", path: held.replaceAll("\\", "/") });

    let report = await clean({ cwd: primary, apply: true, findPulls: none, pool: noPool, settingsFile });
    expect(registrations(report)).toMatchObject([{ result: "applied", reasonCode: "registration-stale" }]);
    const listed = await git(primary, "worktree", "list");
    expect(listed).not.toContain("gone");
    expect(listed).toContain("held");
    expect(existsSync(join(primary, ".worktrees"))).toBe(true);

    await git(primary, "worktree", "unlock", held);
    report = await clean({ cwd: primary, apply: true, findPulls: none, pool: noPool, settingsFile });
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
    const report = await clean({ cwd: primary, apply: true, findPulls: none, pool: noPool, settingsFile: join(root, "settings.json") });
    expect(report.items.filter((item: any) => item.kind === "registration").map((item: any) => item.reasonCode).sort()).toEqual(["pool-unverified", "prune-blocked"]);
    expect(await git(primary, "worktree", "list")).toContain("gone");
  });

  it("keeps an unregistered .worktrees folder and the parent that holds it", async () => {
    const { root, primary } = await repository();
    await mkdir(join(primary, ".worktrees", "by-hand"), { recursive: true });
    await writeFile(join(primary, ".worktrees", "by-hand", "notes.txt"), "work");
    const report = await clean({ cwd: primary, apply: true, findPulls: none, pool: noPool, settingsFile: join(root, "settings.json") });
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
    const before = await clean({ cwd: primary, findPulls: none, pool, settingsFile, findMergedPull: async () => ({ number: 1, head }) });
    expect(before.worktreeSolution).toMatchObject({ mode: "pooled", legacyCount: 1, outsideCount: 0, exclusive: false });
    const after = await clean({ cwd: primary, apply: true, findPulls: none, pool, settingsFile, findMergedPull: async () => ({ number: 1, head }) });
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
    const report = await clean({ cwd: primary, apply: true, only: join(primary, ".worktrees", "task"), findPulls: none, pool: noPool,
      settingsFile: join(root, "settings.json"), findMergedPull: async () => null });
    expect(report.phases.registrations).toBe("out-of-scope");
    expect(await git(primary, "worktree", "list")).toContain("gone");
  });

  it("path scope removes the merged task's registration and leaves an unrelated prunable one", async () => {
    const { root, primary } = await repository();
    const task = join(primary, ".worktrees", "task"), unrelated = join(primary, ".worktrees", "unrelated");
    await git(primary, "worktree", "add", "--quiet", "-b", "feature/task", task);
    await git(primary, "worktree", "add", "--quiet", "-b", "feature/unrelated", unrelated);
    await rm(unrelated, { recursive: true, force: true });
    const head = await git(task, "rev-parse", "HEAD");
    const report = await clean({ cwd: primary, apply: true, only: task, findPulls: none, pool: noPool,
      settingsFile: join(root, "settings.json"), findMergedPull: async () => ({ number: 7, head }) });
    expect(item(report, "feature/task")).toMatchObject({ kind: "worktree", action: "remove", result: "applied" });
    const listed = await git(primary, "worktree", "list");
    expect(listed).not.toContain("task");
    expect(listed).toContain("unrelated");
  });

  it("an apply that removes a merged worktree never prunes an unverified registration beside it", async () => {
    const { root, primary } = await repository();
    const legacy = join(primary, ".worktrees", "old"), outside = join(root, "elsewhere");
    await git(primary, "worktree", "add", "--quiet", "-b", "feature/old", legacy);
    await git(primary, "worktree", "add", "--quiet", "--detach", outside);
    // Its .git link is gone, so Git calls it prunable, but the folder and its files are still there.
    await rm(join(outside, ".git"), { force: true });
    await writeFile(join(outside, "work.txt"), "work");
    const head = await git(legacy, "rev-parse", "HEAD");
    const failing = { slots: async () => [], inspect: async () => { throw new Error("pool unreadable"); } };
    const options = { cwd: primary, findPulls: none, pool: failing, settingsFile: join(root, "settings.json"), findMergedPull: async () => ({ number: 1, head }) };
    const preview = await clean(options);
    expect(preview.items.find((entry: any) => entry.kind === "registration")).toMatchObject({ action: "keep", reasonCode: "path-unverified" });
    const applied = await clean({ ...options, apply: true });
    expect(item(applied, "feature/old")).toMatchObject({ kind: "worktree", action: "remove", result: "applied" });
    expect(applied.items.find((entry: any) => entry.kind === "registration")).toMatchObject({ action: "keep", reasonCode: "path-unverified" });
    expect(await git(primary, "worktree", "list")).toContain("elsewhere");
    expect(existsSync(join(outside, "work.txt"))).toBe(true);
  });
});

describe("repository cleanup: report, JSON and journal", { timeout: 60_000 }, () => {
  const none = async () => [];
  it("prints one summary line first and emits the version 1 envelope with every key", async () => {
    const { primary } = await repository();
    await git(primary, "branch", "feature/private");
    const report = await clean({ cwd: primary, findPulls: none, pool: noPool });
    expect(Object.keys(report)).toEqual(["version", "repository", "mode", "scope", "status", "worktreeSolution", "pool", "summary", "pending", "phases", "items", "errors"]);
    expect(Object.keys(report.worktreeSolution)).toEqual(["mode", "source", "available", "reason", "legacyCount", "outsideCount", "exclusive"]);
    expect(Object.keys(report.pending)).toEqual(["available", "total", "needsPerson", "oldestAgeSeconds", "warning", "deferred", "items"]);
    expect(report.summary).toMatchObject({ branchesDeleted: 0, kept: 1, failed: 0, errors: 0, planned: { branchesDeleted: 0 } });
    for (const entry of report.items) {
      for (const key of ["kind", "name", "path", "head", "upstream", "lastCommitAt", "pull", "extraCommits", "action", "result", "reasonCode", "reason", "ahead", "behind", "bytes"]) expect(entry).toHaveProperty(key);
    }
    const text = formatCleanup(report).split("\n");
    expect(text[0]).toBe(summaryLine(report));
    expect(text[0]).toMatch(/^cleanup preview: ok; .*would be deleted 0 branches.*1 kept, 0 errors; 0 pending$/);
    expect(text).toContain("Left alone:");
    expect(text.find(line => line.includes("branch feature/private"))).toContain("never published");
    expect(JSON.parse(JSON.stringify(report))).toEqual(report);
  });

  it("records what was left alone and reports a journal it cannot read as an error without overwriting it", async () => {
    const { primary } = await repository();
    const head = await publishedThenDeleted(primary, "feature/ahead", 6);
    await git(primary, "checkout", "--quiet", "feature/ahead");
    await writeFile(join(primary, "later.txt"), "later");
    await git(primary, "add", "-A");
    await git(primary, "commit", "--quiet", "-m", "later");
    await git(primary, "checkout", "--quiet", "main");
    const findPulls = async () => [{ number: 6, state: "MERGED", head, base: "main" }];
    const first = await clean({ cwd: primary, findPulls, pool: noPool, now: Date.parse("2026-12-01T00:00:00Z") });
    const second = await clean({ cwd: primary, findPulls, pool: noPool, now: Date.parse("2026-12-05T00:00:00Z") });
    expect(first.pending).toMatchObject({ total: 1 });
    expect(second.pending).toMatchObject({ total: 1, oldestAgeSeconds: 4 * 86400, warning: true });
    expect(second.pending.items[0]).toMatchObject({ name: "feature/ahead", reasonCode: "unpublished-commits", observations: 2 });
    expect(formatCleanup(second)).toContain("Warning: an item has been left alone for 4d");

    await writeFile(join(primary, "..", "pending.json"), "not json");
    const broken = await clean({ cwd: primary, findPulls, pool: noPool });
    expect(broken.status).toBe("error");
    expect(broken.pending.available).toBe(false);
    expect(broken.errors).toEqual(expect.arrayContaining([{ phase: "pending", message: expect.stringContaining("not valid JSON") }]));
    expect(await readFile(join(primary, "..", "pending.json"), "utf8")).toBe("not json");
  });

  it("keeps the records of a phase that was skipped or failed instead of resolving them", async () => {
    const { primary, origin } = await repository();
    const head = await publishedThenDeleted(primary, "feature/ahead", 9);
    await git(primary, "checkout", "--quiet", "feature/ahead");
    await writeFile(join(primary, "later.txt"), "later");
    await git(primary, "add", "-A");
    await git(primary, "commit", "--quiet", "-m", "later");
    await git(primary, "checkout", "--quiet", "main");
    const findPulls = async () => [{ number: 9, state: "MERGED", head, base: "main" }];
    await clean({ cwd: primary, findPulls, pool: noPool, now: Date.parse("2026-12-01T00:00:00Z") });
    await clean({ cwd: primary, findPulls, pool: noPool, now: Date.parse("2026-12-02T00:00:00Z") });

    await git(primary, "remote", "set-url", "origin", join(origin, "..", "missing.git"));
    const offline = await clean({ cwd: primary, findPulls, pool: noPool, now: Date.parse("2026-12-03T00:00:00Z") });
    expect(offline.phases).toMatchObject({ fetch: "error", branches: "skipped" });
    expect(offline.pending).toMatchObject({ total: 1, deferred: 1 });
    expect(offline.pending.items[0]).toMatchObject({ name: "feature/ahead", observations: 2, firstSeenAt: "2026-12-01T00:00:00.000Z" });

    await git(primary, "remote", "set-url", "origin", origin);
    const online = await clean({ cwd: primary, findPulls, pool: noPool, now: Date.parse("2026-12-05T00:00:00Z") });
    expect(online.pending).toMatchObject({ total: 1, deferred: 0, warning: true });
    expect(online.pending.items[0]).toMatchObject({ name: "feature/ahead", observations: 3, firstSeenAt: "2026-12-01T00:00:00.000Z" });
  });

  it("path scope leaves unrelated maintenance unchanged", async () => {
    const { root, origin, primary } = await repository();
    const head = await publishedThenDeleted(primary, "feature/unrelated", 8);
    await advanceOrigin(root, origin);
    const before = await git(primary, "rev-parse", "HEAD");
    const { pool } = await fakePool(root, primary, 4);
    const task = join(primary, ".worktrees", "task");
    await git(primary, "worktree", "add", "--quiet", "-b", "feature/task", task);
    await git(task, "commit", "--quiet", "--allow-empty", "-m", "task");
    const taskHead = await git(task, "rev-parse", "HEAD");
    // An earlier full run left the unrelated branch pending; the scoped run must not touch that record.
    await clean({ cwd: primary, findPulls: async () => [], pool, findMergedPull: async () => null });
    const calls: string[][] = [];
    const recording = async (cwd: string, args: string[]) => { calls.push(args); return defaultGit(cwd, args); };
    const report = await clean({ cwd: primary, apply: true, only: task, git: recording, pool,
      findPulls: async () => [{ number: 8, state: "MERGED", head, base: "main" }],
      findMergedPull: async (_cwd: string, branch: string) => (branch === "feature/task" ? { number: 9, head: taskHead } : null) });
    expect(report.items.map((entry: any) => [entry.kind, entry.name, entry.result])).toEqual([["worktree", "feature/task", "applied"]]);
    expect(report.phases).toMatchObject({ branches: "out-of-scope", default: "out-of-scope", pool: "out-of-scope", registrations: "out-of-scope" });
    expect(report.pending.deferred).toBeGreaterThan(0);
    expect(calls.some(args => ["update-ref", "merge", "fetch"].includes(args[0]) || (args[0] === "worktree" && args[1] === "prune" && args.includes("now")))).toBe(false);
    expect(pool.calls).toEqual([]);
    expect(await exists(primary, "feature/unrelated")).toBe(true);
    expect(await git(primary, "rev-parse", "HEAD")).toBe(before);
    expect(existsSync(task)).toBe(false);
    expect(existsSync(join(primary, ".worktrees"))).toBe(true);
  });
});
