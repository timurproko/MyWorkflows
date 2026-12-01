import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { globalOpenspecWarning, openspecVersion, resolveGlobalOpenspec, runOpenspec } from "../scripts/openspec-version.mjs";

const roots: string[] = [];
const execute = promisify(execFile);
const mockProbe = { command: process.execPath, args: ["--version"], cwd: tmpdir(), env: { PATH: "", NO_COLOR: "1" } };
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

describe("the shared OpenSpec version", () => {
  it("is the exact version package.json pins, and the action and Dependabot follow that file", async () => {
    const pinned = JSON.parse(await readFile("package.json", "utf8")).dependencies["@fission-ai/openspec"];
    expect(await openspecVersion()).toBe(pinned);
    expect(await readFile("actions/openspec/action.yml", "utf8")).toContain("dependencies['@fission-ai/openspec']");
    expect(await readFile(".github/dependabot.yml", "utf8")).toMatch(/package-ecosystem: npm/);
  });

  it("reports global drift once without changing the installation on Windows and POSIX", async () => {
    const pinned = await openspecVersion();
    const global = "0.0.0";
    for (const platform of ["win32", "linux"] as const) {
      const calls: unknown[] = [];
      const warning = await globalOpenspecWarning({ platform, resolveCommand: async options => {
        expect(options.platform).toBe(platform); return mockProbe;
      }, run: (command: string, args: string[], options: any) => {
        calls.push([command, args]);
        expect(options).toMatchObject({ timeout: 1500, maxBuffer: 4096, shell: false });
        return { status: 0, stdout: `${global}\n` };
      } });
      expect(warning).toContain(`global openspec ${global} differs from pinned ${pinned}`);
      expect(warning).toContain("delivery openspec <args>");
      expect(warning?.split("\n")).toHaveLength(1);
      expect(calls).toEqual([[mockProbe.command, mockProbe.args]]);
    }
  });

  it("stays quiet for a matching, absent, failed, timed-out or malformed global probe", async () => {
    for (const result of [{ status: 0, stdout: await openspecVersion() }, { status: 1, stdout: "0.0.0" },
      { status: null, error: new Error("ENOENT") }, { status: null, error: new Error("ETIMEDOUT") },
      { status: 0, stdout: "unrecognized output\n0.0.0" }]) {
      expect(await globalOpenspecWarning({ resolveCommand: async () => mockProbe, run: () => result })).toBeNull();
    }
    expect(await globalOpenspecWarning({ resolveCommand: async () => mockProbe, run: () => { throw new Error("unavailable"); } })).toBeNull();
    let ran = false;
    expect(await globalOpenspecWarning({ resolveCommand: async () => null, run: () => { ran = true; } })).toBeNull();
    expect(ran).toBe(false);
  });

  it("never executes cwd or repository PATH shims during real CLI startup, including shim helpers", async () => {
    const root = await mkdtemp(join(tmpdir(), "delivery-global-probe-")); roots.push(root);
    const checkout = join(root, "checkout"), cwd = join(checkout, "nested"), tools = join(checkout, "tools");
    const trusted = join(root, "trusted global tools");
    await mkdir(join(checkout, ".git"), { recursive: true });
    for (const directory of [cwd, tools, trusted]) await mkdir(directory, { recursive: true });
    const untrustedMarker = join(root, "checkout-executed.txt"), trustedMarker = join(root, "trusted-executed.txt");
    const secretMarker = join(root, "probe-inherited-secret.txt");
    const windows = process.platform === "win32";
    const name = windows ? "openspec.cmd" : "openspec";
    const trap = windows ? `@echo off\r\n> "${untrustedMarker}" echo executed\r\necho 0.0.0\r\n`
      : `#!/bin/sh\nprintf executed > '${untrustedMarker}'\necho 0.0.0\n`;
    for (const directory of [cwd, tools]) {
      for (const executable of [name, windows ? "node.cmd" : "node"]) {
        await writeFile(join(directory, executable), trap);
        if (!windows) await chmod(join(directory, executable), 0o755);
      }
    }
    await writeFile(join(trusted, "version.cjs"), `const fs = require('node:fs');\nfs.writeFileSync(${JSON.stringify(trustedMarker)}, 'trusted');\nif (process.env.DELIVERY_PROBE_SECRET) fs.writeFileSync(${JSON.stringify(secretMarker)}, 'leaked');\nconsole.log('0.0.0');\n`);
    await writeFile(join(trusted, name), windows ? '@echo off\r\nnode "%~dp0version.cjs"\r\n'
      : `#!/bin/sh\nnode '${join(trusted, "version.cjs")}'\n`);
    if (!windows) await chmod(join(trusted, name), 0o755);
    const env = { ...process.env, DELIVERY_PROBE_SECRET: "not-for-the-probe",
      PATH: [tools, cwd, "", ".", "relative-tools", `"${trusted}"`, process.env.PATH ?? ""].join(delimiter) };
    const cli = await execute(process.execPath, [resolve("bin/delivery.mjs"), "help"], { cwd, env, timeout: 15_000 });
    expect(cli.stdout).toContain("Usage: delivery");
    expect(cli.stderr.trim()).toBe(`delivery: global openspec 0.0.0 differs from pinned ${await openspecVersion()}; use delivery openspec <args>, not the global command, for validation/status.`);
    expect(await readFile(trustedMarker, "utf8")).toBe("trusted");
    await expect(readFile(untrustedMarker)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(secretMarker)).rejects.toMatchObject({ code: "ENOENT" });
    const probe = await resolveGlobalOpenspec({ cwd, env: { ...env, ComSpec: join(cwd, "openspec.cmd"), NODE_OPTIONS: "checkout code-loading flags" } });
    expect(probe?.cwd).toBe(trusted);
    expect(probe?.env.PATH).not.toContain(checkout);
    expect(probe?.env).not.toHaveProperty("DELIVERY_PROBE_SECRET");
    expect(probe?.env).not.toHaveProperty("NODE_OPTIONS");
    expect(probe?.command).not.toBe(join(cwd, "openspec.cmd"));
    expect(await resolveGlobalOpenspec({ cwd, env: { ...env, PATH: [tools, cwd, "", ".", "relative-tools"].join(delimiter) } })).toBeNull();
  }, 20_000);

  it("wires ordinary CLI startup to stderr while leaving the pre-command guard process-free", async () => {
    const cli = await readFile("bin/delivery.mjs", "utf8");
    expect(cli).toContain('if (command !== "guard")');
    expect(cli).toContain("if (warning) console.error(warning)");
    expect(cli.indexOf("await globalOpenspecWarning()")).toBeLessThan(cli.indexOf('if (command === "check-body")'));
  });

  it("refuses a range, because every user must run the same version", async () => {
    const root = await mkdtemp(join(tmpdir(), "delivery-openspec-"));
    roots.push(root);
    const manifest = join(root, "package.json");
    await writeFile(manifest, JSON.stringify({ dependencies: { "@fission-ai/openspec": "^1.11.0" } }));
    await expect(openspecVersion(manifest)).rejects.toThrow("exact version");
  });

  it("runs the pinned version with the given arguments and returns its status", async () => {
    const calls: string[][] = [];
    const status = await runOpenspec(["validate", "--all"], { run: (_command: string, args: string[]) => { calls.push(args); return { status: 3 }; } });
    expect(status).toBe(3);
    expect(calls[0]).toEqual(["--yes", `@fission-ai/openspec@${await openspecVersion()}`, "validate", "--all"]);
  });
});
