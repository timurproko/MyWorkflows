import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { globalOpenspecWarning, openspecVersion, runOpenspec } from "../scripts/openspec-version.mjs";

const roots: string[] = [];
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
      const warning = await globalOpenspecWarning({ platform, run: (command: string, args: string[], options: any) => {
        calls.push([command, args]);
        expect(options).toMatchObject({ timeout: 1500, maxBuffer: 4096, shell: false });
        return { status: 0, stdout: `${global}\n` };
      } });
      expect(warning).toContain(`global openspec ${global} differs from pinned ${pinned}`);
      expect(warning).toContain("delivery openspec <args>");
      expect(warning?.split("\n")).toHaveLength(1);
      expect(calls).toEqual(platform === "win32"
        ? [[process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", "openspec --version"]]]
        : [["openspec", ["--version"]]]);
    }
  });

  it("stays quiet for a matching, absent, failed, timed-out or malformed global probe", async () => {
    for (const result of [{ status: 0, stdout: await openspecVersion() }, { status: 1, stdout: "0.0.0" },
      { status: null, error: new Error("ENOENT") }, { status: null, error: new Error("ETIMEDOUT") },
      { status: 0, stdout: "unrecognized output\n0.0.0" }]) {
      expect(await globalOpenspecWarning({ run: () => result })).toBeNull();
    }
    expect(await globalOpenspecWarning({ run: () => { throw new Error("unavailable"); } })).toBeNull();
  });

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
