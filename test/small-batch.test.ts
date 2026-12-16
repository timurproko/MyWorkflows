import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkDelivery, deliveryCheckExitCode } from "../scripts/delivery-check.mjs";
import { inspectDeliveryBody, main as checkBody } from "../scripts/check-delivery-body.mjs";
import { deliveryStatus } from "../scripts/delivery-status.mjs";
import { reconcileFinalization } from "../scripts/openspec-finalization-publication.mjs";
import { deliverable } from "../scripts/ready-label.mjs";
import { isSmallBatchBranch, isSmallBatchPull } from "../scripts/small-batch.mjs";

const repository = "owner/repo", prefix = `/repos/${repository}`;
const head = "a".repeat(40), base = "b".repeat(40), layer = "c".repeat(40), manifest = "d".repeat(40);
const merge = "e".repeat(40), mergeTree = "f".repeat(40);
const branch = "chore/small-batch-20261216-1", target = "trunk";
const accumulating = "## Proposal\n\nCollect independent small fixes.\n\n## Implementation\n\n- [x] Preserve terminal colors in the diagnostics output.\n";
const appended = `${accumulating}- [ ] Preserve the fallback icon on the summary screen.\n`;
const acceptance = "\n## Acceptance\n\n- The diagnostics output retains the original terminal colors.\n";
const sealed = accumulating + acceptance;
const linked = accumulating + "\n## Automation\n\n```openspec-implementation\n{\"version\":3,\"change\":\"example\"}\n```\n";
afterEach(() => vi.unstubAllEnvs());

function fixture({ opted = true, body = accumulating, draft = true, updated = false, behind = false, files = [{ filename: "src/product.ts", status: "modified" }],
  ref = branch, on = target, owner = repository }: Record<string, any> = {}) {
  vi.stubEnv("DELIVERY_BASE_BRANCH", target);
  const pull = { state: "open", draft, number: 5, node_id: "PR_node", body, changed_files: files.length,
    base: { ref: on, sha: base, repo: { full_name: repository } }, head: { ref, sha: head, repo: { full_name: owner } } };
  const bytes = Buffer.from(JSON.stringify({ version: 1, smallChanges: "batch" }));
  const tree = (sha: string, ...entries: unknown[]) => ({ sha, tree: entries, truncated: false });
  let pulls = 0;
  const routes: Record<string, any> = {
    [`${prefix}/git/trees/${base}`]: tree(base, ...(opted ? [{ path: ".delivery", mode: "040000", type: "tree", sha: layer }] : [])),
    [`${prefix}/git/trees/${layer}`]: tree(layer, { path: "repo.json", mode: "100644", type: "blob", sha: manifest }),
    [`${prefix}/git/blobs/${manifest}`]: { sha: manifest, encoding: "base64", size: bytes.length, content: bytes.toString("base64") },
    [`${prefix}/git/trees/${head}`]: tree(head),
    [`${prefix}/git/trees/${head}?recursive=1`]: tree(head), [`${prefix}/git/trees/${base}?recursive=1`]: tree(base),
    [`${prefix}/git/ref/heads/${target}`]: { ref: `refs/heads/${target}`, object: { sha: base, type: "commit" } },
    [`${prefix}/git/ref/pull/5/merge`]: { ref: "refs/pull/5/merge", object: { sha: merge, type: "commit" } },
    [`${prefix}/git/commits/${merge}`]: { sha: merge, parents: [{ sha: base }, { sha: head }], tree: { sha: mergeTree } },
    [`${prefix}/git/trees/${mergeTree}`]: tree(mergeTree),
    [`${prefix}/compare/${base}...${head}?per_page=100&page=1`]: {
      base_commit: { sha: base }, merge_base_commit: { sha: base }, status: "ahead", total_commits: 1, commits: [{ sha: head }],
    },
  };
  const reader = { repository, prefix,
    get: vi.fn(async (path: string) => {
      if (path === `${prefix}/pulls/5`) return updated && ++pulls > 1 ? { ...pull, body: appended } : pull;
      if (!(path in routes)) throw new Error(`unexpected route ${path}`);
      return routes[path];
    }), pages: vi.fn(async () => files), ancestor: vi.fn(async () => { if (behind) throw Object.assign(new Error(), { archiveCode: "commit-ancestry" }); }) };
  const publisher = { repository, actor: "delivery[bot]", ready: vi.fn() };
  const reconcile = () => reconcileFinalization({ reader, publisher, number: 5, toolRoot: "unused" });
  const check = () => checkDelivery({ reader, number: 5, expectedHead: head, inspectMarkers: async () => null, inspectAttribution: async () => null });
  return { pull, routes, reader, publisher, reconcile, check };
}

describe("cumulative small-change delivery", () => {
  it("anchors opt-in to a default-side commit and same-repository branch, never to title or topic policy", async () => {
    const active = fixture();
    expect(isSmallBatchBranch(branch)).toBe(true);
    expect(isSmallBatchBranch(branch + "\n")).toBe(false);
    expect(isSmallBatchBranch("fix/small-batch-20261216-1")).toBe(false);
    expect(await isSmallBatchPull(active.reader, active.pull)).toBe(true);
    expect(active.reader.get.mock.calls).not.toContainEqual([`${prefix}/git/trees/${head}`]);
    for (const options of [{ opted: false }, { ref: "fix/example" }, { on: "release" }, { owner: "fork/repo" }]) {
      const outside = fixture(options);
      await expect(isSmallBatchPull(outside.reader, { ...outside.pull, title: "chore(delivery): batch small changes (20261216-1)" })).resolves.toBe(false);
    }
  });

  it("stays draft between appenders even if every delivered item is ticked; the check is waiting, not a pass", async () => {
    for (const body of [accumulating, appended, appended.replace("[ ]", "[x]")]) {
      const f = fixture({ body });
      const result = await f.reconcile();
      expect(result).toMatchObject({ disposition: "skipped", reason: "batch-accumulating" });
      expect(deliveryStatus(result)).toMatchObject({ exitCode: 0, message: expect.stringContaining("request a seal") });
      expect(f.publisher.ready).not.toHaveBeenCalled();
      expect(f.reader.ancestor).not.toHaveBeenCalled();
      const checked = await f.check();
      expect(checked).toEqual({ outcome: "wait", reason: "batch-accumulating" });
      expect(deliveryCheckExitCode(checked)).toBe(0);
      expect(await deliverable(f.reader, f.pull)).toBe(false);
    }
  });

  it("preserves plain promotion for normal branches or absent opt-in", async () => {
    for (const options of [{ opted: false }, { ref: "fix/example" }]) {
      const f = fixture(options);
      await expect(f.reconcile()).resolves.toMatchObject({ disposition: "blocked", reason: "draft-acceptance-layout-sections" });
      expect(f.publisher.ready).not.toHaveBeenCalled();
      await expect(f.check()).resolves.toEqual({ outcome: "wait", reason: "draft" });
    }
  });

  it("seals with valid Acceptance and all actual ticks; promotion still checks ancestry and snapshot", async () => {
    const f = fixture({ body: sealed });
    await expect(f.reconcile()).resolves.toMatchObject({ disposition: "promoted", head });
    expect(f.reader.ancestor).toHaveBeenCalledWith(base, head);
    expect(f.publisher.ready).toHaveBeenCalledExactlyOnceWith(5, "PR_node");
    const moved = fixture({ body: sealed, updated: true });
    await expect(moved.reconcile()).resolves.toMatchObject({ disposition: "retry", reason: "draft-changed-before-ready" });
    const behind = fixture({ body: sealed, behind: true });
    await expect(behind.reconcile()).resolves.toMatchObject({ disposition: "blocked", reason: "draft-delivery-target-stale" });
    const movedBase = fixture({ body: sealed });
    movedBase.reader.ancestor.mockImplementation(async () => {
      movedBase.routes[`${prefix}/git/ref/heads/${target}`] = { object: { sha: "e".repeat(40) } };
    });
    await expect(movedBase.reconcile()).resolves.toMatchObject({ disposition: "skipped", reason: "draft-target-changed" });
    for (const attempt of [moved, behind, movedBase]) expect(attempt.publisher.ready).not.toHaveBeenCalled();
    const current = fixture({ body: sealed, draft: false });
    await expect(current.check()).resolves.toEqual({ outcome: "pass", reason: "unlinked" });
    expect(await deliverable(current.reader, current.pull)).toBe(true);
  });

  it("refuses premature non-draft readiness, linked OpenSpec and out-of-scope paths", async () => {
    const ready = fixture({ draft: false });
    const check = await ready.check();
    expect(check).toMatchObject({ outcome: "fail", reason: "batch-unsealed" });
    expect(deliveryCheckExitCode(check)).toBe(1);
    await expect(ready.reconcile()).rejects.toMatchObject({ archiveCode: "batch-unsealed" });
    expect(await deliverable(ready.reader, ready.pull)).toBe(false);
    for (const [options, reason] of [
      [{ body: linked }, "batch-openspec"],
      [{ files: [{ filename: "openspec/changes/new-change/proposal.md", status: "added" }] }, "batch-openspec"],
      [{ files: [{ filename: "docs/guide.md", status: "renamed", previous_filename: ".delivery/repo.json" }] }, "batch-policy-path"],
      [{ files: [{ filename: "AGENTS.md", status: "modified" }] }, "batch-policy-path"],
      [{ body: appended + acceptance }, "implementation-progress-incomplete"],
      [{ body: accumulating + "\n<!--\n## Acceptance\n-->\n" }, "acceptance-layout-sections"],
    ] as const) {
      const f = fixture(options);
      await expect(f.reconcile()).resolves.toMatchObject({ disposition: "blocked", reason: `draft-${reason}` });
      await expect(f.check()).resolves.toMatchObject({ outcome: "fail", reason });
      expect(f.publisher.ready).not.toHaveBeenCalled();
    }
  });

  it("runs local/remote body preflight in batch context without accepting an unsealed --final body", async () => {
    expect(inspectDeliveryBody(accumulating, { batch: true })).toMatchObject({ ok: true, complete: false });
    expect(inspectDeliveryBody(accumulating, { batch: true, final: true })).toMatchObject({ ok: false, reason: "draft-batch-unsealed" });
    expect(inspectDeliveryBody(sealed, { batch: true, final: true })).toMatchObject({ ok: true, complete: true, batch: "sealed" });
    const checkPull = vi.fn(), recheck = vi.fn();
    await expect(checkBody(["--pr", "5", "--final"], { readPullBody: async () => ({ body: sealed, batch: true, recheck }), checkPull }))
      .resolves.toMatchObject({ ok: true, batch: "sealed" });
    expect(checkPull).toHaveBeenCalledWith(sealed, "5", expect.objectContaining({ batch: true }));
    expect(recheck).toHaveBeenCalledWith({ final: true });
    const root = await mkdtemp(join(tmpdir(), "batch-body-"));
    try {
      const path = join(root, "body.md"), checkLocal = vi.fn();
      await writeFile(path, accumulating);
      await expect(checkBody(["--body-file", path], { localContext: async () => ({ batch: true }), checkLocal }))
        .resolves.toMatchObject({ ok: true, batch: "accumulating" });
      expect(checkLocal).toHaveBeenCalledWith(accumulating, { batch: true });
    } finally { await rm(root, { force: true, recursive: true }); }
  });

  it("documents the append sequence, seal authority and exact-head review", async () => {
    const skill = await readFile(new URL("../skills/change-delivery/SKILL.md", import.meta.url), "utf8");
    const section = skill.split("## Small-change batch\n")[1]?.split("## OpenSpec:")[0].replace(/\s+/g, " ");
    expect(skill.replace(/\s+/g, " ")).toContain("Exception: in an accumulating batch, append each eligible small item as one new outcome without a plan");
    expect(skill.replace(/\s+/g, " ")).toContain("For an accumulating batch, skip this ordinary finish sequence: tick actual work as it lands, keep the PR draft without `## Acceptance`");
    for (const phrase of ["`smallChanges` defaults to `separate`", "One change, one commit", "one worker owns the batch worktree and PR body at a time",
      "Until the person explicitly says **seal**", "leave out `## Acceptance` and `## Automation`", "Even with all items checked, the batch stays draft",
      "The bot alone promotes", "final review and required CI use the exact head", "Do not start another batch or append to a sealed one while it is open"]) {
      expect(section).toContain(phrase);
    }
  });
});
