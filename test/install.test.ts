import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { install, installEverything, installPinnedOpenspec, openspecStatusLine } from "../scripts/install.mjs";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

describe("skill installation", () => {
  it("links the shared skill, is repeatable, and never replaces a real folder", async () => {
    const home = await mkdtemp(join(tmpdir(), "delivery-install-"));
    roots.push(home);
    await mkdir(join(home, ".agents", "skills", "change-delivery"), { recursive: true });
    await writeFile(join(home, ".agents", "skills", "change-delivery", "SKILL.md"), "mine");

    const first = await install({ home });
    expect(first[0]).toContain("linked");
    expect(first[1]).toContain("skipped");
    expect(await readFile(join(home, ".claude", "skills", "change-delivery", "SKILL.md"), "utf8")).toContain("name: change-delivery");
    expect(await readFile(join(home, ".agents", "skills", "change-delivery", "SKILL.md"), "utf8")).toBe("mine");
    expect((await install({ home }))[0]).toContain("already linked");

    // Removing the link must leave the shared skill itself in place.
    await rm(join(home, ".claude", "skills", "change-delivery"), { recursive: true, force: true });
    expect(existsSync("skills/change-delivery/SKILL.md")).toBe(true);
  });

  it("repairs the managed dependency before linking the command on explicit install", async () => {
    const fixture = await mkdtemp(join(tmpdir(), "delivery-managed-install-"));
    roots.push(fixture);
    const home = join(fixture, "home"), origin = join(fixture, "origin");
    const managed = join(home, ".workflow"), name = "@fission-ai/openspec";
    await mkdir(home); await mkdir(origin);
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", ...args], { cwd: origin });
    git("init", "--quiet", "-b", "main");
    await mkdir(join(origin, "skills", "change-delivery"), { recursive: true });
    await writeFile(join(origin, "skills", "change-delivery", "SKILL.md"), "fixture\n");
    await writeFile(join(origin, "package.json"), JSON.stringify({ dependencies: { [name]: "3.2.1" } }));
    await writeFile(join(origin, "package-lock.json"), "{}");
    git("add", "."); git("commit", "--quiet", "-m", "fixture");
    execFileSync("git", ["clone", "--quiet", origin, managed]);
    const pkg = join(managed, "node_modules", name, "package.json");
    await mkdir(join(managed, "node_modules", name), { recursive: true });
    await writeFile(pkg, JSON.stringify({ name, version: "3.2.0" }));

    const order: string[] = [];
    const lines = await installEverything({ home,
      runNpm: async (command: string, args: string[], { cwd }: { cwd: string }) => {
        expect([command, args[0], cwd]).toEqual(["npm", "ci", join(managed, ".openspec-staging")]);
        order.push("repair");
        await mkdir(join(cwd, "node_modules", name), { recursive: true });
        await writeFile(join(cwd, "node_modules", name, "package.json"), JSON.stringify({ name, version: "3.2.1" }));
      },
      generate: async () => { throw new Error("skip OpenSpec skill generation in the install fixture"); },
      link: async () => {
        expect(JSON.parse(await readFile(pkg, "utf8")).version).toBe("3.2.1");
        order.push("link");
        return "linked";
      },
    });
    expect(order).toEqual(["repair", "link"]);
    expect(lines).toContain("installed pinned OpenSpec 3.2.1");
  }, 20_000);

  it("installs the pinned validator through staging, keeps the working install when the download fails, and skips a match", async () => {
    const root = await mkdtemp(join(tmpdir(), "delivery-dependency-"));
    roots.push(root);
    const name = "@fission-ai/openspec";
    const pinned = "3.2.1";
    const installed = join(root, "node_modules", name);
    await mkdir(installed, { recursive: true });
    await writeFile(join(installed, "package.json"), JSON.stringify({ name, version: "3.2.0" }));
    await writeFile(join(root, "package.json"), JSON.stringify({ dependencies: { [name]: pinned } }));
    await writeFile(join(root, "package-lock.json"), "{}");
    const calls: unknown[] = [];
    const download = async (command: string, args: string[], options: { cwd: string }) => {
      calls.push([command, args, options.cwd]);
      const target = join(options.cwd, "node_modules", name);
      await mkdir(target, { recursive: true });
      await writeFile(join(target, "package.json"), JSON.stringify({ name, version: pinned }));
    };
    const version = async () => JSON.parse(await readFile(join(installed, "package.json"), "utf8")).version;

    await expect(installPinnedOpenspec(root, { run: async () => { throw new Error("offline"); } })).rejects.toThrow("offline");
    expect(await version()).toBe("3.2.0");
    await expect(installPinnedOpenspec(root, { run: async () => {} })).rejects.toThrow("Could not install pinned OpenSpec");
    expect(await version()).toBe("3.2.0");

    expect(await installPinnedOpenspec(root, { run: download })).toBe(`installed pinned OpenSpec ${pinned}`);
    expect(await version()).toBe(pinned);
    expect(await installPinnedOpenspec(root, { run: download })).toBeNull();
    expect(calls).toEqual([["npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], join(root, ".openspec-staging")]]);
    expect(existsSync(join(root, ".openspec-staging"))).toBe(false);
  });

  it("states the installed and pinned versions for delivery status", async () => {
    const root = await mkdtemp(join(tmpdir(), "delivery-status-"));
    roots.push(root);
    const name = "@fission-ai/openspec";
    await writeFile(join(root, "package.json"), JSON.stringify({ dependencies: { [name]: "3.2.1" } }));
    expect(await openspecStatusLine(root)).toBe("OpenSpec: installed none, pinned 3.2.1; run delivery update");
    await mkdir(join(root, "node_modules", name), { recursive: true });
    await writeFile(join(root, "node_modules", name, "package.json"), JSON.stringify({ name, version: "3.2.1" }));
    expect(await openspecStatusLine(root)).toBe("OpenSpec: installed 3.2.1 (pinned 3.2.1)");
  });
});
