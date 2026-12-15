import { realpathSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { formatPending, listPending, readPending, recordPending } from "../scripts/cleanup-pending.mjs";
import { cleanupItem } from "../scripts/cleanup-items.mjs";
import { duration } from "../scripts/repository-cleanup.mjs";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function journal() {
  const root = realpathSync.native(await mkdtemp(join(tmpdir(), "delivery-pending-")));
  roots.push(root);
  return join(root, "state", "cleanup-pending.v1.json");
}
const DAY = 86400_000;
const start = Date.parse("2026-12-01T00:00:00Z");
const kept = (fields: object) => cleanupItem({ action: "keep", result: "kept", reason: "kept", ...fields });

describe("cleanup pending journal", () => {
  it("keeps the first-seen time across runs and resolves items that are gone", async () => {
    const file = await journal();
    const branch = kept({ kind: "branch", name: "feature/a", reasonCode: "unpublished-commits" });
    const folder = kept({ kind: "folder", name: "x", path: "/r/.worktrees/x", reasonCode: "unregistered-folder" });
    await recordPending({ file, root: "/r", items: [branch, folder, cleanupItem({ kind: "branch", name: "gone", action: "delete", result: "applied" })], now: start });
    let summary = await recordPending({ file, root: "/r", items: [branch], now: start + 2 * DAY });
    expect(summary).toMatchObject({ available: true, total: 1, oldestAgeSeconds: 2 * 86400, warning: false, deferred: 0 });
    expect(summary.items[0]).toMatchObject({ firstSeenAt: "2026-12-01T00:00:00.000Z", observations: 2 });
    summary = await recordPending({ file, root: "/r", items: [branch], now: start + 3 * DAY });
    expect(summary.warning).toBe(true);
    expect(formatPending(await listPending({ file, now: start + 3 * DAY }), duration)).toContain("branch feature/a: kept (seen 3x since 2026-12-01");
  });

  it("marks an item as needing a person after five observations or seven days, never a policy-retained one", async () => {
    const file = await journal();
    const stuck = kept({ kind: "slot", name: "3", path: "/r/pool/3", reasonCode: "treehouse-refused" });
    const reserve = kept({ kind: "slot", name: "1", path: "/r/pool/1", reasonCode: "warm-reserve", policy: true });
    let summary;
    for (let run = 0; run < 5; run++) summary = await recordPending({ file, root: "/r", items: [stuck, reserve], now: start + run * 1000 });
    expect(summary).toMatchObject({ total: 1, needsPerson: 1 });
    expect(summary.items.find((item: any) => item.reasonCode === "treehouse-refused").nextStep).toContain("treehouse status");
    expect(summary.items.find((item: any) => item.policy)).toMatchObject({ needsPerson: false, observations: 5 });

    const other = await journal();
    await recordPending({ file: other, root: "/r", items: [stuck], now: start });
    expect((await recordPending({ file: other, root: "/r", items: [stuck], now: start + 7 * DAY })).needsPerson).toBe(1);
  });

  it("updates only the named task's records in a scoped run and counts the rest as deferred", async () => {
    const file = await journal();
    const task = kept({ kind: "worktree", name: "feature/task", path: "/r/.worktrees/task", reasonCode: "uncommitted" });
    const other = kept({ kind: "branch", name: "feature/other", reasonCode: "unpublished-commits" });
    await recordPending({ file, root: "/r", items: [task, other], now: start });
    await recordPending({ file, root: "/elsewhere", items: [other], now: start });
    const summary = await recordPending({ file, root: "/r", items: [], scope: { paths: ["/r/.worktrees/task"], branches: ["feature/task"] }, now: start + DAY });
    expect(summary).toMatchObject({ total: 1, deferred: 1 });
    expect(summary.items[0]).toMatchObject({ name: "feature/other", observations: 1 });
    expect(Object.keys((await readPending(file)).repositories).sort()).toEqual(["/elsewhere", "/r"]);
  });

  it("does not preserve a deferred task or its holder when the same slot is observed for another branch", async () => {
    const file = await journal();
    const base = { kind: "slot", path: "/r/pool/1", result: "deferred", reasonCode: "slot-in-use" };
    await recordPending({ file, root: "/r", items: [kept({ ...base, name: "fix/old", processes: [{ pid: 7, name: "old" }] })], now: start });
    const summary = await recordPending({ file, root: "/r", preview: true,
      items: [kept({ ...base, name: "fix/new", processes: [{ pid: 24, name: "new" }] })], now: start + DAY });
    expect(summary.items).toMatchObject([{ name: "fix/new", observations: 1, ageSeconds: 0, processes: [{ pid: 24, name: "new" }] }]);
    expect(summary.total).toBe(1);
    expect((await recordPending({ file, root: "/r", preview: true, now: start + 2 * DAY,
      items: [cleanupItem({ ...base, name: "fix/another", action: "return", result: "planned" })] })).items).toEqual([]);
  });

  it("never overwrites a journal it cannot read", async () => {
    const file = await journal();
    await recordPending({ file, root: "/r", items: [], now: start });
    await writeFile(file, "{ broken");
    await expect(recordPending({ file, root: "/r", items: [kept({ kind: "branch", name: "b" })], now: start })).rejects.toThrow("not valid JSON");
    expect(await readFile(file, "utf8")).toBe("{ broken");
    await writeFile(file, JSON.stringify({ version: 2, repositories: {} }));
    await expect(listPending({ file })).rejects.toThrow("not a version 1 cleanup journal");
  });
});
