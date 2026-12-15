import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanupWorktrees } from "../scripts/worktree-cleanup.mjs";

const head = "a".repeat(40);
const branch = "fix/completed";
const idle = { status: "leased", lease_id: "old-lease", branch, processes: [] };
const busy = { ...idle, processes: [{ pid: 1729, name: "Runner.exe", argv: ["private"] }] };
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

async function fixture() {
  const artifacts = join(process.cwd(), ".artifacts");
  await mkdir(artifacts, { recursive: true });
  const root = realpathSync.native(await mkdtemp(join(artifacts, "scoped-cleanup-")));
  roots.push(root);
  const primary = join(root, "primary"), path = join(root, "slot");
  await mkdir(primary);
  await mkdir(join(path, ".artifacts"), { recursive: true });
  const common = join(primary, ".git"), gitDir = join(common, "worktrees", "slot");
  let time = 0;
  const state = { head, stale: false, locked: false, dirty: false, returned: false, retainBranch: false };
  const clock = { now: () => time, sleep: vi.fn(async ms => { time += ms; }) };
  const status = vi.fn(async (_path, _timeout) => idle);
  const giveBack = vi.fn(async (_path, _lease) => { state.returned = true; });
  const remove = vi.fn();
  const pool = { scopedReturn: vi.fn(async () => ({ status, giveBack })), slots: vi.fn(async () => []) };
  const git = vi.fn(async (cwd, args) => {
    if (args[0] === "worktree") return `worktree ${primary}\nbranch refs/heads/main\n\nworktree ${path}\n${state.returned && !state.retainBranch ? "detached" : `branch refs/heads/${branch}`}\n${state.stale ? "prunable folder missing\n" : ""}${state.locked ? "locked in use\n" : ""}\n`;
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
  it("returns the original lease once its holder exits, then deletes only the verified branch tip", async () => {
    const f = await fixture();
    f.status.mockResolvedValueOnce(busy).mockResolvedValueOnce(busy);
    expect(await f.cleanup()).toMatchObject({ removed: true, reasonCode: "pull-merged" });
    expect(f.clock.sleep).toHaveBeenCalledExactlyOnceWith(250);
    expect(f.status.mock.calls.map(([path]) => path)).toEqual(Array(4).fill(f.path));
    expect(f.giveBack).toHaveBeenCalledExactlyOnceWith(f.path, "old-lease");
    expect(f.git).toHaveBeenCalledWith(f.primary, ["update-ref", "-d", `refs/heads/${branch}`, head]);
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

  it("keeps the branch when it is already checked out again after return", async () => {
    const f = await fixture();
    f.state.retainBranch = true;
    expect(await f.cleanup()).toMatchObject({ removed: true, branchRetained: true });
    expect(f.git.mock.calls.some(([, args]) => args.includes("-d"))).toBe(false);
  });
});
