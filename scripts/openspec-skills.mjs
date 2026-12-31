import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openspecVersion } from "./openspec-version.mjs";

const PACKAGE = "@fission-ai/openspec";
const GENERATED = ".generated";
const MARKER = "openspec-version";
const GUIDANCE_REVISION = "delivery-guidance-v5";

/** Normalize upstream-generated commands without maintaining a fork of the pinned skills. */
function pinnedCommands(text) {
  const commands = "validate|status|new|instructions|list|show|doctor|context|schemas|view|store|init|update|archive|lifecycle";
  return text.replace(new RegExp(`(?<![\\w/-])(?<!delivery )(?:npx(?: --yes| -y)? )?openspec(?= (?:${commands})\\b)`, "g"), "delivery openspec")
    .replaceAll("Bash(openspec:*)", "Bash(delivery:*)");
}

export function pinnedSkillGuidance(text) {
  const normalized = pinnedCommands(text);
  const guidance = "## Shared delivery validation\n\nUse `delivery openspec` for every OpenSpec command, including status and validation. Never use the bare global command for validation: its version is not the shared workflow's pinned version. Translate bare command hints printed by upstream into the delivery wrapper. Exactly one active OpenSpec change is allowed per linked pull request. Historical edits under `openspec/changes/archive/` do not count; archive-only pull requests omit Automation. The bot's linked finalization archive preserves the association after moving the active change. Keep requirement introductions within 500 characters; move examples into scenarios. Strict validation also rejects growing overlong MODIFIED introductions. A new capability's \`## Purpose\` belongs in its delta spec, \`openspec/changes/<change>/specs/<capability>/spec.md\`: finalization copies it into the new main spec, and without it the archive writes a TBD placeholder that strict validation rejects. Re-finalization keeps a Purpose already written in that new main spec. For a linked delivery, create the change with `delivery openspec new change <name>` and keep its `.openspec.yaml`. Shared delivery requires proposal.md, design.md and tasks.md even when upstream calls design conditional; include required spec deltas unless the tool explicitly reports specs skipped. Publish this complete repository-local set together, never a partial plan followed by a metadata repair push. Stage the entire change directory, including dotfiles, then run `delivery check-body --body-file <path>` before committing/pushing (add `--final` before the last implementation outcome). The preflight accepts untracked authoring but rejects missing files, ignored artifacts and a partially staged plan. Never archive or invent metadata in CI.\n\n";
  const frontmatter = /^(---\r?\n[\s\S]*?\r?\n---\r?\n)/.exec(normalized);
  return frontmatter ? normalized.replace(frontmatter[0], `${frontmatter[0]}\n${guidance}`) : `${guidance}${normalized}`;
}
// Rationale: synchronizing specifications and archiving a change belong to the delivery bot, so the skills that
// let an agent do either by hand are not handed out.
const WITHHELD = new Set(["openspec-archive-change", "openspec-sync-specs"]);

/** Where a checkout of this repository keeps the OpenSpec skills it generated; never committed. */
export function generatedSkillsRoot(root) {
  return join(root, GENERATED, "skills");
}

/** The generated skill folders of a checkout, as absolute paths in name order. */
export async function generatedSkills(root) {
  const base = generatedSkillsRoot(root);
  const names = await readdir(base).catch(() => []);
  return names.filter(name => name.startsWith("openspec-")).sort().map(name => join(base, name));
}

/**
 * Make the OpenSpec skills of the pinned version exist in this checkout. They are produced by OpenSpec itself, so
 * a version update needs no pull request for them: the first run after the pin changes generates them again.
 * Returns one report line, or `null` when they are already those of the pinned version.
 */
export async function ensureOpenspecSkills({ root, generate = generateWithOpenspec, version } = {}) {
  const pinned = version ?? await openspecVersion(join(root, "package.json"));
  const marker = join(root, GENERATED, MARKER);
  const expected = `${pinned}\n${GUIDANCE_REVISION}`;
  const current = (await readFile(marker, "utf8").catch(() => "")).trim();
  if (current === expected && (await generatedSkills(root)).length > 0) return null;

  const scratch = await mkdtemp(join(tmpdir(), "delivery-openspec-skills-"));
  try {
    await generate(scratch, pinned);
    const produced = join(scratch, ".agents", "skills");
    const names = (await readdir(produced).catch(() => [])).filter(name => name.startsWith("openspec-") && !WITHHELD.has(name));
    const complete = [];
    for (const name of names) if (await stat(join(produced, name, "SKILL.md")).catch(() => null)) complete.push(name);
    if (complete.length === 0) throw new Error(`OpenSpec ${pinned} produced no skills`);
    for (const name of complete) {
      // From OpenSpec 2.4.2 a skill also ships reference files the agent reads on demand; they carry commands too.
      // The shared guidance goes once into the entry point, so a reference only has its commands pinned.
      for (const file of (await readdir(join(produced, name), { recursive: true })).filter(file => file.endsWith(".md"))) {
        const path = join(produced, name, file);
        const text = await readFile(path, "utf8");
        await writeFile(path, file === "SKILL.md" ? pinnedSkillGuidance(text) : pinnedCommands(text));
      }
    }
    // Invariant: the previous skills stay in place until the new ones exist, so a failed generation loses nothing.
    const target = generatedSkillsRoot(root);
    await mkdir(target, { recursive: true });
    for (const stale of await readdir(target)) if (!complete.includes(stale)) await rm(join(target, stale), { recursive: true, force: true });
    for (const name of complete) {
      await rm(join(target, name), { recursive: true, force: true });
      await cp(join(produced, name), join(target, name), { recursive: true });
    }
    await writeFile(marker, `${expected}\n`);
    return `generated ${complete.length} OpenSpec ${pinned} skills`;
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

/**
 * The OpenSpec command that writes the skills into `directory`. The generic `agents` target writes plain skill
 * folders that every agent reads; `--scope project` keeps them in that folder, because from OpenSpec 2.1 a new
 * project otherwise installs them globally on the machine, including the withheld skills.
 */
export function openspecInitArguments(version) {
  return ["--yes", `${PACKAGE}@${version}`, "init", "--tools", "agents", "--scope", "project", "--no-animation", "."];
}

async function generateWithOpenspec(directory, version) {
  const result = spawnSync("npx", openspecInitArguments(version), {
    cwd: directory, stdio: "ignore", shell: process.platform === "win32", windowsHide: true, timeout: 180_000,
    env: { ...process.env, CI: "true", NO_COLOR: "1", OPENSPEC_TELEMETRY: "0" },
  });
  if (result.status !== 0) throw new Error(`OpenSpec ${version} could not generate its skills`);
}
