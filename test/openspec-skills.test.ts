import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { installOpenspecSkills } from "../scripts/install.mjs";
import { ensureOpenspecSkills, generatedSkills, openspecInitArguments, pinnedSkillGuidance } from "../scripts/openspec-skills.mjs";
import { openspecVersion } from "../scripts/openspec-version.mjs";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

async function checkout(version = "2.0.0") {
  const base = await mkdtemp(join(tmpdir(), "delivery-skills-"));
  roots.push(base);
  const root = join(base, "workflow"), home = join(base, "home");
  await mkdir(root); await mkdir(home);
  await writeFile(join(root, "package.json"), JSON.stringify({ dependencies: { "@fission-ai/openspec": version } }));
  return { root, home };
}
function generator(names: string[], calls: string[] = []) {
  return Object.assign(async (directory: string, version: string) => {
    calls.push(version);
    for (const name of names) {
      await mkdir(join(directory, ".agents", "skills", name), { recursive: true });
      await writeFile(join(directory, ".agents", "skills", name, "SKILL.md"), `name: ${name}\nversion ${version}\n`);
    }
  }, { calls });
}
const ALL = ["openspec-propose", "openspec-apply-change", "openspec-archive-change", "openspec-sync-specs"];
const execute = promisify(execFile);
const cli = resolve("node_modules/@fission-ai/openspec/bin/openspec.js");
function openspec(cwd: string, home: string, args: string[]) {
  return execute(process.execPath, [cli, ...args], { cwd, timeout: 15_000, env: {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
    HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
    XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"), XDG_STATE_HOME: join(home, "state"),
    XDG_CACHE_HOME: join(home, "cache"), TMP: home, TEMP: home, TMPDIR: home,
    CI: "true", NO_COLOR: "1", OPENSPEC_TELEMETRY: "0", OPENSPEC_NO_UPDATE_CHECK: "1",
  } });
}

describe("OpenSpec skills", () => {
  it("normalizes upstream commands without double-wrapping commands or altering frontmatter and paths", () => {
    const upstream = '---\nname: openspec-propose\nallowed-tools: Bash(openspec:*)\n---\n\n' +
      '`openspec status --change example`\n```bash\nopenspec validate example --strict\n```\n' +
      '`delivery openspec status --json`\n`openspec new change example`\n`npx openspec validate example`\nopenspec/specs/example/spec.md\n';
    const normalized = pinnedSkillGuidance(upstream);
    expect(normalized).toMatch(/^---\nname: openspec-propose\nallowed-tools: Bash\(delivery:\*\)\n---/);
    expect(normalized).toContain('delivery openspec validate example --strict');
    expect(normalized).toContain('delivery openspec status --change example');
    expect(normalized).toContain('delivery openspec new change example');
    expect(normalized).not.toContain('delivery delivery');
    expect(normalized).not.toContain('npx delivery');
    expect(normalized).toContain('openspec/specs/example/spec.md');
    expect(normalized).toContain('Exactly one active OpenSpec change');
    expect(normalized).toContain('Historical edits under `openspec/changes/archive/` do not count');
    expect(normalized).toContain('archive-only pull requests omit Automation');
    expect(normalized).toContain('keep its `.openspec.yaml`');
    expect(normalized).toContain('even when upstream calls design conditional');
    expect(normalized).toContain('including dotfiles');
    expect(normalized).toContain('rejects missing files, ignored artifacts and a partially staged plan');
    expect(normalized).toContain('500 characters');
    expect(normalized).toContain("A new capability's `## Purpose` belongs in its delta spec, `openspec/changes/<change>/specs/<capability>/spec.md`");
    expect(normalized).toContain('Never use the bare global command for validation');
    expect(normalized).not.toMatch(/(?<!delivery )openspec (?:validate|status)\b/);
  });

  it("wraps the lifecycle command added in OpenSpec 2.3", () => {
    const normalized = pinnedSkillGuidance('never from `openspec lifecycle actions`\n`openspec lifecycle actions --at change.apply.before --json`\n');
    expect(normalized).toContain('never from `delivery openspec lifecycle actions`');
    expect(normalized).toContain('`delivery openspec lifecycle actions --at change.apply.before --json`');
  });

  it("refreshes the actual emitted skills at the pin without switching scope or replacing user-owned skills", async () => {
    const pinned = await openspecVersion();
    const { root, home } = await checkout();
    const userSkill = join(home, ".claude", "skills", "openspec-explore");
    await mkdir(userSkill, { recursive: true });
    await writeFile(join(userSkill, "SKILL.md"), "user-owned instructions\n");
    await installOpenspecSkills({ home, root, generate: generator(["openspec-propose"]) });
    await writeFile(join(root, "package.json"), JSON.stringify({ dependencies: { "@fission-ai/openspec": pinned } }));

    let scope: string | undefined;
    let preview: unknown;
    let nativeGlobalWrite = false;
    const lines = await installOpenspecSkills({ home, root, generate: async (project, version) => {
      // Same CLI arguments as production, but use the pinned, already installed test dependency and a disposable home.
      await openspec(project, home, openspecInitArguments(version).slice(2));
      scope = parseYaml(await readFile(join(project, "openspec", "config.yaml"), "utf8")).skillsScope;
      preview = JSON.parse((await openspec(project, home, ["update", "--dry-run", "--json"])).stdout);
      nativeGlobalWrite = existsSync(join(home, ".agents", "skills", "openspec"));
    } });
    expect(lines[0]).toBe(`generated 4 OpenSpec ${pinned} skills`);
    expect(lines.some(line => line.startsWith(`skipped ${userSkill}:`))).toBe(true);
    expect(await readFile(join(userSkill, "SKILL.md"), "utf8")).toBe("user-owned instructions\n");
    expect(nativeGlobalWrite).toBe(false);
    expect(scope).toBe("project");
    expect(preview).toMatchObject({ asks: false, failures: [] });
    expect(preview).not.toHaveProperty("globalSkills");

    const { COMMAND_REGISTRY } = await import("../node_modules/@fission-ai/openspec/dist/core/completions/command-registry.js");
    const bare = new RegExp(`(?<![\\w/-])(?<!delivery )openspec (?:${COMMAND_REGISTRY.map((command: { name: string }) => command.name).join("|")})\\b`, "g");
    const delivered = await generatedSkills(root);
    expect(delivered.map(path => basename(path))).toEqual(["openspec-apply-change", "openspec-explore", "openspec-propose", "openspec-update-change"]);
    for (const skill of delivered) {
      for (const file of (await readdir(skill, { recursive: true })).filter(file => file.endsWith(".md"))) {
        const markdown = await readFile(join(skill, file), "utf8");
        expect({ file: `${basename(skill)}/${file}`, bare: markdown.match(bare) ?? [] }).toEqual({ file: `${basename(skill)}/${file}`, bare: [] });
      }
    }
    const linked = await readFile(join(home, ".agents", "skills", "openspec-propose", "SKILL.md"), "utf8");
    expect(linked).toContain("`delivery openspec list --json`");
    // From OpenSpec 2.5.0 the recovery rule moved out of SKILL.md into the reference the skill reads on demand.
    const recovery = await readFile(join(home, ".agents", "skills", "openspec-propose", "references", "project-recovery.md"), "utf8");
    expect(recovery).toContain("recovery: agent");
    expect(linked).not.toContain("version 2.0.0");
  }, 35_000);

  it("previews an edited global file separately and refuses to discard it non-interactively", async () => {
    const { root, home } = await checkout(await openspecVersion());
    await openspec(root, home, ["init", "--tools", "claude", "--scope", "global", "--no-animation", "."]);
    const skill = join(home, ".agents", "skills", "openspec-propose", "SKILL.md");
    const edited = (await readFile(skill, "utf8")) + "\nUser edit that must survive.\n";
    await writeFile(skill, edited);

    const preview = JSON.parse((await openspec(root, home, ["update", "--dry-run", "--json"])).stdout);
    expect(preview).toMatchObject({ asks: true, globalSkills: { changes: expect.arrayContaining([
      { action: "update", path: "~/.agents/skills/openspec-propose/SKILL.md", edit: "edited" },
    ]) } });
    expect(preview.changes).not.toEqual(expect.arrayContaining([expect.objectContaining({ path: expect.stringContaining("openspec-propose/SKILL.md") })]));
    await expect(openspec(root, home, ["update"])).rejects.toMatchObject({
      code: 1, stderr: expect.stringContaining("Global skills were left unchanged"),
    });
    expect(await readFile(skill, "utf8")).toBe(edited);
  }, 50_000);

  it("keeps worker-facing validation and status examples pinned without copying the pin number", async () => {
    const pinned = await openspecVersion();
    for (const path of ['skills/change-delivery/SKILL.md', 'README.md', 'docs/openspec-validation.md']) {
      const text = await readFile(path, 'utf8');
      expect(text).not.toMatch(/(?<!delivery )\bopenspec (?:validate|status)\b/);
      expect(text).not.toContain(pinned);
      expect(text).toContain('500 characters');
      expect(text).toMatch(/exactly one/i);
      expect(text).toContain('delivery check-body');
      expect(text).toMatch(/(?:Never|never)[\s\S]{0,100}global/);
    }
    const skill = await readFile('skills/change-delivery/SKILL.md', 'utf8');
    expect(skill).toContain("A new capability's `## Purpose` belongs in its delta spec, `openspec/changes/<change>/specs/<capability>/spec.md`");
    expect(skill).toContain('Re-finalization keeps a Purpose already written in that new main spec.');
  });

  it("refreshes old generated skills at the unchanged manifest pin and updates their installed links", async () => {
    const pinned = await openspecVersion();
    const { root, home } = await checkout(pinned);
    const generate = async (directory: string) => {
      const target = join(directory, '.agents', 'skills', 'openspec-propose');
      await mkdir(target, { recursive: true });
      await writeFile(join(target, 'SKILL.md'), '---\nname: openspec-propose\n---\n\n`openspec validate example --strict`\n');
    };
    await installOpenspecSkills({ home, root, generate });
    const linked = join(home, '.agents', 'skills', 'openspec-propose', 'SKILL.md');
    await writeFile(linked, 'old instructions: openspec validate example --strict\n');
    await writeFile(join(root, '.generated', 'openspec-version'), `${pinned}\ndelivery-guidance-v4\n`);
    expect(await installOpenspecSkills({ home, root, generate })).toContain(`generated 1 OpenSpec ${pinned} skills`);
    expect(await readFile(linked, 'utf8')).toContain('delivery openspec validate example --strict');
    expect(await readFile(linked, 'utf8')).toContain('Historical edits under `openspec/changes/archive/` do not count');
    expect(await readFile(join(root, '.generated', 'openspec-version'), 'utf8')).toContain('delivery-guidance-v5');
  });

  it("generates the pinned version once, withholds the skills the bot owns, and links the rest for every agent", async () => {
    const { root, home } = await checkout();
    const generate = generator(ALL);
    const lines = await installOpenspecSkills({ home, root, generate });
    expect(lines[0]).toBe("generated 2 OpenSpec 2.0.0 skills");
    expect((await generatedSkills(root)).map(path => basename(path))).toEqual(["openspec-apply-change", "openspec-propose"]);
    for (const folder of [".claude", ".agents"]) {
      expect(await readFile(join(home, folder, "skills", "openspec-propose", "SKILL.md"), "utf8")).toContain("version 2.0.0");
      expect(existsSync(join(home, folder, "skills", "openspec-archive-change"))).toBe(false);
    }
    const again = await installOpenspecSkills({ home, root, generate });
    expect(again.every(line => line.startsWith("already linked"))).toBe(true);
    expect(generate.calls).toEqual(["2.0.0"]);
  });

  it("generates again when the pinned version changes, and drops a skill the new version no longer has", async () => {
    const { root, home } = await checkout();
    await installOpenspecSkills({ home, root, generate: generator(ALL) });
    await writeFile(join(root, "package.json"), JSON.stringify({ dependencies: { "@fission-ai/openspec": "2.1.0" } }));
    expect(await ensureOpenspecSkills({ root, generate: generator(["openspec-propose"]) })).toBe("generated 1 OpenSpec 2.1.0 skills");
    expect(await generatedSkills(root)).toHaveLength(1);
    expect(await readFile(join(home, ".agents", "skills", "openspec-propose", "SKILL.md"), "utf8")).toContain("version 2.1.0");
  });

  it("keeps the previous skills and reports one line when generation fails", async () => {
    const { root, home } = await checkout();
    await installOpenspecSkills({ home, root, generate: generator(ALL) });
    await writeFile(join(root, "package.json"), JSON.stringify({ dependencies: { "@fission-ai/openspec": "2.1.0" } }));
    const lines = await installOpenspecSkills({ home, root, generate: async () => { throw new Error("offline"); } });
    expect(lines[0]).toBe("OpenSpec skills not generated: offline");
    expect(await readFile(join(home, ".claude", "skills", "openspec-propose", "SKILL.md"), "utf8")).toContain("version 2.0.0");
  });

  it("does nothing for a copy that has no pinned version yet", async () => {
    const { root, home } = await checkout();
    await rm(join(root, "package.json"));
    expect(await installOpenspecSkills({ home, root, generate: async () => { throw new Error("must not run"); } })).toEqual([]);
  });
});

describe("the OpenSpec generation command", () => {
  it("keeps the generated skills in the scratch project instead of installing them globally", () => {
    const args = openspecInitArguments("2.1.0");
    expect(args).toContain("@fission-ai/openspec@2.1.0");
    expect(args.join(" ")).toContain("init --tools agents --scope project");
    expect(args.at(-1)).toBe(".");
  });
});
