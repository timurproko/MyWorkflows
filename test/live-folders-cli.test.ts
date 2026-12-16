import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { liveGit } from "../scripts/live-folders.mjs";

const run = promisify(execFile);
const cli = resolve("bin/delivery.mjs");
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 3 }); });
async function fixture() {
  await mkdir(resolve(".artifacts/live-cli"), { recursive: true });
  const root = await realpath(await mkdtemp(resolve(".artifacts/live-cli/repo-")));
  roots.push(root);
  await liveGit(root, ["init", "--quiet", "--initial-branch=main"]);
  await mkdir(join(root, "demo"));
  const home = join(root, "home");
  await mkdir(home);
  const invoke = async (...args: string[]) => {
    try { return { code: 0, ...await run(process.execPath, [cli, "live", ...args, "--json"], { cwd: root, env: { ...process.env, HOME: home, USERPROFILE: home } }) }; }
    catch (error: any) { return { code: error.code, stdout: error.stdout, stderr: error.stderr }; }
  };
  return { root, invoke };
}

describe("delivery live CLI", () => {
  it("withholds app inference without an origin while explicit live still activates and checks its receipt", async () => {
    const { invoke } = await fixture();
    const inferred = await invoke("app", "demo");
    expect(inferred.code).toBe(2);
    expect(JSON.parse(inferred.stdout)).toMatchObject({ ok: false, error: expect.stringContaining("ls-remote") });
    expect(JSON.parse((await invoke("status", "demo")).stdout).folders[0].state).toBe("off");
    expect(JSON.parse((await invoke("on", "demo", "--for", "8h")).stdout).folders[0].state).toBe("active");
    expect(JSON.parse((await invoke("status", "demo")).stdout).folders[0].state).toBe("active");
  });

  it("enables once for successive workers, reports expiry without tokens, and revokes idempotently", async () => {
    const { root, invoke } = await fixture();
    const on = await invoke("on", "demo");
    expect(on.code).toBe(0);
    const marker = await readFile(join(root, "demo", ".delivery-live"), "utf8");
    const data = JSON.parse(on.stdout);
    expect(data.folders[0].state).toBe("active");
    expect(Date.parse(data.folders[0].expiresAt) - Date.parse(data.folders[0].createdAt)).toBe(8 * 3600000);
    for (let worker = 0; worker < 2; worker++) expect(JSON.parse((await invoke("status", "demo")).stdout).folders[0].state).toBe("active");
    expect(await readFile(join(root, "demo", ".delivery-live"), "utf8")).toBe(marker);
    expect(marker).not.toMatch(/session|token|capability/i);
    expect(JSON.parse((await invoke("off", "demo")).stdout).folders[0].state).toBe("off");
    expect((await invoke("off", "demo")).code).toBe(0);
  });

  it("off recovers a deleted scope without recreation and permits a later unrelated activation", async () => {
    const { root, invoke } = await fixture();
    expect((await invoke("on", "demo")).code).toBe(0);
    await rm(join(root, "demo"), { recursive: true });
    const off = await invoke("off", "demo");
    expect(off.code).toBe(0);
    expect(JSON.parse(off.stdout).folders[0].state).toBe("off");
    expect(JSON.parse((await invoke("status", "demo")).stdout).folders[0].state).toBe("off");
    await mkdir(join(root, "other"));
    expect((await invoke("on", "other")).code).toBe(0);
    expect(JSON.parse((await invoke("status")).stdout).folders.map((item: any) => item.folder)).toEqual([join(root, "other")]);
  });

  it("returns one JSON error for invalid arguments and an unexplained marker", async () => {
    const { root, invoke } = await fixture();
    for (const args of [["on"], ["on", "demo", "--for", "25h"], ["off", "demo", "--for", "1h"], ["oops"]]) {
      const result = await invoke(...args);
      expect(result.code).toBe(2);
      expect(JSON.parse(result.stdout)).toMatchObject({ version: 1, ok: false });
    }
    await writeFile(join(root, "demo", ".delivery-live"), "do not disclose this content");
    const result = await invoke("off", "demo");
    expect(result.code).toBe(2);
    expect(result.stdout).not.toContain("do not disclose");
    expect(JSON.parse(result.stdout).error).toMatch(/unexplained/);
  });
});
