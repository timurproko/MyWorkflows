import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { parseConditionalAcceptance } from "../scripts/openspec-delivery-policy.mjs";
import { archiveReaderFromGet, validateVersion3Candidate } from "../scripts/openspec-archive-github.mjs";
import { refreshReadyPullRequests } from "../scripts/ready-pull-request-refresh.mjs";
import { classifyFinalizationCandidate, reconcileFinalization } from "../scripts/openspec-finalization-publication.mjs";
import { reportResult } from "../scripts/publish-openspec-finalization.mjs";
import { deliverySummary } from "../scripts/delivery-status.mjs";
import { checkDelivery } from "../scripts/delivery-check.mjs";
import { ACTIVE_CLEAN, ACTIVE_CONFLICT, ACTIVE_HISTORY, ARCHIVE, CHANGE, CLEAN, CONFLICT, history, SPEC } from "./spec-base-history";

const execute = promisify(execFile);
const roots: string[] = [];
const toolRoot = resolve("node_modules/@fission-ai/openspec");
const requirement = (name: string, text: string) => `### Requirement: ${name}\nThe system SHALL ${text}.\n\n#### Scenario: ${name}\n- **WHEN** ${name.toLowerCase()} is evaluated\n- **THEN** it SHALL ${text}\n`;
const spec = (body: string) => `# example Specification\n\n## Purpose\n\nDefine an example capability with enough detail for finalization tests.\n\n## Requirements\n\n${body}`;
const proposal = `## Why\n\nImprove example behavior.\n\n## What Changes\n\n- Improve it.\n\n## Capabilities\n\n### New Capabilities\n\nNone.\n\n### Modified Capabilities\n\n- \`example\`: Improve behavior.\n\n## Impact\n\nFixture only.\n`;
const checks = { inspectMarkers: async () => null, inspectAttribution: async () => null, inspectAddresses: async () => null, inspectInstructions: async () => null };
const body = (metadata: unknown = { version: 3, change: "example" }) => `## Proposal\n\nDeliver the example behavior.\n\n## Implementation\n\n- [x] Implement the updated example behavior and its focused fixture evidence.\n- [x] Reconcile the detailed example tasks and delivery documentation.\n\n## Acceptance\n\n- Using the example preserves the updated observable behavior.\n\n## Automation\n\n<details>\n<summary>Used by CI to link this PR to its OpenSpec change</summary>\n\n\`\`\`openspec-implementation\n${JSON.stringify(metadata, null, 2)}\n\`\`\`\n\n</details>\n`;

async function git(cwd: string, args: string[]) {
  return (await execute("git", args, { cwd, timeout: 30_000, env: { ...process.env, GIT_CONFIG_GLOBAL: join(cwd, "..", "no-config"), GIT_CONFIG_NOSYSTEM: "1" } })).stdout.trim();
}

async function write(cwd: string, files: Record<string, string | null>) {
  for (const [path, value] of Object.entries(files)) {
    if (value === null) await rm(join(cwd, path), { force: true });
    else { await mkdir(join(cwd, path, ".."), { recursive: true }); await writeFile(join(cwd, path), value); }
  }
}

async function commit(cwd: string, message: string, files: Record<string, string | null> = {}) {
  await write(cwd, files);
  await git(cwd, ["add", "-A"]);
  await git(cwd, ["-c", "user.name=Developer", "-c", "user.email=dev@example.test", "commit", "--quiet", "--allow-empty", "-m", message]);
  return await git(cwd, ["rev-parse", "HEAD"]);
}

const example = {
  change: "example",
  base: {
    "openspec/config.yaml": "schema: spec-driven\n",
    "openspec/changes/archive/.gitkeep": "",
    "openspec/changes/archive/2026-01-01-first/design.md": "Historical first design.\n",
    "openspec/changes/archive/2026-01-02-second/design.md": "Historical second design.\n",
    "openspec/specs/example/spec.md": spec(requirement("Example behavior", "preserve existing behavior")),
    "src/app.txt": "base\n",
  } as Record<string, string>,
  feature: {
    "openspec/changes/example/.openspec.yaml": "schema: spec-driven\ncreated: 2026-09-15\n",
    "openspec/changes/example/proposal.md": proposal,
    "openspec/changes/example/design.md": "## Context\n\nFixture design.\n",
    "openspec/changes/example/tasks.md": "## 1. Work\n\n- [x] 1.1 Implement and verify example behavior.\n",
    "openspec/changes/example/specs/example/spec.md": `## MODIFIED Requirements\n\n${requirement("Example behavior", "preserve updated behavior")}`,
    "openspec/changes/example/implementation-evidence.md": "# Evidence\n\nFocused fixture passed.\n",
    "src/app.txt": "feature\n",
  } as Record<string, string>,
};

async function fixture({ change, base, feature } = example) {
  const root = await mkdtemp(join(tmpdir(), "a1-finalization-publication-"));
  roots.push(root);
  const remote = join(root, "remote.git"), seed = join(root, "seed");
  await mkdir(seed);
  await git(root, ["init", "--quiet", "--bare", remote]);
  await git(seed, ["init", "--quiet", "-b", "develop"]);
  await commit(seed, "Fixture base", base);
  await git(seed, ["remote", "add", "origin", remote]);
  await git(seed, ["push", "--quiet", "origin", "develop"]);
  await git(seed, ["checkout", "--quiet", "-b", "feature/example"]);
  await commit(seed, `feat: ${change}`, feature);
  await git(seed, ["push", "--quiet", "origin", "feature/example"]);
  const state = { body: body({ version: 3, change }), draft: false, state: "open", baseSha: null as string | null, bodyReads: [] as string[], readyCalls: 0 };
  const mutations: { path: string; method: string; body: { body: string } }[] = [];
  const reader = { repository: "owner/repo", prefix: "/repos/owner/repo",
    async get(path: string) {
      if (path.endsWith("/git/ref/heads/develop")) return { object: { sha: await git(root, ["--git-dir", remote, "rev-parse", "refs/heads/develop"]) } };
      if (path.endsWith("/pulls/7")) {
        state.bodyReads.push(state.body);
        return { number: 7, node_id: "PR_example", state: state.state, draft: state.draft, body: state.body,
          base: { ref: "develop", sha: state.baseSha ?? await git(root, ["--git-dir", remote, "rev-parse", "refs/heads/develop"]),
            repo: { full_name: "owner/repo" } },
          head: { ref: "feature/example", sha: await git(root, ["--git-dir", remote, "rev-parse", "refs/heads/feature/example"]), repo: { full_name: "owner/repo" } } };
      }
      throw new Error(`unexpected read ${path}`);
    } };
  const publisher = { repository: "owner/repo", actor: "archive-app[bot]", actorEmail: "1+archive-app[bot]@users.noreply.github.com", token: null,
    async mutate(path: string, method: string, value: { body: string }) { mutations.push({ path, method, body: value }); state.body = value.body; return { number: 7 }; },
    async ready(number: number, nodeId: string) {
      expect({ number, nodeId }).toEqual({ number: 7, nodeId: "PR_example" });
      state.readyCalls += 1;
      state.draft = false;
    } };
  const remoteHead = () => git(root, ["--git-dir", remote, "rev-parse", "refs/heads/feature/example"]);
  const remoteFile = async (path: string, ref: string | undefined = "refs/heads/feature/example") => await git(root, ["--git-dir", remote, "show", `${ref}:${path}`]);
  const reconcile = (overrides: Record<string, unknown> = {}) => reconcileFinalization({ reader, publisher, number: 7, toolRoot, remoteUrl: remote, date: "2026-09-16", ...overrides });
  const apiReader = () => archiveReaderFromGet("owner/repo", async path => {
    const base = (await reader.get(`${reader.prefix}/git/ref/heads/develop`)).object!.sha;
    const head = await remoteHead();
    const files = (await git(root, ["--git-dir", remote, "diff", "--name-status", "--no-renames", `${base}...${head}`])).split("\n").filter(Boolean)
      .map(line => { const [status, filename] = line.split("\t"); return { filename, status: status === "D" ? "removed" : status === "A" ? "added" : "modified" }; });
    if (path.endsWith("/pulls/7")) return { ...await reader.get(path), changed_files: files.length };
    if (path.includes("/pulls/7/files?")) return files;
    if (path.includes("/git/trees/")) {
      const sha = path.split("/git/trees/")[1]!.split("?")[0]!;
      const tree = (await git(root, ["--git-dir", remote, "ls-tree", "-r", sha])).split("\n").filter(Boolean).map(line => {
        const match = /^(\d+) (\w+) ([a-f0-9]{40})\t(.+)$/.exec(line)!;
        return { mode: match[1], type: match[2], sha: match[3], path: match[4] };
      });
      return { tree, truncated: false };
    }
    if (path.includes("/git/blobs/")) {
      const bytes = (await execute("git", ["--git-dir", remote, "cat-file", "blob", path.split("/git/blobs/")[1]!], { encoding: "buffer" })).stdout;
      return { encoding: "base64", content: bytes.toString("base64"), size: bytes.length };
    }
    if (path.includes("/compare/")) {
      const [from, to] = path.split("/compare/")[1]!.split("...");
      const merge = await git(root, ["--git-dir", remote, "merge-base", from!, to!]);
      return { status: from === to ? "identical" : merge === from ? "ahead" : "diverged", merge_base_commit: { sha: merge } };
    }
    return await reader.get(path);
  });
  return { root, remote, seed, state, mutations, reader, publisher, remoteHead, remoteFile, reconcile, apiReader };
}
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))); });

describe("trusted finalization publication", () => {
  it("rejects two carried changes with the same scope diagnostic as local preflight", async () => {
    const f = await fixture();
    f.state.draft = true;
    await commit(f.seed, "second plan", { "openspec/changes/second/proposal.md": "Second plan.\n" });
    await git(f.seed, ["push", "--quiet", "origin", "feature/example"]);
    const before = await f.remoteHead();
    await expect(f.reconcile()).resolves.toMatchObject({ disposition: "blocked", reason: "draft-delivery-change-count",
      detail: expect.stringContaining("Exactly one active OpenSpec change per pull request is allowed; found 2: example, second") });
    expect(await f.remoteHead()).toBe(before);
    expect(f.state.readyCalls).toBe(0);
  }, 120_000);

  it("promotes and finalizes one active change alongside archive edits and validates the archive-only final diff", async () => {
    const f = await fixture();
    f.state.draft = true;
    await commit(f.seed, "correct historical designs", {
      "openspec/changes/archive/2026-01-01-first/design.md": "Corrected first design.\n",
      "openspec/changes/archive/2026-01-02-second/design.md": "Corrected second design.\n",
    });
    await git(f.seed, ["push", "--quiet", "origin", "feature/example"]);
    await expect(f.reconcile()).resolves.toMatchObject({ disposition: "promoted" });
    await expect(f.reconcile()).resolves.toMatchObject({ disposition: "finalized" });
    await expect(validateVersion3Candidate(f.apiReader(), 7)).resolves.toMatchObject({ disposition: "ready-for-maintainer-integration" });
    await expect(f.reconcile()).resolves.toMatchObject({ disposition: "already-finalized" });
    expect(await f.remoteFile("openspec/changes/archive/2026-01-01-first/design.md")).toBe("Corrected first design.");
    expect(await f.remoteFile("openspec/changes/archive/2026-01-02-second/design.md")).toBe("Corrected second design.");
    expect(f.state.body).toBe(body());
    expect(f.mutations).toEqual([]);
  }, 120_000);

  it("promotes archive-only edits without an Automation association or finalization", async () => {
    const f = await fixture();
    f.state.draft = true;
    f.state.body = body().split("## Automation")[0]!;
    await rm(join(f.seed, "openspec/changes/example"), { recursive: true });
    await commit(f.seed, "archive wording only", {
      "src/app.txt": "base\n",
      "openspec/changes/archive/2026-01-01-first/design.md": "Corrected first design.\n",
      "openspec/changes/archive/2026-01-02-second/design.md": "Corrected second design.\n",
    });
    await git(f.seed, ["push", "--quiet", "origin", "feature/example"]);
    const before = await f.remoteHead();
    await expect(f.reconcile({ reader: f.apiReader() })).resolves.toMatchObject({ disposition: "promoted" });
    await expect(f.reconcile({ reader: f.apiReader() })).resolves.toMatchObject({ disposition: "skipped", reason: "unassociated" });
    expect(await f.remoteHead()).toBe(before);
    expect(f.state.readyCalls).toBe(1);
    expect(f.mutations).toEqual([]);
  }, 60_000);

  it.each([".openspec.yaml", "proposal.md", "design.md", "tasks.md", "specs/example/spec.md"])("keeps a completed draft missing %s green without writes", async missing => {
    const f = await fixture();
    f.state.draft = true;
    await commit(f.seed, "unfinished planning", { [`openspec/changes/example/${missing}`]: null });
    await git(f.seed, ["push", "--quiet", "origin", "feature/example"]);
    const before = await f.remoteHead();
    const result = await f.reconcile();
    expect(result).toMatchObject({ disposition: "blocked", reason: "draft-artifacts-incomplete",
      missingArtifacts: [`openspec/changes/example/${missing.startsWith("specs/") ? "specs/**/spec.md" : missing}`] });
    const lines: string[] = [];
    expect(reportResult(result, line => lines.push(line))).toBe(0);
    expect(lines.join("\n")).not.toContain("::error");
    expect(deliverySummary(7, result)).toContain("planning files are still missing:");
    expect(await f.remoteHead()).toBe(before);
    expect(f.state).toMatchObject({ draft: true, readyCalls: 0 });
    expect(f.mutations).toEqual([]);
  }, 120_000);

  it("preserves pinned validator diagnostics when a completed draft has an overlong introduction", async () => {
    const f = await fixture();
    f.state.draft = true;
    await commit(f.seed, "overlong introduction", {
      "openspec/changes/example/specs/example/spec.md": `## MODIFIED Requirements\n\n${requirement("Example behavior", "preserve updated behavior " + "with additional detail ".repeat(26))}`,
    });
    await git(f.seed, ["push", "--quiet", "origin", "feature/example"]);
    await expect(f.reconcile()).resolves.toMatchObject({ disposition: "blocked", reason: "draft-openspec-operation",
      detail: expect.stringContaining("Requirement text is very long (>500 characters)") });
    expect(f.state.readyCalls).toBe(0);
  }, 120_000);

  it("blocks a ready active head missing metadata without pushing a bogus archive", async () => {
    const f = await fixture();
    await commit(f.seed, "omit metadata", { "openspec/changes/example/.openspec.yaml": null });
    await git(f.seed, ["push", "--quiet", "origin", "feature/example"]);
    const before = await f.remoteHead();
    await expect(f.reconcile()).rejects.toMatchObject({ archiveCode: "planning-artifacts-incomplete",
      archiveDetail: "openspec/changes/example/.openspec.yaml" });
    expect(await f.remoteHead()).toBe(before);
    expect(f.state.readyCalls).toBe(0);
    expect(f.mutations).toEqual([]);
  }, 120_000);

  it("fails actionable refusals and succeeds expected waiting without an error annotation", () => {
    const lines: string[] = [];
    expect(reportResult({ disposition: "blocked", reason: "draft-acceptance-checklist-item", head: null, commits: [] }, line => lines.push(line))).toBe(1);
    expect(lines.at(-1)).toContain("::error title=OpenSpec finalization::PR stays draft (draft-acceptance-checklist-item): Repair Acceptance");
    for (const disposition of ["skipped", "retry", "promoted"] as const) {
      const quiet: string[] = [];
      expect(reportResult({ disposition, ...(disposition === "promoted" ? {} : { reason: "draft-implementation-progress-incomplete",
        progress: { source: "Implementation", open: 1, total: 2 } }), head: null, commits: [] }, line => quiet.push(line))).toBe(0);
      expect(quiet.join("\n")).not.toContain("::error");
    }
  });

  it("promotes one exact complete draft, then finalizes only on the ready event", async () => {
    const f = await fixture();
    f.state.draft = true;
    const before = await f.remoteHead();
    await expect(f.reconcile()).resolves.toMatchObject({ disposition: "promoted", head: before, promoted: true });
    expect(f.state).toMatchObject({ draft: false, readyCalls: 1 });
    expect(await f.remoteHead()).toBe(before);
    expect(f.mutations).toHaveLength(0);

    await expect(f.reconcile()).resolves.toMatchObject({ disposition: "finalized" });
    expect(await f.remoteHead()).not.toBe(before);
    expect(f.state.readyCalls).toBe(1);
  }, 120_000);

  it("promotes a current completed draft despite a stale PR base SHA", async () => {
    const f = await fixture();
    f.state.draft = true;
    f.state.baseSha = (await f.reader.get(`${f.reader.prefix}/git/ref/heads/develop`)).object!.sha;
    await git(f.seed, ["checkout", "--quiet", "develop"]);
    const target = await commit(f.seed, "feat: advance target", { "src/other.txt": "other\n" });
    await git(f.seed, ["push", "--quiet", "origin", "develop"]);
    await git(f.seed, ["checkout", "--quiet", "feature/example"]);
    await git(f.seed, ["-c", "user.name=Developer", "-c", "user.email=dev@example.test", "merge", "--quiet", "--no-edit", target]);
    await git(f.seed, ["push", "--quiet", "origin", "feature/example"]);
    const before = await f.remoteHead();
    expect(f.state.baseSha).not.toBe(target);

    await expect(f.reconcile()).resolves.toMatchObject({ disposition: "promoted", head: before, commits: [] });
    expect(f.state).toMatchObject({ draft: false, readyCalls: 1 });
    expect(await f.remoteHead()).toBe(before);
    expect(f.mutations).toHaveLength(0);
  }, 120_000);

  it("promotes a completed draft behind an independent develop advance without rewriting its head", async () => {
    const f = await fixture();
    f.state.draft = true;
    f.state.baseSha = (await f.reader.get(`${f.reader.prefix}/git/ref/heads/develop`)).object!.sha;
    const before = await f.remoteHead();
    await git(f.seed, ["checkout", "--quiet", "develop"]);
    await commit(f.seed, "feat: advance target", { "src/other.txt": "other\n" });
    await git(f.seed, ["push", "--quiet", "origin", "develop"]);

    await expect(f.reconcile()).resolves.toMatchObject({ disposition: "promoted", commits: [] });
    expect(f.state).toMatchObject({ draft: false, readyCalls: 1 });
    expect(await f.remoteHead()).toBe(before);
    expect(f.mutations).toHaveLength(0);
  }, 120_000);

  it("refuses promotion when develop moves after inspection while PR metadata stays unchanged", async () => {
    const f = await fixture();
    f.state.draft = true;
    f.state.baseSha = (await f.reader.get(`${f.reader.prefix}/git/ref/heads/develop`)).object!.sha;
    const before = await f.remoteHead();
    const reader = { ...f.reader, async get(path: string) {
      if (path.endsWith("/pulls/7") && f.state.bodyReads.length === 1) {
        await git(f.seed, ["checkout", "--quiet", "develop"]);
        await commit(f.seed, "feat: race target", { "src/other.txt": "other\n" });
        await git(f.seed, ["push", "--quiet", "origin", "develop"]);
      }
      return await f.reader.get(path);
    } };

    await expect(f.reconcile({ reader })).resolves.toMatchObject({ disposition: "retry", reason: "draft-target-changed", commits: [] });
    expect(f.state).toMatchObject({ draft: true, readyCalls: 0 });
    expect(await f.remoteHead()).toBe(before);
    expect(f.mutations).toHaveLength(0);
  }, 120_000);

  it("promotes a finalized head returned to draft without rewriting it, and refuses a draft whose tree lost that form", async () => {
    const f = await fixture();
    const finalized = await f.reconcile();
    expect(finalized.disposition).toBe("finalized");
    f.state.draft = true;
    await expect(f.reconcile()).resolves.toMatchObject({ disposition: "promoted", head: finalized.pushedHead, promoted: true });
    expect(f.state).toMatchObject({ draft: false, readyCalls: 1 });
    expect(await f.remoteHead()).toBe(finalized.pushedHead);
    expect(f.mutations).toEqual([]);
    await expect(f.reconcile()).resolves.toMatchObject({ disposition: "already-finalized", commits: [] });

    // Invariant: a head whose tree holds the archived change and the active change again is not promoted unchecked.
    await git(f.seed, ["pull", "--quiet", "origin", "feature/example"]);
    await commit(f.seed, "docs: reopen example", { "openspec/changes/example/notes.md": "reopened\n" });
    await git(f.seed, ["push", "--quiet", "origin", "feature/example"]);
    f.state.draft = true;
    await expect(f.reconcile()).resolves.toMatchObject({ disposition: "blocked", reason: "draft-finalization-redraft-form" });
    expect(f.state.readyCalls).toBe(1);
  }, 180_000);

  it("leaves incomplete, refused, legacy, and raced draft snapshots unchanged with classified reporting", async () => {
    const incomplete = await fixture();
    incomplete.state.draft = true;
    incomplete.state.body = incomplete.state.body.replace("- [x] Implement the updated", "- [ ] Implement the updated");
    await expect(incomplete.reconcile()).resolves.toMatchObject({
      disposition: "skipped", reason: "draft-implementation-progress-incomplete",
    });
    expect(incomplete.state).toMatchObject({ draft: true, readyCalls: 0 });

    const legacy = await fixture();
    legacy.state.draft = true;
    legacy.state.body = legacy.state.body.replace(/- \[x\] Implement[^\n]+\n- \[x\] Reconcile[^\n]+/u, "- Implement the example behavior.");
    await expect(legacy.reconcile()).resolves.toMatchObject({
      disposition: "blocked", reason: "draft-implementation-progress-legacy-draft",
    });
    expect(legacy.state).toMatchObject({ draft: true, readyCalls: 0 });

    const placeholder = await fixture();
    placeholder.state.draft = true;
    placeholder.state.body = placeholder.state.body.replace("- Using the example preserves", "- Using <example> preserves");
    await expect(placeholder.reconcile()).resolves.toMatchObject({
      disposition: "blocked", reason: "draft-acceptance-checklist-item",
    });
    expect(placeholder.state).toMatchObject({ draft: true, readyCalls: 0 });

    const validation = await fixture();
    validation.state.draft = true;
    validation.state.body = validation.state.body.replace(/- \[x\] Reconcile[^\n]+/u, "- [x] Manually validate the example behavior in the development shell.");
    await expect(validation.reconcile()).resolves.toMatchObject({
      disposition: "blocked", reason: "draft-implementation-progress-validation",
    });
    expect(validation.state).toMatchObject({ draft: true, readyCalls: 0 });

    const unfinishedPlaceholder = await fixture();
    unfinishedPlaceholder.state.draft = true;
    unfinishedPlaceholder.state.body = placeholder.state.body.replace("- [x] Implement the updated", "- [ ] Implement the updated");
    await expect(unfinishedPlaceholder.reconcile()).resolves.toMatchObject({
      disposition: "skipped", reason: "draft-implementation-progress-incomplete",
    });

    const tasks = await fixture();
    tasks.state.draft = true;
    await commit(tasks.seed, "chore: reopen task", { "openspec/changes/example/tasks.md": `## 1. Work\n\n${Array.from({ length: 6 }, (_, index) =>
      `- [${index < 3 ? "x" : " "}] 1.${index + 1} Implement example behavior.`).join("\n")}\n` });
    await git(tasks.seed, ["push", "--quiet", "origin", "feature/example"]);
    const taskHead = await tasks.remoteHead();
    const taskResult = await tasks.reconcile();
    expect(taskResult).toMatchObject({ disposition: "blocked", reason: "draft-tasks-incomplete",
      progress: { source: "OpenSpec tasks", open: 3, total: 6 } });
    expect(reportResult(taskResult, () => {})).toBe(0);
    expect(deliverySummary(7, taskResult)).toContain("PR stays draft: 3 of 6 outcomes are open (OpenSpec tasks).");
    expect(tasks.state).toMatchObject({ draft: true, readyCalls: 0 });
    expect(await tasks.remoteHead()).toBe(taskHead);
    expect(tasks.mutations).toEqual([]);

    const raced = await fixture();
    raced.state.draft = true;
    const reader = { ...raced.reader, async get(path: string) {
      if (path.endsWith("/pulls/7") && raced.state.bodyReads.length === 1) raced.state.body = `${raced.state.body}\n`;
      return await raced.reader.get(path);
    } };
    await expect(raced.reconcile({ reader })).resolves.toMatchObject({
      disposition: "retry", reason: "draft-changed-before-ready",
    });
    expect(raced.state).toMatchObject({ draft: true, readyCalls: 0 });
  }, 120_000);

  // Intent: finalization records itself in the branch and never edits the pull request description.
  it("finalizes an active ready head without writing its description, and is a no-op on its own output", async () => {
    const f = await fixture();
    const before = await f.remoteHead();
    const result = await f.reconcile();
    expect(result.disposition).toBe("finalized");
    expect(result.commits.map(commit => commit.kind)).toEqual(["finalize"]);
    expect(result.head).toBe(before);
    expect(await f.remoteHead()).toBe(result.pushedHead);
    expect(await git(f.root, ["--git-dir", f.remote, "log", "-1", "--format=%an <%ae> %s", result.pushedHead!]))
      .toBe("archive-app[bot] <1+archive-app[bot]@users.noreply.github.com> docs(openspec): finalize example");
    const archive = "openspec/changes/archive/2026-09-16-example/";
    expect((await git(f.root, ["--git-dir", f.remote, "diff", "--name-only", before, result.pushedHead!])).split("\n").every(path => path.startsWith("openspec/"))).toBe(true);
    expect(await f.remoteFile("openspec/specs/example/spec.md")).toContain("preserve updated behavior");
    expect(result.archive).toBe(archive);
    expect(f.mutations).toEqual([]);
    expect(f.state.body).toBe(body());
    expect(parseConditionalAcceptance(await f.remoteFile(`${archive}acceptance.md`)).sourcePr).toBe(7);

    const repeated = await f.reconcile();
    expect(repeated).toMatchObject({ disposition: "already-finalized", commits: [] });
    expect(await f.remoteHead()).toBe(result.pushedHead);
    expect(f.mutations).toEqual([]);
  }, 90_000);

  // Intent: a story Infinitary publishes is never edited and needs no republishing to pass the Delivery check.
  it("finalizes a ready head whose description Infinitary published as a story without editing it", async () => {
    const f = await fixture();
    const story = readFileSync("test/fixtures/story-description/published.md", "utf8")
      .replace('"change": "count\\-each\\-pinch\\-once"', '"change": "example"');
    f.state.body = story;
    const result = await f.reconcile();
    expect(result).toMatchObject({ disposition: "finalized" });
    expect(f.mutations).toEqual([]);
    expect(f.state.body).toBe(story);
    await expect(validateVersion3Candidate(f.apiReader(), 7)).resolves.toMatchObject({ disposition: "ready-for-maintainer-integration" });
    await expect(checkDelivery({ reader: f.apiReader(), number: 7, expectedHead: result.pushedHead!, ...checks }))
      .resolves.toEqual({ outcome: "pass", reason: "finalized" });
    await expect(f.reconcile()).resolves.toMatchObject({ disposition: "already-finalized", commits: [] });
    expect(f.mutations).toEqual([]);
  }, 90_000);

  // Intent: pull requests whose description already holds the old record, whole or in part, keep passing.
  it("passes the Delivery check on a story republished from an older copy, without writing the record back", async () => {
    // Infinitary republished a finalized story from its author's saved copy: `archive` survived, while
    // `acceptanceManifest` and `finalizedHead` were lost. The branch still holds the whole record.
    const f = await fixture();
    const asExample = (text: string) => text.replaceAll("count\\-each\\-pinch\\-once", "example").replaceAll("2026\\-12\\-18", "2026\\-09\\-16");
    f.state.body = asExample(readFileSync("test/fixtures/story-description/published.md", "utf8"));
    const first = await f.reconcile();
    const republished = asExample(readFileSync("test/fixtures/story-description/republished.md", "utf8"));
    f.state.body = republished;
    await expect(f.reconcile()).resolves.toMatchObject({ disposition: "already-finalized", pushedHead: first.pushedHead, commits: [] });
    expect(await f.remoteHead()).toBe(first.pushedHead);
    expect(f.state.body).toBe(republished);
    expect(f.mutations).toEqual([]);
    await expect(checkDelivery({ reader: f.apiReader(), number: 7, expectedHead: first.pushedHead!, ...checks }))
      .resolves.toEqual({ outcome: "pass", reason: "finalized" });
  }, 90_000);

  // Intent: pull requests whose description already holds the old record keep passing.
  it.each([false, true])("leaves a description that holds the old record (finalized head recorded=%s) as it is, and keeps it passing", async recordsHead => {
    const f = await fixture();
    const first = await f.reconcile();
    const archive = "openspec/changes/archive/2026-09-16-example/";
    f.state.body = body({ version: 3, change: "example", archive, acceptanceManifest: `${archive}acceptance.md`,
      ...(recordsHead ? { finalizedHead: first.pushedHead } : {}) });
    const recorded = f.state.body;
    await expect(f.reconcile()).resolves.toMatchObject({ disposition: "already-finalized", pushedHead: first.pushedHead, commits: [] });
    expect(await f.remoteHead()).toBe(first.pushedHead);
    expect(f.state.body).toBe(recorded);
    expect(f.mutations).toEqual([]);
    await expect(checkDelivery({ reader: f.apiReader(), number: 7, expectedHead: first.pushedHead!, ...checks }))
      .resolves.toEqual({ outcome: "pass", reason: "finalized" });
  }, 90_000);

  it("re-finalizes in place after a developer edits the archived tasks", async () => {
    const f = await fixture();
    const first = await f.reconcile();
    await git(f.seed, ["pull", "--quiet", "origin", "feature/example"]);
    const archive = "openspec/changes/archive/2026-09-16-example/";
    const tasks = `${await readFile(join(f.seed, archive, "tasks.md"), "utf8")}- [x] 1.2 Repair the example after validation.\n`;
    await commit(f.seed, "fix: repair example", { [`${archive}tasks.md`]: tasks, "src/app.txt": "repaired\n" });
    await git(f.seed, ["push", "--quiet", "origin", "feature/example"]);
    const result = await f.reconcile();
    expect(result.disposition).toBe("refinalized");
    expect(result.commits.map(commit => commit.kind)).toEqual(["refinalize"]);
    expect(result.archive).toBe(archive);
    expect(f.mutations).toEqual([]);
    expect(await f.remoteFile(`${archive}tasks.md`)).toContain("1.2");
    expect(parseConditionalAcceptance(await f.remoteFile(`${archive}acceptance.md`)).tasksDigest)
      .not.toBe(parseConditionalAcceptance(await f.remoteFile(`${archive}acceptance.md`, first.pushedHead)).tasksDigest);
    expect(await f.remoteFile("src/app.txt")).toBe("repaired");
  }, 90_000);

  it.each([[true, false], [false, false], [true, true]])(
    "refinalizes developer heads that already include independent target specs (evidence changed=%s, target advanced again=%s)", async (evidenceChanged, advanceAgain) => {
    const f = await fixture();
    const first = await f.reconcile();
    const archive = "openspec/changes/archive/2026-09-16-example/";
    const originalManifest = parseConditionalAcceptance(await f.remoteFile(`${archive}acceptance.md`));
    await git(f.seed, ["checkout", "--quiet", "develop"]);
    const target = await commit(f.seed, "docs: independent capability", {
      "openspec/specs/other/spec.md": spec(requirement("Other behavior", "retain independent behavior")),
    });
    await git(f.seed, ["push", "--quiet", "origin", "develop"]);
    await git(f.seed, ["checkout", "--quiet", "feature/example"]);
    await git(f.seed, ["pull", "--quiet", "origin", "feature/example"]);
    await git(f.seed, ["-c", "user.name=Developer", "-c", "user.email=dev@example.test", "merge", "--quiet", "--no-edit", target]);
    if (evidenceChanged) await commit(f.seed, "docs: renew validation evidence", {
      [`${archive}implementation-evidence.md`]: "# Evidence\n\nRenewed focused validation passed after independent integration.\n",
    });
    await git(f.seed, ["push", "--quiet", "origin", "feature/example"]);
    const developerHead = await f.remoteHead();
    if (advanceAgain) {
      await git(f.seed, ["checkout", "--quiet", "develop"]);
      await commit(f.seed, "docs: another independent capability", {
        "openspec/specs/later/spec.md": spec(requirement("Later behavior", "retain later independent behavior")),
      });
      await git(f.seed, ["push", "--quiet", "origin", "develop"]);
    }
    expect(developerHead).not.toBe(first.pushedHead);
    // The merged developer head is checked on its own tree: unchanged evidence passes as it is, renewed evidence needs refinalizing.
    if (evidenceChanged) await expect(validateVersion3Candidate(f.apiReader(), 7)).rejects.toThrow("delivery-content-drift");
    else await expect(validateVersion3Candidate(f.apiReader(), 7)).resolves.toMatchObject({ disposition: "ready-for-maintainer-integration" });

    const result = await f.reconcile();
    expect(result).toMatchObject({ disposition: evidenceChanged ? "refinalized" : "already-finalized", head: developerHead });
    expect(result.commits.map(commit => commit.kind)).toEqual(evidenceChanged ? ["refinalize"] : []);
    expect(await git(f.root, ["--git-dir", f.remote, "rev-parse", `${result.pushedHead}:openspec/specs/other/spec.md`]))
      .toBe(await git(f.root, ["--git-dir", f.remote, "rev-parse", `${target}:openspec/specs/other/spec.md`]));
    expect(f.mutations).toEqual([]);
    const updatedManifest = parseConditionalAcceptance(await f.remoteFile(`${archive}acceptance.md`));
    expect(updatedManifest.specBaseSha).toBe(evidenceChanged ? target : originalManifest.specBaseSha);
    if (evidenceChanged) {
      expect(updatedManifest.evidenceDigest).not.toBe(originalManifest.evidenceDigest);
      const written = (await git(f.root, ["--git-dir", f.remote, "diff", "--name-only", developerHead, result.pushedHead!])).split("\n");
      expect(written).toEqual([`${archive}acceptance.md`]);
      expect(await f.remoteFile(`${archive}implementation-evidence.md`)).toContain("Renewed focused validation");
    } else {
      expect(result.pushedHead).toBe(developerHead);
      expect(updatedManifest).toEqual(originalManifest);
    }
    await expect(validateVersion3Candidate(f.apiReader(), 7)).resolves.toMatchObject({ disposition: "ready-for-maintainer-integration" });
    await expect(f.reconcile()).resolves.toMatchObject({ disposition: "already-finalized", commits: [] });
    expect(await f.remoteHead()).toBe(result.pushedHead);
    expect(f.mutations).toEqual([]);
  }, 120_000);

  it.each(["src/independent.txt", "openspec/specs/other/spec.md", "openspec/config.yaml"])("preserves exact finalized heads, metadata and gates after independent %s merges", async path => {
    const f = await fixture();
    const first = await f.reconcile();
    const originalBody = f.state.body;
    // GitHub can retain the historical PR base after the canonical ref advances.
    f.state.baseSha = (await f.reader.get(`${f.reader.prefix}/git/ref/heads/develop`)).object!.sha;
    await git(f.seed, ["checkout", "--quiet", "develop"]);
    const target = await commit(f.seed, "feat: independent", { [path]: path === "openspec/config.yaml" ? "schema: spec-driven\n# independent comment\n" : "independent\n" });
    await git(f.seed, ["push", "--quiet", "origin", "develop"]);
    await expect(f.reconcile()).resolves.toMatchObject({ disposition: "already-finalized", commits: [] });
    expect(await f.remoteHead()).toBe(first.pushedHead);
    expect(f.state.body).toBe(originalBody);
    expect(f.state.baseSha).not.toBe(target);
    const manifest = await f.remoteFile("openspec/changes/archive/2026-09-16-example/acceptance.md");
    await expect(validateVersion3Candidate(f.apiReader(), 7)).resolves.toMatchObject({
      disposition: "ready-for-maintainer-integration", targetSha: target,
      pull: { base: { sha: f.state.baseSha }, head: { sha: first.pushedHead } },
    });
    expect(await f.remoteFile("openspec/changes/archive/2026-09-16-example/acceptance.md")).toBe(manifest);
    let reconciles = 0;
    const results = await refreshReadyPullRequests({ repository: "owner/repo", reconcileLinked: async () => { reconciles++; throw new Error("unexpected repair"); },
      request: async url => ({ status: 200, body: url.includes("/pulls?state=open") ? [{ number: 7 }]
        : url.includes("/rules/branches/") ? [] : url.includes("?per_page=1") ? { behind_by: 1 }
        : { ...await f.apiReader().get(url), ...(url.endsWith("/pulls/7") ? { mergeable: true } : {}) } }) });
    expect(results[0]).toMatchObject({ disposition: "skipped", headSha: first.pushedHead });
    expect(reconciles).toBe(0);
    expect(f.mutations).toEqual([]);
  }, 120_000);

  it.each(["malformed", "moved"])("refuses a %s canonical target despite an unchanged historical PR base", async mode => {
    const f = await fixture();
    const first = await f.reconcile();
    f.state.baseSha = (await f.reader.get(`${f.reader.prefix}/git/ref/heads/develop`)).object!.sha;
    await git(f.seed, ["checkout", "--quiet", "develop"]);
    const target = await commit(f.seed, "feat: independent target", { "src/other.txt": "independent\n" });
    await git(f.seed, ["push", "--quiet", "origin", "develop"]);
    const originalBody = f.state.body;
    const api = f.apiReader();
    let targetReads = 0;
    const trees: string[] = [];
    const reader = { ...api, async get(path: string) {
      if (path.endsWith("/git/ref/heads/develop")) {
        targetReads++;
        if (mode === "malformed") return { object: { sha: "not-a-sha" } };
        if (targetReads === 2) return { object: { sha: "f".repeat(40) } };
      }
      if (path.includes("/git/trees/")) trees.push(path);
      return await api.get(path);
    } };
    await expect(validateVersion3Candidate(reader, 7)).rejects.toThrow(mode === "malformed" ? "delivery-target-identity" : "delivery-target-stale");
    expect(targetReads).toBe(mode === "malformed" ? 1 : 2);
    if (mode === "moved") expect(trees.some(path => path.includes(target))).toBe(true);
    // The head's own tree says whether it is finalized; a malformed target's tree is never read.
    else expect(trees.every(path => path.includes(first.pushedHead!))).toBe(true);
    expect(await f.remoteHead()).toBe(first.pushedHead);
    expect(f.state.body).toBe(originalBody);
    expect(f.mutations).toEqual([]);
  }, 120_000);

  it("replays changed inputs without rewriting identical finalized output", async () => {
    const f = await fixture();
    const first = await f.reconcile();
    const canonical = await f.remoteFile("openspec/specs/example/spec.md");
    const originalBody = f.state.body;
    await git(f.seed, ["checkout", "--quiet", "develop"]);
    await commit(f.seed, "docs: independently deliver same spec", { "openspec/specs/example/spec.md": `${canonical}\n`,
      "openspec/specs/other/spec.md": "independent\n" });
    await git(f.seed, ["push", "--quiet", "origin", "develop"]);
    await expect(f.reconcile()).resolves.toMatchObject({ disposition: "already-finalized", commits: [] });
    expect(await f.remoteHead()).toBe(first.pushedHead);
    expect(f.state.body).toBe(originalBody);
    await expect(validateVersion3Candidate(f.apiReader(), 7)).resolves.toMatchObject({ disposition: "ready-for-maintainer-integration" });
  }, 120_000);

  it.each([true, false])("retires a ready fetch race only with a proven replacement head (advanced=%s)", async advanced => {
    const f = await fixture();
    const before = await f.remoteHead();
    let replacement = before;
    const gitImpl = async (command: string, args: string[], options: any) => {
      if (args[0] === "fetch" && advanced) {
        replacement = await commit(f.seed, "author advances during inspection", { "src/new.txt": "new\n" });
        await git(f.seed, ["push", "--quiet", "origin", "feature/example"]);
      }
      if (!advanced && args[0] === "rev-parse" && args[1] === "refs/remotes/origin/candidate") return { stdout: "f".repeat(40) };
      return await execute(command, args, options);
    };
    if (advanced) {
      const result = await f.reconcile({ gitImpl });
      expect(result).toMatchObject({ disposition: "retry", reason: "head-changed-before-inspection", commits: [] });
      expect(reportResult(result, () => {})).toBe(0);
    } else await expect(f.reconcile({ gitImpl })).rejects.toMatchObject({ archiveCode: "finalization-head-changed" });
    expect(await f.remoteHead()).toBe(replacement);
    expect(f.mutations).toEqual([]);
    expect(f.state.readyCalls).toBe(0);
  }, 120_000);

  it("defers a ready publication when the target moves before pushing", async () => {
    const f = await fixture();
    const head = await f.remoteHead();
    let reads = 0;
    const reader = { ...f.reader, async get(path: string) {
      if (path.endsWith("/git/ref/heads/develop") && ++reads === 2) {
        await git(f.seed, ["checkout", "--quiet", "develop"]);
        await commit(f.seed, "feat: raced target", { "src/independent.txt": "new\n" });
        await git(f.seed, ["push", "--quiet", "origin", "develop"]);
      }
      return await f.reader.get(path);
    } };
    await expect(f.reconcile({ reader })).resolves.toMatchObject({ disposition: "retry", reason: "target-changed-before-push", pushedHead: head });
    expect(await f.remoteHead()).toBe(head);
    expect(f.mutations).toHaveLength(0);
  }, 120_000);

  it("finalizes a ready active head without merging an independent target",  async () => {
    const f = await fixture();
    await git(f.seed, ["checkout", "--quiet", "develop"]);
    await commit(f.seed, "feat: independent", { "openspec/specs/other/spec.md": "other\n" });
    await git(f.seed, ["push", "--quiet", "origin", "develop"]);
    const result = await f.reconcile();
    expect(result.commits.map(commit => commit.kind)).toEqual(["finalize"]);
    await expect(validateVersion3Candidate(f.apiReader(), 7)).resolves.toMatchObject({ disposition: "ready-for-maintainer-integration" });
  }, 120_000);

  it("stops rather than blessing a malformed manifest on a new head", async () => {
    const f = await fixture();
    await f.reconcile();
    await git(f.seed, ["pull", "--quiet", "origin", "feature/example"]);
    await commit(f.seed, "docs: corrupt manifest", { "openspec/changes/archive/2026-09-16-example/acceptance.md": "malformed" });
    await git(f.seed, ["push", "--quiet", "origin", "feature/example"]);
    const head = await f.remoteHead();
    await expect(f.reconcile()).rejects.toThrow();
    expect(await f.remoteHead()).toBe(head);
    expect(f.mutations).toEqual([]);
  }, 120_000);

  it("restores, merges develop, and re-finalizes a finalized head that fell behind",  async () => {
    const f = await fixture();
    await f.reconcile();
    f.state.baseSha = (await f.reader.get(`${f.reader.prefix}/git/ref/heads/develop`)).object!.sha;
    await git(f.seed, ["checkout", "--quiet", "develop"]);
    const advanced = await commit(f.seed, "docs: other requirement", {
      "openspec/specs/example/spec.md": spec(`${requirement("Example behavior", "preserve existing behavior")}\n${requirement("Other behavior", "keep the other behavior")}`),
      "src/other.txt": "other\n",
    });
    await git(f.seed, ["push", "--quiet", "origin", "develop"]);
    await expect(validateVersion3Candidate(f.apiReader(), 7)).rejects.toThrow("delivery-spec-base-invalidated");
    let repairs = 0;
    const sweep = await refreshReadyPullRequests({ repository: "owner/repo", reconcileLinked: async () => { repairs++; return await f.reconcile(); },
      request: async url => ({ status: 200, body: url.includes("/pulls?state=open") ? [{ number: 7 }]
        : url.includes("/rules/branches/") ? [] : url.includes("?per_page=1") ? { behind_by: 1 }
        : { ...await f.apiReader().get(url), ...(url.endsWith("/pulls/7") ? { mergeable: true } : {}) } }) });
    expect(sweep[0]).toMatchObject({ disposition: "refinalized" });
    expect(repairs).toBe(1);
    const result = { disposition: sweep[0]!.disposition, commits: (await git(f.root, ["--git-dir", f.remote, "log", "-3", "--format=%H", "refs/heads/feature/example"])).split("\n").reverse().map(sha => ({ sha })) };
    expect(result.disposition).toBe("refinalized");
    const archive = "openspec/changes/archive/2026-09-16-example/";
    const synchronized = await f.remoteFile("openspec/specs/example/spec.md");
    expect(synchronized).toContain("preserve updated behavior");
    expect(synchronized).toContain("Other behavior");
    expect(parseConditionalAcceptance(await f.remoteFile(`${archive}acceptance.md`)).specBaseSha).toBe(advanced);
    expect(await f.remoteFile("src/other.txt")).toBe("other");
    expect(await git(f.root, ["--git-dir", f.remote, "rev-list", "--parents", "-n", "1", result.commits[1]!.sha])).toContain(advanced);
    expect(await f.reconcile()).toMatchObject({ disposition: "already-finalized" });
  }, 120_000);

  it("stops on a merge conflict outside OpenSpec without pushing", async () => {
    const f = await fixture();
    await git(f.seed, ["checkout", "--quiet", "develop"]);
    await commit(f.seed, "feat: conflicting", { "src/app.txt": "develop\n" });
    await git(f.seed, ["push", "--quiet", "origin", "develop"]);
    const before = await f.remoteHead();
    await expect(f.reconcile()).rejects.toThrow("finalization-merge-conflict");
    expect(await f.remoteHead()).toBe(before);
    expect(f.mutations).toHaveLength(0);
  }, 90_000);

  it("pushes nothing when the head moves before the leased push", async () => {
    const f = await fixture();
    const before = await f.remoteHead();
    let raced = false;
    const gitImpl = async (command: string, args: string[], options: object) => {
      if (args[0] === "push" && !raced) {
        raced = true;
        await commit(f.seed, "feat: racing developer push", { "src/app.txt": "racing\n" });
        await git(f.seed, ["push", "--quiet", "origin", "feature/example"]);
      }
      return await execute(command, args, options as never);
    };
    const result = await f.reconcile({ gitImpl });
    expect(result).toMatchObject({ disposition: "retry", reason: "head-changed-before-push" });
    expect(await f.remoteHead()).not.toBe(before);
    expect(await f.remoteFile("src/app.txt")).toBe("racing");
    expect(f.mutations).toHaveLength(0);
  }, 120_000);

  // Intent: finalization never edits the description, so an author's edit made while it runs stays as written.
  it("keeps a description edit made while finalization runs", async () => {
    const edited = await fixture();
    let targetReads = 0;
    // The second target read is the last one before the push, after the description was read.
    const readerWithEdit = { ...edited.reader, async get(path: string) {
      if (path.endsWith("/git/ref/heads/develop") && ++targetReads === 2) edited.state.body = `${edited.state.body}\nEdited.\n`;
      return await edited.reader.get(path);
    } };
    const result = await reconcileFinalization({ reader: readerWithEdit, publisher: edited.publisher, number: 7, toolRoot, remoteUrl: edited.remote, date: "2026-09-16" });
    expect(result).toMatchObject({ disposition: "finalized" });
    expect(result.commits.map(commit => commit.kind)).toEqual(["finalize"]);
    expect(targetReads).toBe(2);
    expect(edited.state.body).toBe(`${body()}\nEdited.\n`);
    expect(edited.mutations).toEqual([]);
  }, 120_000);

  // Intent: a story is never edited, so a code-only push after finalization needs no new bot commit and no description write.
  it("keeps a code-only push after finalization finalized without a new commit or a description write", async () => {
    const f = await fixture();
    await f.reconcile();
    await git(f.seed, ["pull", "--quiet", "origin", "feature/example"]);
    const developerHead = await commit(f.seed, "fix: advance after finalization", { "src/app.txt": "advanced\n" });
    await git(f.seed, ["push", "--quiet", "origin", "feature/example"]);
    await expect(f.reconcile()).resolves.toMatchObject({ disposition: "already-finalized", head: developerHead, pushedHead: developerHead, commits: [] });
    expect(await f.remoteHead()).toBe(developerHead);
    expect(f.mutations).toEqual([]);
    expect(f.state.body).toBe(body());
    await expect(checkDelivery({ reader: f.apiReader(), number: 7, expectedHead: developerHead, ...checks }))
      .resolves.toEqual({ outcome: "pass", reason: "finalized" });
  }, 120_000);

  it("skips drafts, closed, legacy, and unassociated PRs and refuses foreign heads", () => {
    const base = { ref: "develop", repo: { full_name: "owner/repo" } };
    const head = { ref: "feature/x", sha: "a".repeat(40), repo: { full_name: "owner/repo" } };
    expect(classifyFinalizationCandidate({ state: "open", draft: true, body: body(), base, head }, "owner/repo")).toEqual({ skip: "draft" });
    expect(classifyFinalizationCandidate({ state: "open", draft: true, body: body(), base, head }, "owner/repo", { allowDraft: true }))
      .toMatchObject({ draft: true, implementation: { change: "example" } });
    expect(classifyFinalizationCandidate({ state: "open", draft: true, body: body(), base,
      head: { ...head, repo: { full_name: "fork/repo" } } }, "owner/repo", { allowDraft: true }))
      .toEqual({ skip: "draft-ineligible-identity" });
    expect(classifyFinalizationCandidate({ state: "closed", draft: false, body: body(), base, head }, "owner/repo")).toEqual({ skip: "closed" });
    expect(classifyFinalizationCandidate({ state: "open", draft: false, body: "plain", base, head }, "owner/repo")).toEqual({ skip: "unassociated" });
    expect(classifyFinalizationCandidate({ state: "open", draft: false, body: body({ version: 2, change: "example" }), base, head }, "owner/repo")).toEqual({ skip: "legacy-version-2" });
    expect(classifyFinalizationCandidate({ state: "open", draft: false, body: "```openspec-implementation\n{\n```", base, head }, "owner/repo")).toEqual({ skip: "malformed-metadata" });
    expect(() => classifyFinalizationCandidate({ state: "open", draft: false, body: body(), base, head: { ...head, repo: { full_name: "fork/repo" } } }, "owner/repo")).toThrow("finalization-candidate-identity");
    expect(() => classifyFinalizationCandidate({ state: "open", draft: false, body: body(), base: { ...base, ref: "main" }, head }, "owner/repo")).toThrow("finalization-candidate-identity");
    expect(classifyFinalizationCandidate({ state: "open", draft: false, body: body(), base, head }, "owner/repo")).toMatchObject({ implementation: { change: "example" } });
  });

  it("fails closed when an unassociated ready head carries active delivery and code changes", async () => {
    const f = await fixture();
    f.state.body = "ordinary pull request";
    const base = await git(f.root, ["--git-dir", f.remote, "rev-parse", "refs/heads/develop"]);
    const head = await f.remoteHead();
    const names = (await git(f.root, ["--git-dir", f.remote, "diff", "--name-only", base, head])).split("\n").filter(Boolean);
    const tree = async (sha: string) => ({ truncated: false, tree: (await git(f.root, ["--git-dir", f.remote, "ls-tree", "-r", sha])).split("\n").filter(Boolean).map(line => {
      const match = /^(\d+) (\w+) ([a-f0-9]{40})\t(.+)$/.exec(line)!;
      return { mode: match[1], type: match[2], sha: match[3], path: match[4] };
    }) });
    const reader = { ...f.reader,
      async pages(path: string) {
        if (path === "/pulls/7/files") return names.map(filename => ({ filename, status: "modified" }));
        throw new Error(path);
      },
      async get(path: string) {
        if (path.endsWith("/pulls/7")) {
          const pull = await f.reader.get(path);
          return { ...pull, changed_files: names.length, base: { ...pull.base, sha: base } };
        }
        if (path.includes(`/git/trees/${base}`)) return await tree(base);
        if (path.includes(`/git/trees/${head}`)) return await tree(head);
        return await f.reader.get(path);
      },
    };
    await expect(f.reconcile({ reader })).rejects.toThrow("missing-implementation-association");
    expect(f.mutations).toHaveLength(0);
  }, 60_000);

  it("fails closed on incomplete tasks without pushing", async () => {
    const f = await fixture();
    await commit(f.seed, "wip", { "openspec/changes/example/tasks.md": "## 1. Work\n\n- [ ] 1.1 Implement and verify example behavior.\n" });
    await git(f.seed, ["push", "--quiet", "origin", "feature/example"]);
    const before = await f.remoteHead();
    await expect(f.reconcile()).rejects.toThrow("tasks-incomplete");
    expect(await f.remoteHead()).toBe(before);
    expect(f.mutations).toHaveLength(0);
  }, 60_000);
});

// Intent: a pull request with no conflict merges without updating to main; only a conflict merges main into it and runs
// the full suite again (the maintainer's standing CI ruling). Each case rebuilds one real pull request's history at one
// of its bot merges: the real change is finalized at the real merge base, then the target takes main's real spec.
describe("finalized heads behind a target that changed their spec", () => {
  const real = history();
  const blobAt = (f: Awaited<ReturnType<typeof fixture>>, ref: string) => git(f.root, ["--git-dir", f.remote, "rev-parse", `${ref}:${SPEC}`]);
  async function behind(recorded: typeof CLEAN) {
    const text = (commit: string, path: string) => real.file(commit, path)!.toString();
    const change = Object.fromEntries([...real.tree(recorded.head).keys()].filter(path => path.startsWith(ARCHIVE) && path !== `${ARCHIVE}acceptance.md`)
      .map(path => [`openspec/changes/${CHANGE}/${path.slice(ARCHIVE.length)}`, text(recorded.head, path)]));
    const f = await fixture({ change: CHANGE,
      base: { "openspec/config.yaml": text(recorded.mergeBase, "openspec/config.yaml"), [SPEC]: text(recorded.mergeBase, SPEC), "src/app.txt": "base\n" },
      feature: { ...change, "src/app.txt": "feature\n" } });
    const finalized = await f.reconcile();
    // The rebuilt head holds the same finalized spec bytes as the real head.
    expect(await blobAt(f, "refs/heads/feature/example")).toBe(real.tree(recorded.head).get(SPEC));
    await git(f.seed, ["checkout", "--quiet", "develop"]);
    await commit(f.seed, "docs: target's spec", { [SPEC]: text(recorded.target, SPEC) });
    await git(f.seed, ["push", "--quiet", "origin", "develop"]);
    return { f, finalized };
  }

  it("leaves a head whose spec merges cleanly as it is and passes the Delivery check", async () => {
    const { f, finalized } = await behind(CLEAN);
    await expect(f.reconcile()).resolves.toMatchObject({ disposition: "already-finalized", commits: [] });
    expect(await f.remoteHead()).toBe(finalized.pushedHead);
    await expect(validateVersion3Candidate(f.apiReader(), 7)).resolves.toMatchObject({ disposition: "ready-for-maintainer-integration" });
  }, 120_000);

  it("refuses a head whose spec conflicts, then restores, merges the target and refinalizes it", async () => {
    const { f } = await behind(CONFLICT);
    await expect(validateVersion3Candidate(f.apiReader(), 7)).rejects.toThrow("delivery-spec-base-invalidated");
    const repaired = await f.reconcile();
    expect(repaired).toMatchObject({ disposition: "refinalized" });
    expect(repaired.commits.map(commit => commit.kind)).toEqual(["restore", "merge", "refinalize"]);
    expect(await blobAt(f, "refs/heads/feature/example")).toBe(real.tree(CONFLICT.refinalized).get(SPEC));
    await expect(validateVersion3Candidate(f.apiReader(), 7)).resolves.toMatchObject({ disposition: "ready-for-maintainer-integration" });
  }, 120_000);
});

// Intent: a pull request with no conflict merges without updating to main; only a conflict merges main into it and runs
// the full suite again (the maintainer's standing CI ruling), on an active head's first finalization too. Each real case
// rebuilds one pull request at the bot merge it got: its real active change on its merge base's real spec, then the
// target takes main's real spec.
describe("active heads behind a target that changed their spec", () => {
  const real = history(ACTIVE_HISTORY);
  const CONFIG = "openspec/config.yaml";
  const at = (f: Awaited<ReturnType<typeof fixture>>, ref: string, path: string) => git(f.root, ["--git-dir", f.remote, "rev-parse", `${ref}:${path}`]);
  const parents = (f: Awaited<ReturnType<typeof fixture>>, sha: string) => git(f.root, ["--git-dir", f.remote, "rev-parse", `${sha}^@`]);
  async function behind(recorded: typeof ACTIVE_CLEAN) {
    const text = (commit: string, path: string) => real.file(commit, path)!.toString();
    const active = `openspec/changes/${recorded.change}/`;
    const change = Object.fromEntries([...real.tree(recorded.head).keys()].filter(path => path.startsWith(active)).map(path => [path, text(recorded.head, path)]));
    const f = await fixture({ change: recorded.change,
      base: { [CONFIG]: text(recorded.mergeBase, CONFIG), [SPEC]: text(recorded.mergeBase, SPEC), "src/app.txt": "base\n" },
      feature: { ...change, "src/app.txt": "feature\n" } });
    const head = await f.remoteHead();
    await git(f.seed, ["checkout", "--quiet", "develop"]);
    const base = await git(f.seed, ["rev-parse", "HEAD"]);
    const target = await commit(f.seed, "docs: target's spec", { [CONFIG]: text(recorded.target, CONFIG), [SPEC]: text(recorded.target, SPEC) });
    await git(f.seed, ["push", "--quiet", "origin", "develop"]);
    return { f, head, base, target };
  }

  it("finalizes a head at its merge base without merging the target when the finalized spec merges cleanly", async () => {
    const { f, head, base, target } = await behind(ACTIVE_CLEAN);
    const finalized = await f.reconcile();
    expect(finalized).toMatchObject({ disposition: "finalized" });
    expect(finalized.commits.map(commit => commit.kind)).toEqual(["finalize"]);
    expect(await parents(f, finalized.pushedHead!)).toBe(head);
    expect(parseConditionalAcceptance(await f.remoteFile(`openspec/changes/archive/2026-09-16-${ACTIVE_CLEAN.change}/acceptance.md`)).specBaseSha).toBe(base);
    // Merged into the target, the head gives the spec the bot wrote after merging main into the real head.
    const merged = await git(f.root, ["--git-dir", f.remote, "merge-tree", "--write-tree", finalized.pushedHead!, target]);
    expect(await at(f, merged, SPEC)).toBe(real.tree(ACTIVE_CLEAN.refinalized).get(SPEC));
    await expect(validateVersion3Candidate(f.apiReader(), 7)).resolves.toMatchObject({ disposition: "ready-for-maintainer-integration" });
    await expect(f.reconcile()).resolves.toMatchObject({ disposition: "already-finalized", commits: [] });
  }, 180_000);

  it("merges the target into a head whose finalized spec conflicts, then finalizes it on the target", async () => {
    const { f, head, target } = await behind(ACTIVE_CONFLICT);
    const finalized = await f.reconcile();
    expect(finalized).toMatchObject({ disposition: "finalized" });
    expect(finalized.commits.map(commit => commit.kind)).toEqual(["merge", "finalize"]);
    expect(await parents(f, finalized.commits[0]!.sha)).toBe(`${head}\n${target}`);
    expect(await at(f, "refs/heads/feature/example", SPEC)).toBe(real.tree(ACTIVE_CONFLICT.refinalized).get(SPEC));
    await expect(validateVersion3Candidate(f.apiReader(), 7)).resolves.toMatchObject({ disposition: "ready-for-maintainer-integration" });
  }, 180_000);

  it("still merges the target into a head whose change modifies a requirement only the target has", async () => {
    const f = await fixture({ ...example, feature: { ...example.feature,
      "openspec/changes/example/specs/example/spec.md": `## MODIFIED Requirements\n\n${requirement("Other behavior", "keep the updated other behavior")}` } });
    await git(f.seed, ["checkout", "--quiet", "develop"]);
    await commit(f.seed, "docs: other requirement", {
      "openspec/specs/example/spec.md": spec(`${requirement("Example behavior", "preserve existing behavior")}\n${requirement("Other behavior", "keep the other behavior")}`) });
    await git(f.seed, ["push", "--quiet", "origin", "develop"]);
    const finalized = await f.reconcile();
    expect(finalized.commits.map(commit => commit.kind)).toEqual(["merge", "finalize"]);
    expect(await f.remoteFile("openspec/specs/example/spec.md")).toContain("keep the updated other behavior");
  }, 120_000);
});
