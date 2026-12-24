import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { placeholderPurpose, prepareSinglePrDelivery } from "../scripts/openspec-delivery-finalization.mjs";
// The pinned tool's own skeleton builder (not a package export); used only to pin the placeholder wording.
import { buildSpecSkeleton } from "../node_modules/@fission-ai/openspec/dist/core/specs-apply.js";
import { parseConditionalAcceptance } from "../scripts/openspec-delivery-policy.mjs";
import { inspectVersion3DeliverySnapshot, validateVersion3Candidate } from "../scripts/openspec-archive-github.mjs";
import { snapshotOpenSpec } from "../scripts/openspec-archive-staging.mjs";
import { replaySpecSnapshot } from "../scripts/spec-base-impact.mjs";

const roots: string[] = [];
const requirement = (text: string) => `### Requirement: Example behavior\nThe system SHALL ${text}.\n\n#### Scenario: Example\n- **WHEN** an example is evaluated\n- **THEN** it SHALL ${text}\n`;
const spec = (body: string) => `# example Specification\n\n## Purpose\n\nDefine an example capability with enough detail for finalization tests.\n\n## Requirements\n\n${body}`;
const proposal = `## Why\n\nImprove example behavior.\n\n## What Changes\n\n- Improve it.\n\n## Capabilities\n\n### New Capabilities\n\nNone.\n\n### Modified Capabilities\n\n- \`example\`: Improve behavior.\n\n## Impact\n\nFixture only.\n`;
const scenarios = ["Using the example preserves the updated observable behavior."];
const body = (metadata: unknown = { version: 3, change: "example" }) => `## Proposal\n\nDeliver the example behavior through one atomic OpenSpec pull request.\n\n## Implementation\n\n- [x] Implement the example behavior and preserve its expected observable result.\n- [x] Record focused governance evidence for the completed example behavior.\n\n## Acceptance\n\n- ${scenarios[0]}\n\n## Automation\n\n<details>\n<summary>Used by CI to link this PR to its OpenSpec change</summary>\n\n\`\`\`openspec-implementation\n${JSON.stringify(metadata)}\n\`\`\`\n\n</details>\n`;

async function fixture({ incomplete = false, retire = false, declareRetirement = true } = {}) {
  const root = await mkdtemp(join(tmpdir(), "a1-delivery-finalization-"));
  roots.push(root);
  const files: Record<string, string> = {
    "openspec/config.yaml": "schema: spec-driven\n",
    "openspec/specs/example/spec.md": spec(requirement("preserve existing behavior")),
    "openspec/changes/example/.openspec.yaml": "schema: spec-driven\ncreated: 2026-09-15\n",
    "openspec/changes/example/proposal.md": proposal,
    "openspec/changes/example/design.md": "## Context\n\nFixture design.\n",
    "openspec/changes/example/tasks.md": `## 1. Work\n\n- [${incomplete ? " " : "x"}] 1.1 Implement and verify example behavior.\n`,
    "openspec/changes/example/specs/example/spec.md": `## MODIFIED Requirements\n\n${requirement("preserve updated behavior")}`,
    "openspec/changes/example/implementation-evidence.md": "# Evidence\n\nFocused fixture passed.\n",
    ...(retire ? {
      "openspec/specs/legacy/spec.md": spec(requirement("keep the legacy behavior")),
      "openspec/changes/example/.openspec.yaml": `schema: spec-driven\ncreated: 2026-09-15\n${declareRetirement ? "retire_capabilities: true\n" : ""}`,
      "openspec/changes/example/specs/legacy/spec.md": "## REMOVED Requirements\n\n### Requirement: Example behavior\n**Reason**: The legacy behavior is gone.\n\n**Migration**: None.\n",
    } : {}),
  };
  await mkdir(join(root, "openspec/changes/archive"), { recursive: true });
  for (const [path, value] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), value);
  }
  return root;
}
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

/** A GitHub reader serving one tree: the fixture's `openspec` files with their real git blob identities. */
async function treeReader(root: string, candidate?: { pull: unknown; files: unknown[] }) {
  const blobs = new Map<string, Buffer>();
  const tree: { path: string; mode: string; type: string; sha: string }[] = [];
  async function walk(rel: string): Promise<void> {
    for (const entry of await readdir(join(root, rel), { withFileTypes: true })) {
      const path = `${rel}/${entry.name}`;
      if (entry.isDirectory()) await walk(path);
      else {
        const data = await readFile(join(root, path));
        const sha = createHash("sha1").update(`blob ${data.length}\0`).update(data).digest("hex");
        blobs.set(sha, data);
        tree.push({ path, mode: "100644", type: "blob", sha });
      }
    }
  }
  await walk("openspec");
  const prefix = "/repos/owner/repo";
  return {
    repository: "owner/repo", prefix,
    // Invariant: snapshot verification reads only the tree and its blobs; candidate validation also reads the PR.
    pages: async () => { if (candidate === undefined) throw new Error("unused"); return candidate.files; },
    ancestor: async () => {},
    async get(url: string) {
      if (url === `${prefix}/git/trees/${"c".repeat(40)}?recursive=1`) return { truncated: false, tree };
      if (candidate !== undefined && url === `${prefix}/pulls/42`) return candidate.pull;
      if (candidate !== undefined && url === `${prefix}/git/ref/heads/develop`) return { object: { sha: "a".repeat(40) } };
      const data = blobs.get(url.slice(`${prefix}/git/blobs/`.length));
      if (data === undefined) throw new Error(`unexpected request ${url}`);
      return { encoding: "base64", size: data.length, content: data.toString("base64") };
    },
  };
}

describe("in-branch OpenSpec delivery finalization", () => {
  it("finalizes the first change of a repository that has no archive folder", async () => {
    const root = await fixture();
    await rm(join(root, "openspec/changes/archive"), { recursive: true, force: true });
    const written = await prepareSinglePrDelivery({ root, change: "example", repository: "owner/repo", sourcePr: 42, body: body(),
      specBaseSha: "a".repeat(40), date: "2026-09-15", write: true, toolRoot: resolve("node_modules/@fission-ai/openspec") });
    expect(written.disposition).toBe("finalized");
    expect(await readFile(join(root, "openspec/changes/archive/2026-09-15-example/tasks.md"), "utf8")).toContain("[x]");
  });

  it("refuses project preset links before writing a synchronized archive", async () => {
    const root = await fixture();
    await rm(join(root, "openspec/config.yaml"));
    await writeFile(join(root, "openspec/config.yml"), "schema: spec-driven\npresets: [{path: ../machine-local, use: [shared]}]\n");
    await expect(prepareSinglePrDelivery({ root, change: "example", repository: "owner/repo", sourcePr: 42, body: body(),
      specBaseSha: "a".repeat(40), date: "2026-09-15", write: true, toolRoot: resolve("node_modules/@fission-ai/openspec") }))
      .rejects.toMatchObject({ archiveCode: "delivery-preset", archiveDetail: expect.stringContaining("openspec/config.yml") });
    expect(await readdir(join(root, "openspec/changes/archive"))).toEqual([]);
    expect(await readFile(join(root, "openspec/specs/example/spec.md"), "utf8")).toContain("existing behavior");
  });

  it("prepares and writes one deterministic synchronized archive without remote mutation", async () => {
    const root = await fixture();
    const options = { root, change: "example", repository: "owner/repo", sourcePr: 42, body: body(), specBaseSha: "a".repeat(40),
      date: "2026-09-15", toolRoot: resolve("node_modules/@fission-ai/openspec") };
    const inspected = await prepareSinglePrDelivery(options);
    expect(inspected.disposition).toBe("would-finalize");
    expect(inspected.changes.some(change => change.filename === "openspec/specs/example/spec.md")).toBe(true);
    expect(await readFile(join(root, "openspec/changes/example/tasks.md"), "utf8")).toContain("[x]");
    const written = await prepareSinglePrDelivery({ ...options, write: true });
    expect(written.disposition).toBe("finalized");
    const archive = "openspec/changes/archive/2026-09-15-example/";
    expect(written.implementation).toEqual({ version: 3, change: "example", archive, acceptanceManifest: `${archive}acceptance.md` });
    expect(written).not.toHaveProperty("body");
    expect(await readFile(join(root, "openspec/specs/example/spec.md"), "utf8")).toContain("updated behavior");
    expect(parseConditionalAcceptance(await readFile(join(root, archive, "acceptance.md"), "utf8"))).toMatchObject({
      version: 3, sourcePr: 42, acceptanceScenarios: scenarios, knownGaps: [],
    });
    const repeated = await prepareSinglePrDelivery(options);
    expect(repeated).toMatchObject({ disposition: "already-finalized", changes: [] });
  }, 30_000);

  it("refuses an archived tree missing metadata locally and remotely, even if it was previously finalized", async () => {
    const root = await fixture();
    const options = { root, change: "example", repository: "owner/repo", sourcePr: 42, body: body(), specBaseSha: "a".repeat(40),
      date: "2026-09-15", toolRoot: resolve("node_modules/@fission-ai/openspec") };
    const prepared = await prepareSinglePrDelivery({ ...options, write: true });
    const { implementation } = prepared;
    const path = `${implementation.archive}.openspec.yaml`;
    await rm(join(root, path));
    await expect(prepareSinglePrDelivery(options)).rejects.toMatchObject({
      archiveCode: "delivery-artifact-missing", archiveDetail: path });
    await expect(inspectVersion3DeliverySnapshot(await treeReader(root), { number: 42, body: body() }, implementation, "c".repeat(40)))
      .rejects.toMatchObject({ archiveCode: "delivery-artifact-missing", archiveDetail: path });
  }, 30_000);

  it("re-finalizes a drifted archive in place and rebuilds specs from an advanced target", async () => {
    const root = await fixture();
    const baseline = Buffer.from(spec(requirement("preserve existing behavior")));
    const options = { root, change: "example", repository: "owner/repo", sourcePr: 42, body: body(), specBaseSha: "a".repeat(40),
      date: "2026-09-15", toolRoot: resolve("node_modules/@fission-ai/openspec"),
      targetSpecs: new Map([["openspec/specs/example/spec.md", baseline]]) };
    await prepareSinglePrDelivery({ ...options, write: true });
    const archive = "openspec/changes/archive/2026-09-15-example/";
    const tasksPath = join(root, archive, "tasks.md");
    await writeFile(tasksPath, `${await readFile(tasksPath, "utf8")}- [x] 1.2 Repair the example after validation.\n`);
    await expect(prepareSinglePrDelivery({ ...options, targetSpecs: null })).rejects.toThrow("delivery-content-drift");
    const inspected = await prepareSinglePrDelivery({ ...options, date: "2026-09-16" });
    expect(inspected.disposition).toBe("would-refinalize");
    expect(inspected.changes.map(change => change.filename)).toEqual([`${archive}acceptance.md`]);
    expect(await readFile(join(root, archive, "acceptance.md"), "utf8")).not.toContain("1.2");
    const repaired = await prepareSinglePrDelivery({ ...options, date: "2026-09-16", write: true });
    expect(repaired.disposition).toBe("refinalized");
    expect(repaired.paths?.archive).toBe(archive);
    expect(parseConditionalAcceptance(await readFile(join(root, archive, "acceptance.md"), "utf8")).tasksDigest)
      .toBe(createHash("sha256").update(await readFile(tasksPath)).digest("hex"));
    expect(await prepareSinglePrDelivery(options)).toMatchObject({ disposition: "already-finalized", changes: [] });

    const advanced = new Map([["openspec/specs/example/spec.md",
      Buffer.from(spec(`${requirement("preserve existing behavior")}\n### Requirement: Other behavior\nThe system SHALL keep the other behavior.\n\n#### Scenario: Other\n- **WHEN** the other path runs\n- **THEN** it SHALL keep working\n`))]]);
    const moved = await prepareSinglePrDelivery({ ...options, specBaseSha: "b".repeat(40), targetSpecs: advanced, write: true });
    expect(moved.disposition).toBe("refinalized");
    expect(moved.changes.map(change => change.filename).sort()).toEqual([`${archive}acceptance.md`, "openspec/specs/example/spec.md"]);
    const synchronized = await readFile(join(root, "openspec/specs/example/spec.md"), "utf8");
    expect(synchronized).toContain("preserve updated behavior");
    expect(synchronized).toContain("Other behavior");
    expect(parseConditionalAcceptance(await readFile(join(root, archive, "acceptance.md"), "utf8")).specBaseSha).toBe("b".repeat(40));
    expect(await prepareSinglePrDelivery({ ...options, specBaseSha: "b".repeat(40), targetSpecs: advanced }))
      .toMatchObject({ disposition: "already-finalized" });
  }, 60_000);

  it("keeps a new capability's authored main-spec Purpose when re-finalizing a delta without one (xrbuild #152)", async () => {
    const root = await fixture();
    const delta = `## ADDED Requirements\n\n${requirement("publish accounts").replace("Example behavior", "Account publishing")}`;
    await mkdir(join(root, "openspec/changes/example/specs/accounts"), { recursive: true });
    await writeFile(join(root, "openspec/changes/example/specs/accounts/spec.md"), delta);
    const options = { root, change: "example", repository: "owner/repo", sourcePr: 42, body: body(), specBaseSha: "a".repeat(40),
      date: "2026-09-15", toolRoot: resolve("node_modules/@fission-ai/openspec"),
      targetSpecs: new Map([["openspec/specs/example/spec.md", Buffer.from(spec(requirement("preserve existing behavior")))]]) };
    await prepareSinglePrDelivery({ ...options, write: true });
    const main = join(root, "openspec/specs/accounts/spec.md");
    const placeholder = placeholderPurpose("example");
    // Guard against a silent wording change in a later OpenSpec pin: the keep step matches the tool's exact text.
    expect(buildSpecSkeleton("accounts", "example")).toContain(`## Purpose\n\n${placeholder}\n\n## Requirements`);
    expect(await readFile(main, "utf8")).toContain(placeholder);

    // Without an authored Purpose a re-finalization keeps the archive's own output.
    const archive = "openspec/changes/archive/2026-09-15-example/";
    const tasksPath = join(root, archive, "tasks.md");
    await writeFile(tasksPath, `${await readFile(tasksPath, "utf8")}- [x] 1.2 Repair the example after validation.\n`);
    const untouched = await prepareSinglePrDelivery({ ...options, write: true });
    expect(untouched.disposition).toBe("refinalized");
    expect(await readFile(main, "utf8")).toContain(placeholder);

    // The author writes the Purpose into the synced main spec, which invalidates the recorded spec digest.
    const purpose = "Accounts that publish as the signed-in person, with sign-in and sign-out in the panel.";
    await writeFile(main, (await readFile(main, "utf8")).replace(placeholder, purpose));
    const authored = await readFile(main);
    await expect(prepareSinglePrDelivery({ ...options, targetSpecs: null })).rejects.toHaveProperty("archiveCode");
    const repaired = await prepareSinglePrDelivery({ ...options, write: true });
    expect(repaired.disposition).toBe("refinalized");
    expect(repaired.changes.map(change => change.filename)).toEqual([`${archive}acceptance.md`]);
    expect(await readFile(main)).toEqual(authored);
    expect(await readFile(join(root, archive, "specs/accounts/spec.md"), "utf8")).toBe(delta);
    expect(await prepareSinglePrDelivery(options)).toMatchObject({ disposition: "already-finalized", changes: [] });
  }, 60_000);

  it("finalizes a change that retires a capability and verifies it again without that spec", async () => {
    const root = await fixture({ retire: true });
    const options = { root, change: "example", repository: "owner/repo", sourcePr: 42, body: body(), specBaseSha: "a".repeat(40),
      date: "2026-09-15", toolRoot: resolve("node_modules/@fission-ai/openspec") };
    const written = await prepareSinglePrDelivery({ ...options, write: true });
    expect(written.disposition).toBe("finalized");
    expect(written.changes.some(change => change.filename === "openspec/specs/legacy/spec.md")).toBe(true);
    await expect(readFile(join(root, "openspec/specs/legacy/spec.md"), "utf8")).rejects.toThrow();
    expect(await readFile(join(root, "openspec/specs/example/spec.md"), "utf8")).toContain("updated behavior");
    const repeated = await prepareSinglePrDelivery(options);
    expect(repeated).toMatchObject({ disposition: "already-finalized", changes: [] });
  }, 30_000);

  it("verifies a merged retiring delivery from the repository tree and still refuses an unretired missing spec", async () => {
    const root = await fixture({ retire: true });
    await prepareSinglePrDelivery({ root, change: "example", repository: "owner/repo", sourcePr: 42, body: body(), specBaseSha: "a".repeat(40),
      date: "2026-09-15", toolRoot: resolve("node_modules/@fission-ai/openspec"), write: true });
    const pull = { number: 42, base: { sha: "a".repeat(40) }, body: body() };
    const implementation = { version: 3, change: "example" };
    const verified = await inspectVersion3DeliverySnapshot(await treeReader(root), pull, implementation, "c".repeat(40));
    expect(verified.specEntries.map(([path]: [string, Buffer]) => path)).toEqual(["openspec/specs/example/spec.md"]);

    await rm(join(root, "openspec/specs/example/spec.md"));
    await expect(inspectVersion3DeliverySnapshot(await treeReader(root), pull, implementation, "c".repeat(40)))
      .rejects.toThrow("delivery-content-missing");
  }, 30_000);

  it("accepts a ready candidate that deletes the specs it retires and refuses any other spec change", async () => {
    const root = await fixture({ retire: true });
    const before = new Set<string>();
    async function list(rel: string): Promise<void> {
      for (const entry of await readdir(join(root, rel), { withFileTypes: true })) {
        if (entry.isDirectory()) await list(`${rel}/${entry.name}`);
        else before.add(`${rel}/${entry.name}`);
      }
    }
    await list("openspec");
    const written = await prepareSinglePrDelivery({ root, change: "example", repository: "owner/repo", sourcePr: 42, body: body(),
      specBaseSha: "a".repeat(40), date: "2026-09-15", toolRoot: resolve("node_modules/@fission-ai/openspec"), write: true });
    const candidateBody = body();
    const files = written.changes.map((change: { filename: string; status: string }) => ({ filename: change.filename, status: change.status }));
    const pull = { number: 42, state: "open", draft: false, body: candidateBody, changed_files: files.length,
      base: { ref: "develop", sha: "a".repeat(40), repo: { full_name: "owner/repo" } },
      head: { sha: "c".repeat(40), repo: { full_name: "owner/repo" } } };
    expect(files).toContainEqual({ filename: "openspec/specs/legacy/spec.md", status: "removed" });
    await expect(validateVersion3Candidate(await treeReader(root, { pull, files }), 42))
      .resolves.toMatchObject({ disposition: "ready-for-maintainer-integration" });

    const stray = [...files, { filename: "openspec/specs/unrelated/spec.md", status: "removed" }];
    await expect(validateVersion3Candidate(await treeReader(root, { pull: { ...pull, changed_files: stray.length }, files: stray }), 42))
      .rejects.toThrow("delivery-unexpected-openspec-path");
    expect(before.has("openspec/specs/legacy/spec.md")).toBe(true);
  }, 30_000);

  it("still refuses a missing spec the change does not retire", async () => {
    const undeclared = await fixture({ retire: true, declareRetirement: false });
    await expect(prepareSinglePrDelivery({ root: undeclared, change: "example", repository: "owner/repo", sourcePr: 42, body: body(),
      specBaseSha: "a".repeat(40), date: "2026-09-15", toolRoot: resolve("node_modules/@fission-ai/openspec") }))
      .rejects.toThrow("openspec-operation");

    const root = await fixture();
    const options = { root, change: "example", repository: "owner/repo", sourcePr: 42, body: body(), specBaseSha: "a".repeat(40),
      date: "2026-09-15", toolRoot: resolve("node_modules/@fission-ai/openspec") };
    await prepareSinglePrDelivery({ ...options, write: true });
    await rm(join(root, "openspec/specs/example/spec.md"));
    await expect(prepareSinglePrDelivery(options)).rejects.toThrow("delivery-spec-missing");
  }, 30_000);

  it("refuses to finalize an active head whose canonical specs already differ from the target", async () => {
    const root = await fixture();
    await expect(prepareSinglePrDelivery({ root, change: "example", repository: "owner/repo", sourcePr: 42, body: body(),
      specBaseSha: "a".repeat(40), date: "2026-09-15", toolRoot: resolve("node_modules/@fission-ai/openspec"),
      targetSpecs: new Map([["openspec/specs/example/spec.md", Buffer.from(spec(requirement("preserve other behavior")))]]) }))
      .rejects.toThrow("delivery-specs-diverged");
  });

  it("refuses incomplete work before changing the source tree", async () => {
    const root = await fixture({ incomplete: true });
    await expect(prepareSinglePrDelivery({ root, change: "example", repository: "owner/repo", sourcePr: 42, body: body(),
      specBaseSha: "a".repeat(40), date: "2026-09-15", toolRoot: resolve("node_modules/@fission-ai/openspec") }))
      .rejects.toThrow("tasks-incomplete");
    expect(await readFile(join(root, "openspec/changes/example/tasks.md"), "utf8")).toContain("[ ]");
  });

  it("refuses an incomplete PR-body Implementation checklist", async () => {
    const root = await fixture();
    const incompleteBody = body().replace("- [x] Implement the example behavior", "- [ ] Implement the example behavior");
    await expect(prepareSinglePrDelivery({ root, change: "example", repository: "owner/repo", sourcePr: 42, body: incompleteBody,
      specBaseSha: "a".repeat(40), date: "2026-09-15", toolRoot: resolve("node_modules/@fission-ai/openspec") }))
      .rejects.toThrow("implementation-progress-incomplete");
  });

  it("rejects the superseded phase-prefixed layout during local finalization", async () => {
    const root = await fixture();
    await expect(prepareSinglePrDelivery({ root, change: "example", repository: "owner/repo", sourcePr: 42,
      body: `> Phase: Implementation\n\n${body()}`, specBaseSha: "a".repeat(40), date: "2026-09-15",
      toolRoot: resolve("node_modules/@fission-ai/openspec") })).rejects.toThrow("acceptance-layout-phase");
  });

  // Intent: a story Infinitary publishes keeps only version and change in its Automation block, and finalization reads
  // the record from the tree instead of writing it into that story.
  it("finalizes from a story description and verifies it again, with no description to write back", async () => {
    const root = await fixture();
    const story = readFileSync("test/fixtures/story-description/published.md", "utf8")
      .replace('"change": "count\\-each\\-pinch\\-once"', '"change": "example"');
    const options = { root, change: "example", repository: "owner/repo", sourcePr: 42, body: story, specBaseSha: "a".repeat(40),
      date: "2026-09-15", toolRoot: resolve("node_modules/@fission-ai/openspec") };
    const archive = "openspec/changes/archive/2026-09-15-example/";
    const written = await prepareSinglePrDelivery({ ...options, write: true });
    expect(written).toMatchObject({ disposition: "finalized",
      implementation: { version: 3, change: "example", archive, acceptanceManifest: `${archive}acceptance.md` } });
    expect(written).not.toHaveProperty("body");
    expect(await prepareSinglePrDelivery(options)).toMatchObject({ disposition: "already-finalized", changes: [] });
  }, 30_000);

  // Intent: the Delivery check ran past its five-minute limit on a repository whose archive held over 1,600 files,
  // because the spec-base replay fetched every archived change, one GitHub read per file, though it uses only its own.
  it("replays an advanced spec base without reading other changes' archives", async () => {
    const root = await fixture();
    const earlier = "openspec/changes/archive/2026-08-01-introduce-example/";
    const archived = {
      [`${earlier}.openspec.yaml`]: "schema: spec-driven\ncreated: 2026-08-01\n",
      [`${earlier}proposal.md`]: proposal.replace("Improve example behavior.", "Introduce the example behavior."),
      [`${earlier}tasks.md`]: "## 1. Work\n\n- [x] 1.1 Introduce the example behavior.\n",
      [`${earlier}specs/example/spec.md`]: `## ADDED Requirements\n\n${requirement("preserve existing behavior")}`,
    };
    for (const [path, value] of Object.entries(archived)) {
      await mkdir(join(root, path, ".."), { recursive: true });
      await writeFile(join(root, path), value);
    }
    const toolRoot = resolve("node_modules/@fission-ai/openspec");
    const { implementation } = await prepareSinglePrDelivery({ root, change: "example", repository: "owner/repo", sourcePr: 42,
      body: body(), specBaseSha: "a".repeat(40), date: "2026-09-15", write: true, toolRoot });
    const head = await snapshotOpenSpec(await treeReader(root), "c".repeat(40));
    const read: string[] = [];
    const candidate = { entries: head.entries, blob: (path: string) => { read.push(path); return head.blob(path); } };
    const specPath = "openspec/specs/example/spec.md";
    const replay = (targetSpec: string) => replaySpecSnapshot({ candidate, specs: [specPath],
      target: { entries: new Map(), blob: async (path: string) => path === specPath ? Buffer.from(targetSpec) : null },
      body: body(), implementation, repository: "owner/repo", number: 42, targetSha: "b".repeat(40), toolRoot });

    // The target's spec is still the one the head was finalized against, so replay reproduces the head's spec.
    const finalized = await head.blob(specPath);
    expect((await replay(spec(requirement("preserve existing behavior")))).get(specPath)).toEqual(finalized);
    expect((await replay(spec(`${requirement("preserve existing behavior")}\n### Requirement: Other behavior\nThe system SHALL keep the other behavior.\n\n#### Scenario: Other\n- **WHEN** the other path runs\n- **THEN** it SHALL keep working\n`)))
      .get(specPath)).not.toEqual(finalized);
    expect(read.filter(path => path.startsWith(earlier))).toEqual([]);
  }, 60_000);
});
