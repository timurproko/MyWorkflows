import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanupWorktrees } from "../scripts/worktree-cleanup.mjs";
import { cleanupRepository, exitCode, formatCleanup } from "../scripts/repository-cleanup.mjs";
import { formatPending, listPending, recordPending } from "../scripts/cleanup-pending.mjs";
import { slash } from "../scripts/cleanup-items.mjs";
import { defaultPool } from "../scripts/worktree-pool.mjs";

const head = "a".repeat(40);
const branch = "fix/completed";
const idle = { status: "leased", lease_id: "old-lease", branch, processes: [] };
const busy = { ...idle, processes: [{ pid: 1729, name: "Runner.exe", argv: ["private"] }] };
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

async function fixture({ inPlainDir = false } = {}) {
  const artifacts = join(process.cwd(), ".artifacts");
  await mkdir(artifacts, { recursive: true });
  const root = realpathSync.native(await mkdtemp(join(artifacts, "scoped-cleanup-")));
  roots.push(root);
  const primary = join(root, "primary"), path = inPlainDir ? join(primary, ".worktrees", "slot") : join(root, "slot");
  await mkdir(primary);
  await mkdir(join(path, ".artifacts"), { recursive: true });
  const common = join(primary, ".git"), gitDir = join(common, "worktrees", "slot");
  let time = 0;
  const state = { head, stale: false, locked: false, dirty: false, returned: false, detached: false };
  const clock = { now: () => time, sleep: vi.fn(async ms => { time += ms; }) };
  const status = vi.fn(async (_path, _timeout) => idle);
  const giveBack = vi.fn(async (_path, _expectedCheckout) => { state.returned = true; });
  const remove = vi.fn();
  const pool = { scopedReturn: vi.fn(async () => ({ status, giveBack })), slots: vi.fn(async () => []) };
  const git = vi.fn(async (cwd, args) => {
    if (args[0] === "worktree") return `worktree ${primary}\nbranch refs/heads/main\n\nworktree ${path}\n${state.detached || state.returned ? "detached" : `branch refs/heads/${branch}`}\n${state.stale ? "prunable folder missing\n" : ""}${state.locked ? "locked in use\n" : ""}\n`;
    if (args[0] === "status") return state.dirty ? "?? new-file\n" : "";
    if (args[0] === "symbolic-ref") return `refs/heads/${branch}\n`;
    if (args[0] === "update-ref") return "";
    if (args.join(" ") === "rev-parse HEAD") return `${state.head}\n`;
    if (args[0] === "rev-parse" && cwd === primary) return `${common}\n`;
    if (args[0] === "rev-parse") return `${path}\n${gitDir}\n${common}\n${state.head}\n`;
    if (args[0] === "fetch" || args[0] === "merge-base") return "";
    throw new Error(`unexpected Git args: ${args}`);
  });
  const findMergedPull = vi.fn(async () => ({ number: 7, head }));
  const options = { cwd: primary, only: path, apply: true, waitForIdle: true, pool, git, findMergedPull, clock, remove };
  const cleanup = async () => (await cleanupWorktrees(options)).results[0];
  return { root, primary, path, state, status, giveBack, remove, clock, git, findMergedPull, pool, options, cleanup };
}

describe("scoped slot retry", () => {
  it("passes the pinned lease and checkout to a supported backend and leaves the branch alone", async () => {
    const f = await fixture();
    f.status.mockResolvedValueOnce(busy).mockResolvedValueOnce(busy);
    expect(await f.cleanup()).toMatchObject({ removed: true, reasonCode: "pull-merged" });
    expect(f.clock.sleep).toHaveBeenCalledExactlyOnceWith(250);
    expect(f.status.mock.calls.map(([path]) => path)).toEqual(Array(4).fill(f.path));
    expect(f.giveBack).toHaveBeenCalledExactlyOnceWith(f.path, expect.objectContaining({ leaseId: "old-lease", branch: `refs/heads/${branch}`, head }));
    expect(f.git.mock.calls.some(([, args]) => args[0] === "update-ref" || args[0] === "branch")).toBe(false);
    expect(f.findMergedPull).toHaveBeenCalledTimes(1);
    expect(f.pool.slots).not.toHaveBeenCalled();
    expect(f.remove).not.toHaveBeenCalled();
  });

  it("defers a permanent holder after one bounded window without reporting argv", async () => {
    const f = await fixture();
    f.status.mockResolvedValue(busy);
    const result = await f.cleanup();
    expect(result).toMatchObject({ deferred: true, reasonCode: "slot-in-use", policy: false, processes: [{ pid: 1729, name: "Runner.exe" }] });
    expect(result.reason).toContain("Runner.exe (PID 1729)");
    expect(JSON.stringify(result)).not.toContain("private");
    expect(f.clock.now()).toBe(10_000);
    expect(f.giveBack).not.toHaveBeenCalled();
    expect(f.remove).not.toHaveBeenCalled();
  });

  it("defers a newcomer observed in the final check rather than invoking return", async () => {
    const f = await fixture();
    f.status.mockResolvedValueOnce(busy).mockResolvedValueOnce(idle)
      .mockResolvedValueOnce({ ...busy, processes: [{ pid: 5, name: "C:/somewhere/new.exe\n", argv: [] }] });
    expect(await f.cleanup()).toMatchObject({ deferred: true, reasonCode: "slot-in-use", processes: [{ pid: 5, name: "new.exe" }] });
    expect(f.giveBack).not.toHaveBeenCalled();
  });

  it("leaves a replacement lease alone even when it uses the same branch and HEAD", async () => {
    const f = await fixture();
    f.status.mockResolvedValueOnce(busy).mockResolvedValueOnce(busy).mockResolvedValueOnce({ ...idle, lease_id: "new-lease" });
    expect(await f.cleanup()).toMatchObject({ deferred: true, reasonCode: "changed-during-cleanup" });
    expect(f.giveBack).not.toHaveBeenCalled();
    expect(f.remove).not.toHaveBeenCalled();
    expect(f.git.mock.calls.some(([, args]) => args.includes("-d"))).toBe(false);
  });

  it.each(["stale", "locked", "dirty", "head", "keep", "nested", "unreadable"])("revalidates %s before return", async change => {
    const f = await fixture();
    f.status.mockResolvedValueOnce(busy).mockImplementationOnce(async () => {
      if (change === "head") f.state.head = "b".repeat(40);
      else if (change === "keep") await writeFile(join(f.path, ".artifacts", "KEEP"), "keep");
      else if (change === "nested") await mkdir(join(f.path, "nested", ".git"), { recursive: true });
      else if (change === "unreadable") throw new Error("scan unavailable");
      else f.state[change] = true;
      return idle;
    });
    expect(await f.cleanup()).toMatchObject({ action: "keep" });
    expect(f.giveBack).not.toHaveBeenCalled();
    expect(f.remove).not.toHaveBeenCalled();
  });

  it("does not even probe Treehouse for a stale registration", async () => {
    const f = await fixture();
    f.state.stale = true;
    expect(await f.cleanup()).toMatchObject({ deferred: true, reasonCode: "folder-missing" });
    expect(f.pool.scopedReturn).not.toHaveBeenCalled();
  });

  it("defers a detached registration rather than reporting completion or attempting recovery", async () => {
    const f = await fixture();
    f.state.detached = true;
    expect(await f.cleanup()).toMatchObject({ deferred: true, reasonCode: "slot-unverified" });
    expect(f.giveBack).not.toHaveBeenCalled();
    expect(f.pool.scopedReturn).not.toHaveBeenCalled();
  });

  it.each([false, true])("defers without a supported backend, including .worktrees/ paths (%s)", async inPlainDir => {
    const f = await fixture({ inPlainDir });
    const forbidden = vi.fn(() => { throw new Error("must not invoke legacy Treehouse"); });
    const report = await cleanupRepository({ ...f.options,
      pool: { ...defaultPool, version: forbidden, probe: forbidden, slots: forbidden, inspect: forbidden, giveBack: forbidden },
      pendingFile: join(f.root, "pending.json"), settingsFile: join(f.root, "settings.json") });
    expect(report).toMatchObject({ status: "deferred", summary: { worktreesRemoved: 0, slotsReturned: 0, branchesDeleted: 0 },
      pending: { total: 1 }, items: [{ result: "deferred", reasonCode: "scoped-return-unavailable" }] });
    expect(exitCode(report)).toBe(1);
    expect(forbidden).not.toHaveBeenCalled();
    expect(f.remove).not.toHaveBeenCalled();
    expect(f.findMergedPull).not.toHaveBeenCalled();
    expect(f.git.mock.calls.map(([, args]) => args)).toEqual([["worktree", "list", "--porcelain"], ["worktree", "list", "--porcelain"]]);
  });
});

describe("scoped deferral reporting", () => {
  it("reports deferred/exit 1, keeps safe holder details pending, and settles the record on successful retry", async () => {
    const f = await fixture();
    const pendingFile = join(f.root, "pending.json"), settingsFile = join(f.root, "settings.json");
    const root = slash(f.primary);
    const other = { kind: "slot", action: "keep", name: "other", path: `${root}/other`, result: "kept", reasonCode: "uncommitted" };
    await recordPending({ file: pendingFile, root, items: [other] });
    await writeFile(settingsFile, "{}\n");
    f.status.mockResolvedValue(busy);
    const report = await cleanupRepository({ ...f.options, pendingFile, settingsFile });
    expect(report).toMatchObject({ status: "deferred", summary: { slotsReturned: 0 }, pending: { total: 2, deferred: 1 },
      phases: { branches: "out-of-scope", pool: "out-of-scope", registrations: "out-of-scope", default: "out-of-scope" },
      items: [{ kind: "slot", result: "deferred", reasonCode: "slot-in-use", processes: [{ pid: 1729, name: "Runner.exe" }] }] });
    expect(exitCode(report)).toBe(1);
    expect(formatCleanup(report)).toMatch(/deferred;[\s\S]*Runner\.exe \(PID 1729\)/);
    const pending = await listPending({ file: pendingFile });
    expect(formatPending(pending, String)).toContain("Runner.exe (PID 1729)");
    expect(JSON.stringify(pending)).not.toContain("private");
    expect(f.pool.slots).not.toHaveBeenCalled();
    const deferral = report.items[0];
    await recordPending({ file: pendingFile, root, preview: true, items: [{ ...deferral, action: "return", result: "planned" }] });
    await recordPending({ file: pendingFile, root, items: [other, { ...deferral, result: "kept", policy: true }] });
    expect((await listPending({ file: pendingFile })).repositories[0]).toMatchObject({ total: 2,
      items: expect.arrayContaining([expect.objectContaining({ result: "deferred", reasonCode: "slot-in-use" })]) });

    f.status.mockResolvedValue(idle);
    const again = await cleanupRepository({ ...f.options, pendingFile, settingsFile });
    expect(again).toMatchObject({ status: "ok", summary: { slotsReturned: 1, branchesDeleted: 0 }, pending: { total: 1, deferred: 1 },
      items: [{ kind: "slot", result: "applied" }, { kind: "branch", result: "kept", reasonCode: "branch-retained-after-return" }] });
    expect(again.pending.items.filter(item => !item.policy).map(item => item.name)).toEqual(["other"]);
  });

  it("rejects retry without both apply and a nonempty path before running Git", async () => {
    const git = vi.fn();
    for (const options of [{ apply: true }, { only: "somewhere" }, { apply: true, only: "" }]) {
      await expect(cleanupRepository({ ...options, waitForIdle: true, git })).rejects.toThrow("--wait-for-idle requires --apply and --path");
    }
    expect(git).not.toHaveBeenCalled();
  });
});
