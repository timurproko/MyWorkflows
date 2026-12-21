import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "../scripts/check-delivery-body.mjs";
import { checkLocalOpenSpec, checkPullOpenSpec } from "../scripts/openspec-preflight.mjs";
import { assertSingleChange, validatePinnedChange } from "../scripts/openspec-validation.mjs";
import { loadArchiveTool } from "../scripts/openspec-archive-staging.mjs";
import { openspecVersion } from "../scripts/openspec-version.mjs";
import { prepareSinglePrDelivery } from "../scripts/openspec-delivery-finalization.mjs";

const execute = promisify(execFile);
const roots: string[] = [];
const toolRoot = resolve("node_modules/@fission-ai/openspec");
const body = `## Proposal\n\nDeliver the updated example behavior.\n\n## Implementation\n\n- [ ] Example behavior preserves the expected observable result.\n\n## Automation\n\n<details>\n<summary>Used by CI to link this PR to its OpenSpec change</summary>\n\n\`\`\`openspec-implementation\n{"version":3,"change":"example"}\n\`\`\`\n\n</details>\n`;
const requirement = (text: string) => `### Requirement: Example behavior\nThe system SHALL ${text}.\n\n#### Scenario: Example\n- **WHEN** an example is evaluated\n- **THEN** the expected result is returned\n`;
const canonical = `# example Specification\n\n## Purpose\n\nDescribe the example behavior for pinned validation fixtures.\n\n## Requirements\n\n${requirement("preserve existing behavior")}`;
const files = (text = "preserve updated behavior") => ({
  "openspec/changes/example/.openspec.yaml": "schema: spec-driven\ncreated: 2026-09-15\n",
  "openspec/changes/example/proposal.md": "## Why\n\nImprove example behavior.\n\n## What Changes\n\n- Improve it.\n\n## Capabilities\n\n### Modified Capabilities\n\n- `example`: Improve behavior.\n\n## Impact\n\nFixture only.\n",
  "openspec/changes/example/design.md": "## Context\n\nFixture design.\n",
  "openspec/changes/example/tasks.md": "## 1. Work\n\n- [ ] 1.1 Implement example behavior.\n",
  "openspec/changes/example/specs/example/spec.md": `## MODIFIED Requirements\n\n${requirement(text)}`,
});
async function write(root: string, entries: Record<string, string>) {
  for (const [path, content] of Object.entries(entries)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
}
async function fixture({ openSpec = true } = {}) {
  const root = await mkdtemp(join(tmpdir(), "delivery-preflight-test-")); roots.push(root);
  const git = (args: string[]) => execute("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", ...args], { cwd: root });
  await git(["init", "--quiet", "-b", "main"]);
  await write(root, openSpec ? { "openspec/config.yaml": "schema: spec-driven\n", "openspec/specs/example/spec.md": canonical,
    "openspec/changes/inherited/proposal.md": "An unrelated plan inherited from main.\n",
    "openspec/changes/archive/2026-01-01-first/design.md": "Historical first design.\n",
    "openspec/changes/archive/2026-01-02-second/design.md": "Historical second design.\n" } : { "README.md": "Plain repository fixture.\n" });
  await git(["add", "."]); await git(["commit", "--quiet", "-m", "baseline"]);
  const base = (await git(["rev-parse", "HEAD"])).stdout.trim();
  await git(["update-ref", "refs/remotes/origin/main", base]);
  if (openSpec) await write(root, files());
  const run = async (command: string, args: string[], options: any) => command === "gh"
    ? { stdout: "main\n", stderr: "" } : execute(command, args, options);
  await writeFile(join(root, "body.md"), body);
  const checkLocal = (text: string) => checkLocalOpenSpec(text, { cwd: root, run, toolRoot });
  return { root, run, git, base, checkLocal };
}
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

describe("pinned OpenSpec publication preflight", () => {
  it("preserves percent-containing asset and document paths in plain local deliveries", async () => {
    const { root, git, checkLocal } = await fixture({ openSpec: false });
    const paths = ["public/100%.png", "docs/coverage-100%.md"];
    await write(root, Object.fromEntries(paths.map(path => [path, "A normal repository file.\n"])));
    await writeFile(join(root, "body.md"), body.split("## Automation")[0]);
    for (const stage of [false, true]) {
      if (stage) await git(["add", "--", ...paths]);
      await expect(main(["--body-file", join(root, "body.md")], { checkLocal })).resolves.toMatchObject({ ok: true, linked: false });
    }
    expect(assertSingleChange(paths, null, { association: false })).toEqual([]);
    expect(() => assertSingleChange(["openspec/changes/example/public/100%.png"], { change: "example" })).toThrow("unsafe-path");
  }, 20_000);


  it("runs the manifest pin and the same strict invocation used by finalization", async () => {
    const tool = await loadArchiveTool(toolRoot);
    expect((await tool.command(process.cwd(), ["--version"])).trim()).toBe(await openspecVersion());
    const calls: unknown[] = [];
    await validatePinnedChange({ command: async (...args: unknown[]) => { calls.push(args); } }, "fixture", "example");
    expect(calls).toEqual([["fixture", ["validate", "example", "--type", "change", "--strict", "--no-interactive"]]]);
    const { root, checkLocal } = await fixture();
    await expect(main(["--body-file", join(root, "body.md")], { checkLocal })).resolves.toMatchObject({ ok: true });
    // The local check includes untracked plans and ignores an unrelated inherited active change.
    expect(await readFile(join(root, "openspec/changes/example/tasks.md"), "utf8")).toContain("[ ]");
  }, 20_000);

  it("refuses a preset-backed change with a named repair rather than a missing-artifact result", async () => {
    const { root, checkLocal } = await fixture();
    const metadata = "openspec/changes/example/.openspec.yaml";
    await write(root, { [metadata]: "schema: spec-driven\npreset: shared\n" });
    await expect(main(["--body-file", join(root, "body.md")], { checkLocal })).resolves.toMatchObject({
      ok: false, reason: "draft-delivery-preset", detail: `Remove preset from ${metadata} and use repository-local spec-driven planning for delivery.`,
    });
    await write(root, { ...files(), "openspec/config.yaml": "schema: spec-driven\npresets: []\n" });
    await expect(main(["--body-file", join(root, "body.md")], { checkLocal })).resolves.toMatchObject({ ok: true });
  }, 20_000);

  it.each([".openspec.yaml", "proposal.md", "design.md", "tasks.md", "specs/example/spec.md"])("rejects missing %s before the first publication", async missing => {
    const { root, checkLocal } = await fixture();
    await rm(join(root, `openspec/changes/example/${missing}`));
    await expect(checkLocal(body)).rejects.toMatchObject({ archiveCode: "planning-artifacts-incomplete",
      archiveDetail: expect.stringContaining(missing.startsWith("specs/") ? "specs/**/spec.md" : missing) });
  }, 20_000);

  it("allows a complete untracked plan but rejects omitted or ignored scaffold metadata before pushing", async () => {
    const { root, git, checkLocal } = await fixture();
    await expect(checkLocal(body)).resolves.toBeUndefined();
    await git(["add", "--", "openspec/changes/example/proposal.md"]);
    await expect(checkLocal(body)).rejects.toMatchObject({ archiveCode: "planning-artifacts-unpublished",
      archiveDetail: expect.stringContaining(".openspec.yaml") });
    await git(["add", "--", "openspec/changes/example"]);
    await expect(checkLocal(body)).resolves.toBeUndefined();
    await git(["commit", "--quiet", "-m", "complete first plan"]);
    await expect(checkLocal(body)).resolves.toBeUndefined();
    await git(["rm", "--cached", "--", "openspec/changes/example/.openspec.yaml"]);
    await write(root, { ".gitignore": ".openspec.yaml\n" });
    await expect(checkLocal(body)).rejects.toMatchObject({ archiveCode: "planning-artifacts-unpublished",
      archiveDetail: expect.stringContaining(".openspec.yaml") });
  }, 60_000);

  it("rejects a legacy-compatible growing MODIFIED introduction with the pinned validator's message, for plans and --final", async () => {
    const { root, checkLocal } = await fixture();
    // Accepted under the legacy validator in the documented compatibility probe; examples belong in scenarios.
    await write(root, files("preserve updated behavior " + "with additional detail ".repeat(26)));
    const completeBody = body.replace("## Automation", "## Acceptance\n\n- Example behavior preserves the expected observable result.\n\n## Automation");
    await writeFile(join(root, "body.md"), completeBody);
    for (const args of [["--body-file", join(root, "body.md")], ["--body-file", join(root, "body.md"), "--final"]]) {
      await expect(main(args, { checkLocal })).resolves.toMatchObject({ ok: false, reason: "draft-openspec-operation",
        detail: expect.stringContaining("Requirement text is very long (>500 characters)") });
    }
  }, 20_000);

  it("allows one active change alongside edits to multiple historical archives", async () => {
    const { root, checkLocal } = await fixture();
    const archives = ["openspec/changes/archive/2026-01-01-first/design.md", "openspec/changes/archive/2026-01-02-second/design.md"];
    await write(root, Object.fromEntries(archives.map(path => [path, "Corrected historical wording.\n"])));
    expect(assertSingleChange(["openspec/changes/example/tasks.md", ...archives], { change: "example" })).toEqual(["example"]);
    await expect(checkLocal(body)).resolves.toBeUndefined();
  }, 20_000);

  it("treats archive-only edits as an ordinary unassociated PR locally and remotely", async () => {
    const { root, checkLocal } = await fixture();
    await rm(join(root, "openspec/changes/example"), { recursive: true });
    const archives = ["openspec/changes/archive/2026-01-01-first/design.md", "openspec/changes/archive/2026-01-02-second/design.md"];
    await write(root, Object.fromEntries(archives.map(path => [path, "Corrected historical wording.\n"])));
    const plain = body.split("## Automation")[0]!;
    expect(assertSingleChange(archives, null)).toEqual([]);
    await expect(checkLocal(plain)).resolves.toBeUndefined();
    const run = async (_command: string, args: string[]) => {
      if (args[0] === "repo") return { stdout: "owner/repo\n", stderr: "" };
      const path = args[1];
      if (path === "/repos/owner/repo/pulls/7") return { stdout: JSON.stringify({ number: 7, body: plain,
        changed_files: archives.length, base: { sha: "a".repeat(40) }, head: { sha: "b".repeat(40) } }), stderr: "" };
      if (path?.includes("/files?")) return { stdout: JSON.stringify(archives.map(filename => ({ filename, status: "modified" }))), stderr: "" };
      throw new Error(`unexpected read ${path}`);
    };
    await expect(checkPullOpenSpec(plain, "7", { run, toolRoot })).resolves.toBeUndefined();
  }, 20_000);

  it("accepts only the linked finalized archive without counting it as an active change", () => {
    const archive = "openspec/changes/archive/2026-09-15-example/";
    const paths = [`${archive}tasks.md`, "openspec/changes/archive/2026-01-01-first/design.md"];
    expect(assertSingleChange(paths, { change: "example", archive })).toEqual([]);
    expect(assertSingleChange(["openspec/changes/example/tasks.md", ...paths], { change: "example", archive })).toEqual(["example"]);
    expect(() => assertSingleChange(paths, { change: "example" })).toThrow("delivery-change-association");
    expect(() => assertSingleChange(paths.slice(1), { change: "example", archive })).toThrow("delivery-change-association");
    expect(() => assertSingleChange([...paths, "openspec/changes/added/tasks.md"], { change: "example", archive }))
      .toThrow("delivery-change-association");
    expect(() => assertSingleChange(["openspec/changes/example/tasks.md", "openspec/changes/renamed/tasks.md", ...paths], { change: "example", archive }))
      .toThrow("delivery-change-count");
  });

  it("fails locally for two changes and for missing or mismatched association", async () => {
    const { root, checkLocal } = await fixture();
    await write(root, { "openspec/changes/second/proposal.md": "A second carried plan.\n" });
    await expect(main(["--body-file", join(root, "body.md")], { checkLocal })).resolves.toMatchObject({ ok: false,
      reason: "draft-delivery-change-count", detail: expect.stringContaining("found 2: example, second") });
    expect(() => assertSingleChange(["openspec/changes/example/tasks.md"], null)).toThrow("missing-implementation-association");
    expect(() => assertSingleChange(["openspec/changes/other/tasks.md"], { change: "example" })).toThrow("delivery-change-association");
    expect(() => assertSingleChange(["openspec/changes/example/tasks.md", "openspec/changes/renamed/tasks.md"], { change: "example" }))
      .toThrow("delivery-change-count");
  });

  it("rejects an untracked active plan whose body omits its association", async () => {
    const { root, checkLocal } = await fixture();
    await writeFile(join(root, 'body.md'), body.split('## Automation')[0]);
    await expect(main(['--body-file', join(root, 'body.md')], { checkLocal })).resolves.toMatchObject({ ok: false,
      reason: 'draft-missing-implementation-association' });
  }, 20_000);

  it("preserves plain deliveries and rejects multiple changes even when the whole root was deleted", async () => {
    const { root, git, checkLocal } = await fixture();
    await rm(join(root, 'openspec/changes/example'), { recursive: true });
    await write(root, { 'openspec/changes/another/proposal.md': 'An inherited second plan.\n' });
    await git(['add', '.']); await git(['commit', '--quiet', '-m', 'two inherited plans']);
    const base = (await git(['rev-parse', 'HEAD'])).stdout.trim();
    await git(['update-ref', 'refs/remotes/origin/main', base]);
    const plain = body.split('## Automation')[0];
    await expect(checkLocal(plain)).resolves.toBeUndefined();
    await rm(join(root, 'openspec'), { recursive: true });
    await git(['add', '-A']);
    await expect(checkLocal(plain)).rejects.toMatchObject({ archiveCode: 'delivery-change-count' });
    await git(['commit', '--quiet', '-m', 'remove OpenSpec root']);
    await expect(checkLocal(plain)).rejects.toMatchObject({ archiveCode: 'delivery-change-count' });
  }, 20_000);

  it("does not fall back to a differently versioned tool installation", async () => {
    const { root, run } = await fixture();
    const wrong = join(root, "wrong-tool"); await mkdir(wrong);
    await writeFile(join(wrong, "package.json"), JSON.stringify({ name: "@fission-ai/openspec", version: "0.0.0" }));
    await expect(checkLocalOpenSpec(body, { cwd: root, run, toolRoot: wrong })).rejects.toMatchObject({ archiveCode: "openspec-version" });
  });

  it("checks archived integrity without attempting to validate a nonexistent active change", async () => {
    const { root, base, checkLocal } = await fixture();
    await write(root, { "openspec/changes/example/tasks.md": "## 1. Work\n\n- [x] 1.1 Implement example behavior.\n" });
    const complete = body.replace("- [ ]", "- [x]").replace("## Automation", "## Acceptance\n\n- Example behavior preserves the expected observable result.\n\n## Automation");
    await prepareSinglePrDelivery({ root, body: complete, change: "example", repository: "owner/repo", sourcePr: 7,
      specBaseSha: base, date: "2026-09-15", write: true, toolRoot });
    await expect(checkLocal(complete)).resolves.toBeUndefined();
    await write(root, { "openspec/changes/archive/2026-09-15-example/tasks.md": "corrupted" });
    await expect(checkLocal(complete)).rejects.toMatchObject({ archiveCode: expect.stringMatching(/^delivery-|tasks-/) });
  }, 20_000);

  it("validates --pr's immutable head, not files from the local checkout, and rejects snapshot drift", async () => {
    const entries = { "openspec/config.yaml": "schema: spec-driven\n", "openspec/specs/example/spec.md": canonical, ...files() };
    const blobs = new Map<string, Buffer>();
    const tree = Object.entries(entries).map(([path, text]) => {
      const bytes = Buffer.from(text); const sha = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
      blobs.set(sha, bytes); return { path, sha, mode: "100644", type: "blob" };
    });
    let drift = false, reads = 0, omit: string | null = null;
    const changed = [...Object.keys(files()), "openspec/changes/archive/2026-01-01-first/design.md",
      "openspec/changes/archive/2026-01-02-second/design.md"].map(filename => ({ filename, status: "added" }));
    const run = async (_command: string, args: string[]) => {
      let value: unknown;
      if (args[0] === "repo") return { stdout: "owner/repo\n", stderr: "" };
      const path = args[1];
      if (path === "/repos/owner/repo/pulls/7") value = { number: 7, body, changed_files: changed.length,
        head: { sha: drift && ++reads > 1 ? "d".repeat(40) : "c".repeat(40) }, base: { sha: "a".repeat(40) } };
      else if (path.includes("/files?")) value = changed;
      else if (path.includes("/git/trees/")) value = { truncated: false, tree: tree.filter(item => item.path !== omit) };
      else { const bytes = blobs.get(path.split("/").at(-1)!)!; value = { encoding: "base64", size: bytes.length, content: bytes.toString("base64") }; }
      return { stdout: JSON.stringify(value), stderr: "" };
    };
    await expect(checkPullOpenSpec(body, "7", { run, toolRoot })).resolves.toBeUndefined();
    for (const name of [".openspec.yaml", "design.md"]) {
      omit = `openspec/changes/example/${name}`;
      await expect(checkPullOpenSpec(body, "7", { run, toolRoot })).rejects.toMatchObject({ archiveCode: "planning-artifacts-incomplete",
        archiveDetail: expect.stringContaining(name) });
    }
    omit = null;
    drift = true;
    await expect(checkPullOpenSpec(body, "7", { run, toolRoot })).rejects.toMatchObject({ archiveCode: "event-drift" });
  }, 20_000);
});
