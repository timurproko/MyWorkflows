import { describe, expect, it, vi } from "vitest";
import timelines from "./fixtures/ready-label/timelines.json";
import lineage from "./fixtures/ready-label/xrbuild-118-lineage.json";
import { loadBaseLabels } from "../scripts/repository-labels.mjs";
import { reconcileReadyLabel } from "../scripts/ready-label.mjs";
import { coveredApproval, READY_RECORD } from "../scripts/ready-label-policy.mjs";

function ancestryEvidence() {
  const active = `openspec/changes/${lineage.change}/`, spec = "openspec/specs/build-pipeline/spec.md";
  const tree = (entries: [string, string][]) => ({ truncated: false, tree: entries.map(([path, sha]) => ({ path, sha, mode: "100644", type: "blob" })) });
  const approved = tree([...Object.entries(lineage.archiveBlobs).map(([path, sha]) => [lineage.archive + path, sha] as [string, string]), [spec, lineage.approvedSpecBlob]]);
  const restored = tree([...Object.entries(lineage.archiveBlobs).filter(([path]) => path !== "acceptance.md").map(([path, sha]) => [active + path, sha] as [string, string]), [spec, lineage.baselineSpecBlob]]);
  const baseline = tree([[spec, lineage.baselineSpecBlob]]);
  const files = Object.keys(lineage.archiveBlobs).map(path => path === "acceptance.md" ? { filename: lineage.archive + path, status: "removed" }
    : { filename: active + path, previous_filename: lineage.archive + path, status: "renamed" });
  files.push({ filename: spec, status: "modified" });
  const commits = structuredClone(lineage.commits);
  const get = async (path: string) => {
    if (path === `/git/trees/${lineage.approvedHead}?recursive=1`) return approved;
    if (path === `/git/trees/${lineage.restore}?recursive=1`) return restored;
    if (path === `/git/trees/${lineage.baseline}?recursive=1`) return baseline;
    if (path === `/compare/${lineage.base}...${lineage.base}`) return { status: "identical", merge_base_commit: { sha: lineage.base } };
    if (path === `/compare/${lineage.approvedHead}...${lineage.base}`) return { status: "diverged", merge_base_commit: { sha: lineage.baseline } };
    if (path.startsWith("/commits/")) return commits.find(commit => commit.sha === path.slice(9));
    throw new Error(`unexpected ancestry read ${path}`);
  };
  const pages = async (path: string) => path.includes(lineage.restore) ? files : [{ filename: lineage.archive + "acceptance.md" }, { filename: spec }];
  // The full-tree equality was independently computed with real git merge-tree,
  // not inferred from bot identity or changed paths. False-proof controls below.
  const cleanMerge = vi.fn(async commit => commit.commit.tree.sha === "120ce78652d81d4646881e78e4239468b9c3125f");
  return { get, pages, cleanMerge, approved, restored, baseline, commits, files };
}
async function snapshot(source: typeof timelines.xrbuild | typeof timelines.herdr, cutoff: string, initial: string[]) {
  const manifest = await loadBaseLabels();
  const roles = { review: "under-review", approved: "review-approved", build: "review-changes-needed" };
  const name = (raw: string) => manifest.labels[roles[raw]].name;
  const events = source.events.filter(event => event.created_at <= cutoff).map(event => ({ ...event, label: { name: name(event.label.name) } }));
  const labels = initial.map(name), comments: any[] = [];
  let serial = Math.max(...events.map(value => value.id)) + 100;
  const record = (event: string, label: string) => events.push({ id: ++serial, event, created_at: cutoff, actor: { login: "openspec-ci[bot]" }, label: { name: label } });
  const pull = { number: source.number, node_id: "PR_FIXTURE", state: "open", draft: false, merged: false, mergeable: true,
    updated_at: cutoff, head: { sha: source.approvedHead, repo: { full_name: source.repository } },
    base: { ref: "main", sha: lineage.base, repo: { full_name: source.repository } }, body: `\`\`\`openspec-implementation\n${JSON.stringify({ version: 3, change: lineage.change, archive: lineage.archive })}\n\`\`\`` };
  const ancestry = ancestryEvidence();
  const run = { id: 1, name: "CI required", started_at: cutoff, head_sha: source.approvedHead, status: "queued", conclusion: null as string | null, app: { id: 15368 } };
  const api = vi.fn(async (method: string, route: string, body?: any): Promise<any> => {
    const path = route.replace(`repos/${source.repository}`, "");
    if (method === "POST" && path === "graphql") return { data: { repository: { nameWithOwner: source.repository, pullRequest: {
      number: source.number, state: "OPEN", isDraft: pull.draft, headRefOid: pull.head.sha, baseRefName: pull.base.ref,
      mergeable: "MERGEABLE", mergeStateStatus: run.status === "completed" && run.conclusion === "success" ? "CLEAN" : "BLOCKED",
    } } } };
    if (method === "GET") {
      if (path === `/pulls/${source.number}`) return structuredClone(pull);
      if (path.includes("/labels?")) return labels.map(name => ({ name }));
      if (path.includes("/events?")) return structuredClone(events);
      if (path.includes("/comments?")) return structuredClone(comments);
      if (path.includes("/reviews?")) return [];
      if (path.includes("/permission")) return { permission: "write" };
      if (path.startsWith("/labels/")) return Object.values(manifest.labels).find((label: any) => label.name === decodeURIComponent(path.slice(8)));
      if (path.includes("/check-runs?")) return { check_runs: [structuredClone(run)] };
      if (path.includes("/statuses?")) return [];
      if (path.startsWith("/commits/") && path.includes("?")) return { files: await ancestry.pages(path) };
      return ancestry.get(path);
    }
    if (method === "POST" && path.endsWith("/comments")) { comments.push({ user: { type: "Bot", login: "openspec-ci[bot]" }, ...body }); return {}; }
    if (method === "DELETE") { const label = decodeURIComponent(path.split("/labels/")[1]); labels.splice(labels.indexOf(label), 1); record("unlabeled", label); return {}; }
    if (method === "POST" && path.endsWith("/labels")) {
      for (const label of body.labels) if (!labels.includes(label)) { labels.push(label); record("labeled", label); }
      return {};
    }
    throw new Error(`unexpected ${method} ${path}`);
  });
  const options = { repository: source.repository, number: source.number, api, manifest, botLogin: "openspec-ci[bot]", appSlug: "openspec-ci", cleanMerge: ancestry.cleanMerge,
    protection: async () => ({ status: "aligned", branch: "main", unknown: [], requiredChecks: [{ context: "CI required", integration_id: 15368 }] }), validateDelivery: async () => true };
  const approvedEvent = source.events.find(event => event.actor.login === "timurproko" && event.event === "labeled" && event.label.name === "approved")!;
  const webhook = { action: "labeled", repository: { full_name: source.repository }, sender: { login: "timurproko" }, label: { name: name("approved") }, pull_request: { ...structuredClone(pull), updated_at: approvedEvent.created_at } };
  return { ...ancestry, options, pull, run, labels, events, comments, api, webhook, name,
    reconcile: (event?: any) => reconcileReadyLabel({ ...options, event }) };
}

describe("real review timelines", () => {
  it("xrbuild: older queued recomputation defers instead of erasing a pending immutable approval capture", async () => {
    const f = await snapshot(timelines.xrbuild, "2026-12-03T17:40:50Z", ["approved"]);
    expect(await f.reconcile()).toMatchObject({ disposition: "awaiting-approval-capture" });
    expect(f.labels).toEqual([f.name("approved")]); expect(f.comments).toHaveLength(0);
    expect(f.api.mock.calls.some(([method, route]) => method !== "GET" && route !== "graphql")).toBe(false);
    expect(await f.reconcile(f.webhook)).toMatchObject({ disposition: "review-approved" });
    expect(f.comments).toHaveLength(1); expect(f.comments[0].body).toContain(JSON.stringify(timelines.xrbuild.record));
    for (let replay = 0; replay < 2; replay++) expect(await f.reconcile(f.webhook)).toMatchObject({ disposition: "review-approved" });
    expect(f.comments).toHaveLength(1);
    expect(f.labels).toEqual([f.name("approved")]);
    f.pull.head.sha = lineage.head; f.run.head_sha = lineage.head;
    expect(await f.reconcile()).toMatchObject({ disposition: "review-approved" });
    expect(f.labels).toEqual([f.name("approved")]); expect(f.comments).toHaveLength(1);
    f.run.status = "completed"; f.run.conclusion = "success";
    expect(await f.reconcile()).toMatchObject({ disposition: "merge-ready" });
    expect(f.comments).toHaveLength(1);
  });
  it("an actual later human push still invalidates an uncaptured assignment", async () => {
    const f = await snapshot(timelines.xrbuild, "2026-12-03T17:40:50Z", ["approved"]);
    f.pull.head.sha = "a".repeat(40); f.run.head_sha = f.pull.head.sha;
    expect(await f.reconcile({ action: "synchronize", pull_request: { ...f.pull, updated_at: "2026-12-03T18:00:00Z" } })).toMatchObject({ disposition: "review-changes-needed" });
    expect(f.labels).toEqual([f.name("build")]); expect(f.comments).toHaveLength(0);
  });
  it("herdr: active second Review outranks the old request without resolving it", async () => {
    const f = await snapshot(timelines.herdr, "2026-12-03T17:45:59Z", ["review"]);
    expect(await f.reconcile()).toMatchObject({ disposition: "under-review" });
    expect(f.labels).toEqual([f.name("review")]);
    f.labels.splice(0); // Reviewer abandonment/cleanup is not a decisive resolution.
    expect(await f.reconcile()).toMatchObject({ disposition: "review-changes-needed", reason: "outstanding changes requested" });
    f.events.push({ ...timelines.herdr.events.at(-1)!, label: { name: f.name("approved") } });
    f.labels.splice(0, f.labels.length, f.name("approved"));
    expect(await f.reconcile(f.webhook)).toMatchObject({ disposition: "review-approved" });
    expect(f.comments).toHaveLength(1); expect(f.comments[0].body).toContain(JSON.stringify(timelines.herdr.record));
  });
});

describe("real App restore/merge/refinalization chain", () => {
  const pull = (head = lineage.head, active = false) => ({ head: { sha: head }, base: { sha: lineage.base }, body: `\`\`\`openspec-implementation\n${JSON.stringify({ change: lineage.change, ...(!active ? { archive: lineage.archive } : {}) })}\n\`\`\`` });
  const options = (f: ReturnType<typeof ancestryEvidence>, head?: string, active?: boolean) => ({ pull: pull(head, active), approvedHead: lineage.approvedHead, appSlug: "openspec-ci", get: f.get, pages: f.pages, proveCleanMerge: f.cleanMerge });
  it.each([lineage.restore, lineage.merge, lineage.head])("retains coverage at intermediate/final %s", async head => {
    const f = ancestryEvidence(); expect(await coveredApproval(options(f, head, head !== lineage.head))).toBe(true);
  });
  it.each(["human", "product-file", "changed-move", "wrong-baseline", "truncated", "manual-merge", "wrong-message"])("rejects generated negative control %s", async variant => {
    const f = ancestryEvidence();
    if (variant === "human") f.commits[0].author.login = "timurproko";
    if (variant === "product-file") f.files.push({ filename: "packages/control-panel/src/panel.ts", status: "modified" });
    if (variant === "changed-move") f.restored.tree[0].sha = "a".repeat(40);
    if (variant === "wrong-baseline") f.baseline.tree[0].sha = "b".repeat(40);
    if (variant === "truncated") f.restored.truncated = true;
    if (variant === "manual-merge") f.cleanMerge.mockResolvedValue(false);
    if (variant === "wrong-message") f.commits[0].commit.message = "docs(openspec): restore other for re-finalization";
    expect(await coveredApproval(options(f))).toBe(false);
  });
});
