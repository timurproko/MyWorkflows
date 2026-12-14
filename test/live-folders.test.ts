import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { liveContext, liveDuration, liveEligibility, liveGit, liveOff, liveOn, liveStatus, LIVE_MARKER } from "../scripts/live-folders.mjs";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 3 }); });
export async function fixture() {
  const base = resolve(".artifacts/live-tests");
  await mkdir(base, { recursive: true });
  const root = await realpath(await mkdtemp(join(base, "repo-")));
  roots.push(root);
  await liveGit(root, ["init", "--quiet", "--initial-branch=main"]);
  await liveGit(root, ["config", "user.name", "Fixture Person"]);
  await liveGit(root, ["config", "user.email", "person@example.test"]);
  await liveGit(root, ["config", "commit.gpgsign", "false"]);
  await mkdir(join(root, "apps", "demo"), { recursive: true });
  await writeFile(join(root, "apps", "demo", "source.txt"), "owner work\n");
  await liveGit(root, ["add", "."]);
  await liveGit(root, ["commit", "--quiet", "-m", "initial"]);
  return { root, folder: join(root, "apps", "demo"), now: Date.parse("2026-01-01T10:00:00Z") };
}
const state = (result: any) => result.folders[0].state;

describe("request-owned live folders", () => {
  it("uses an eight-hour default with a finite twenty-four-hour maximum", () => {
    expect(liveDuration()).toBe(8 * 3600000);
    expect(liveDuration("24h")).toBe(24 * 3600000);
    expect(liveDuration("1m")).toBe(60000);
    for (const value of ["0h", "-1h", "25h", "1441m", "1d", "1.5h", "Infinity", "99999999999999999999h"]) expect(() => liveDuration(value)).toThrow();
  });

  it("records the person request once for fresh and parallel workers, without renewing", async () => {
    const f = await fixture();
    const activated = await liveOn({ cwd: f.root, folder: f.folder, now: f.now });
    expect(activated.folders[0]).toMatchObject({ state: "active", owner: { name: "Fixture Person" }, expiresAt: "2026-01-01T18:00:00.000Z" });
    const before = await readFile(join(f.folder, LIVE_MARKER), "utf8");
    expect(await Promise.all([1, 2, 3].map(() => liveEligibility({ cwd: f.root, folder: f.folder, now: f.now + 1, briefLive: true })))).toEqual([true, true, true]);
    expect(await liveEligibility({ cwd: f.root, folder: f.folder, now: f.now, briefLive: false })).toBe(false);
    expect(await readFile(join(f.folder, LIVE_MARKER), "utf8")).toBe(before);
    expect(before).not.toMatch(/session|pid|capability/i);
    await expect(liveOn({ cwd: f.root, folder: f.folder, now: f.now + 1 })).rejects.toThrow(/overlapping/);
  });

  it("ignores only the marker while preserving source, exclude bytes, index and refs", async () => {
    const f = await fixture();
    const exclude = join(f.root, ".git", "info", "exclude");
    await writeFile(exclude, "# existing\r\nprivate-cache\r\n");
    const index = await readFile(join(f.root, ".git", "index"));
    const head = await liveGit(f.root, ["rev-parse", "HEAD"]);
    await writeFile(join(f.folder, "source.txt"), "uncommitted source\n");
    const status = await liveGit(f.root, ["status", "--porcelain"]);
    await liveOn({ cwd: f.root, folder: f.folder, now: f.now });
    expect((await readFile(exclude, "utf8")).startsWith("# existing\r\nprivate-cache\r\n")).toBe(true);
    expect(await liveGit(f.root, ["status", "--porcelain"])).toBe(status);
    expect(await readFile(join(f.root, ".git", "index"))).toEqual(index);
    expect(await liveGit(f.root, ["rev-parse", "HEAD"])).toBe(head);
    await liveOff({ cwd: f.root, folder: f.folder });
    expect(await readFile(join(f.folder, "source.txt"), "utf8")).toBe("uncommitted source\n");
    expect(state(await liveOff({ cwd: f.root, folder: f.folder }))).toBe("off");
    expect(await readFile(exclude, "utf8")).toContain(".delivery-live");
  });

  it("expires without a read renewing or deleting, then removes expired markers on the next mutation", async () => {
    const f = await fixture();
    await liveOn({ cwd: f.root, folder: f.folder, now: f.now, duration: "1m" });
    expect(state(await liveStatus({ cwd: f.root, folder: f.folder, now: f.now + 60000 }))).toBe("expired");
    expect(await liveEligibility({ cwd: f.root, folder: f.folder, now: f.now + 60000, briefLive: true })).toBe(false);
    expect(await readFile(join(f.folder, LIVE_MARKER), "utf8")).toContain("Fixture Person");
    await liveOn({ cwd: f.root, folder: f.folder, now: f.now + 60001 });
    expect(state(await liveStatus({ cwd: f.root, folder: f.folder, now: f.now + 60001 }))).toBe("active");
    expect(state(await liveStatus({ cwd: f.root, folder: f.folder, now: f.now }))).toBe("unexplained");
  });

  it("refuses unexplained, replaced and copied markers without deleting them", async () => {
    const f = await fixture();
    const marker = join(f.folder, LIVE_MARKER);
    await writeFile(marker, "not trusted");
    expect(state(await liveStatus({ cwd: f.root, folder: f.folder }))).toBe("unexplained");
    await expect(liveOn({ cwd: f.root, folder: f.folder })).rejects.toThrow(/unexplained/);
    await expect(liveOff({ cwd: f.root, folder: f.folder })).rejects.toThrow(/unexplained/);
    await rm(marker);
    await liveOn({ cwd: f.root, folder: f.folder, now: f.now });
    const other = join(f.root, "apps", "other");
    await mkdir(other);
    await writeFile(join(other, LIVE_MARKER), await readFile(marker));
    expect(state(await liveStatus({ cwd: f.root, folder: other, now: f.now }))).toBe("unexplained");
    await writeFile(marker, "replacement");
    await expect(liveOff({ cwd: f.root, folder: f.folder })).rejects.toThrow(/replaced/);
    expect(await readFile(marker, "utf8")).toBe("replacement");
  });

  it("does not override a higher-precedence ignore negation or enable a tracked marker", async () => {
    const f = await fixture();
    await writeFile(join(f.root, ".gitignore"), "!.delivery-live\n");
    await expect(liveOn({ cwd: f.root, folder: f.folder })).rejects.toThrow(/effectively ignored/);
    await rm(join(f.root, ".gitignore"));
    await writeFile(join(f.folder, LIVE_MARKER), "tracked");
    await liveGit(f.root, ["add", "--force", "apps/demo/.delivery-live"]);
    await rm(join(f.folder, LIVE_MARKER));
    await expect(liveOn({ cwd: f.root, folder: f.folder })).rejects.toThrow(/tracked/);
  });

  it("refuses root, traversal, siblings, nested repositories and overlapping roots", async () => {
    const f = await fixture();
    for (const folder of [f.root, join(f.root, ".git"), "apps/../apps/demo", `${f.root}-other`]) await expect(liveOn({ cwd: f.root, folder })).rejects.toThrow();
    await liveOn({ cwd: f.root, folder: f.folder });
    await expect(liveOn({ cwd: f.root, folder: join(f.root, "apps") })).rejects.toThrow(/overlapping/);
    await liveOff({ cwd: f.root, folder: f.folder });
    await liveGit(f.folder, ["init", "--quiet"]);
    await expect(liveOn({ cwd: f.root, folder: f.folder })).rejects.toThrow(/nested/);
  });

  it("refuses linked worktrees and directory junction redirects", async () => {
    const f = await fixture();
    const task = join(f.root, "task");
    await liveGit(f.root, ["worktree", "add", "--quiet", "-b", "feature/task", task]);
    await expect(liveContext({ cwd: task })).rejects.toThrow();
    const alias = join(f.root, "alias");
    await symlink(f.folder, alias, process.platform === "win32" ? "junction" : "dir");
    await expect(liveOn({ cwd: f.root, folder: alias })).rejects.toThrow(/redirected/);
  });

  it("serializes concurrent activation and refuses a redirected exclude", async () => {
    const f = await fixture();
    const results = await Promise.allSettled([1, 2].map(() => liveOn({ cwd: f.root, folder: f.folder, now: f.now })));
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    await liveOff({ cwd: f.root, folder: f.folder });
    const exclude = join(f.root, ".git", "info", "exclude");
    const target = join(f.root, "sentinel");
    await writeFile(target, "untouched");
    await rm(exclude);
    try { await symlink(target, exclude, "file"); }
    catch (error: any) { if (process.platform === "win32" && error.code === "EPERM") return; throw error; }
    await expect(liveOn({ cwd: f.root, folder: f.folder })).rejects.toThrow(/safe regular/);
    expect(await readFile(target, "utf8")).toBe("untouched");
  });
});
