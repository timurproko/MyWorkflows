import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import definitions from "./fixtures/bootstrap-labels.json";
import fourStage from "./fixtures/four-stage-labels.json";
import { inspectDeliveryBody } from "../scripts/check-delivery-body.mjs";
import { labelMetadata } from "../scripts/repository-labels.mjs";
import { refreshReadyPullRequests } from "../scripts/ready-pull-request-refresh.mjs";
import { reconcileReference, reconcileReferenceManifest, referenceBody, referenceMain, referenceAutomationMain } from "../scripts/reference-labels.mjs";

const repository = "timurproko/MyWorkflows", prefix = `repos/${repository}`;
const manifest = () => structuredClone(definitions);
const source = () => Object.values(definitions.labels).map(label => ({ ...labelMetadata(label.reference), id: label.reference.id, node_id: label.reference.nodeId }));
const event = (live: any[], extra = {}) => ({ action: "edited", repository: { full_name: repository }, label: { ...live[0] }, changes: { name: { from: "🤖 Under review" } }, ...extra });
function fake() {
  let serial = 10;
  const sha = () => (++serial).toString(16).padStart(40, "0");
  const main = "a".repeat(40), tree = "b".repeat(40);
  const refs: Record<string, string> = { trunk: main };
  const manifests: Record<string, any> = { [main]: manifest() };
  const live = source(); live[0].name = "In progress";
  const pulls: any[] = [], comments: any[] = [];
  const messages: string[] = [];
  const trees: Record<string, any> = {};
  const api = vi.fn(async (method: string, route: string, body?: any): Promise<any> => {
    if (method === "GET" && route === prefix) return { full_name: repository, default_branch: "trunk" };
    if (method === "GET" && route.includes("/git/ref/heads/")) {
      const head = refs[decodeURIComponent(route.split("/heads/")[1])];
      if (!head) throw Object.assign(new Error("branch missing"), { status: 404 });
      return { object: { sha: head } };
    }
    if (method === "GET" && route.includes("/contents/labels/base.json")) {
      const ref = new URL(`https://api.github.com/${route}`).searchParams.get("ref")!;
      return { encoding: "base64", content: Buffer.from(JSON.stringify(manifests[ref])).toString("base64") };
    }
    if (method === "GET" && route.includes("/labels?")) return structuredClone(live);
    if (method === "GET" && route.includes("/pulls?")) return pulls.filter(pull => pull.state !== "closed");
    if (method === "GET" && route.includes("/files?")) {
      const pull = pulls.find(pull => pull.number === Number(route.split("/pulls/")[1].split("/")[0]));
      return JSON.stringify(manifests[refs[pull.head.ref]]) === JSON.stringify(manifests[refs.trunk]) ? [] : [{ filename: "labels/base.json" }];
    }
    if (method === "GET" && route.includes("/commits?")) return messages.map(message => ({ commit: { message } }));
    if (method === "GET" && route.includes("/git/commits/")) return { tree: { sha: tree } };
    if (method === "POST" && route.endsWith("/git/trees")) {
      const id = sha(); trees[id] = JSON.parse(body.tree[0].content); return { sha: id };
    }
    if (method === "POST" && route.endsWith("/git/commits")) {
      const id = sha(); manifests[id] = trees[body.tree]; messages.push(body.message); return { sha: id };
    }
    if (method === "POST" && route.endsWith("/git/refs")) { refs[body.ref.replace("refs/heads/", "")] = body.sha; return {}; }
    if (method === "PATCH" && route.includes("/git/refs/heads/")) {
      expect(body.force).toBe(false); refs[decodeURIComponent(route.split("/heads/")[1])] = body.sha; return {};
    }
    if (method === "POST" && route.endsWith("/pulls")) {
      const pull = { ...body, head: { ref: body.head, repo: { full_name: repository } }, number: pulls.length + 1, html_url: "https://github.com/timurproko/MyWorkflows/pull/100" };
      pulls.push(pull); return pull;
    }
    if (method === "POST" && /\/issues\/\d+\/comments$/.test(route)) { comments.push(body); return body; }
    if (method === "PATCH" && /\/pulls\/\d+$/.test(route)) {
      const pull = pulls.find(pull => pull.number === Number(route.split("/").at(-1)));
      Object.assign(pull, body); return pull;
    }
    throw new Error(`unexpected ${method} ${route}`);
  });
  return { api, live, pulls, refs, manifests, messages, comments };
}

function aligned() {
  const f = fake();
  f.live.splice(0, f.live.length, ...Object.values(definitions.labels).map(label => ({ ...labelMetadata(label), id: label.reference.id, node_id: label.reference.nodeId })));
  f.manifests[f.refs.trunk] = reconcileReferenceManifest({ manifest: manifest(), live: f.live }).manifest;
  return f;
}

function readyMigration() {
  const f = fake(), main = f.refs.trunk;
  f.manifests[main] = structuredClone(fourStage);
  f.live.splice(0, f.live.length, ...Object.values(fourStage.labels).filter(label => "reference" in label).map((label: any) => ({
    ...labelMetadata(label.reference), id: label.reference.id, node_id: label.reference.nodeId,
  })));
  const approved = f.live.find(label => label.id === fourStage.labels["review-approved"].reference.id)!;
  approved.color = fourStage.labels["review-approved"].color;
  const ready = { ...labelMetadata(fourStage.labels["merge-ready"]), id: 999, node_id: "READY_ID" };
  const sender = { type: "Bot", login: "delivery[bot]" };
  const edited = { action: "edited", repository: { full_name: repository }, label: approved, sender };
  const created = { action: "created", repository: { full_name: repository }, label: ready, sender };
  return { ...f, main, approved, ready, edited, created };
}

describe("reference identity reconciliation", () => {
  it("accepts arbitrary UI names/metadata, preserves old/event aliases and stable ids", () => {
    const live = source(); Object.assign(live[0], { name: "Reading", color: "aabbcc", description: "new description" });
    const result = reconcileReferenceManifest({ manifest: manifest(), live, event: event(live) }).manifest;
    expect(result.labels["under-review"]).toEqual({ name: "Reading", color: "aabbcc", description: "new description",
      previousNames: ["🤖 Under review", "🤖 Review"], reference: { id: live[0].id, nodeId: live[0].node_id, name: "Reading", color: "aabbcc", description: "new description" } });
  });
  it("preserves the initial requested migration until normal sync and then refreshes the source snapshot", () => {
    expect(reconcileReferenceManifest({ manifest: manifest(), live: source() }).manifest).toEqual(manifest());
    const live = source(); live[0].name = "🤖 Review";
    expect(reconcileReferenceManifest({ manifest: manifest(), live }).manifest.labels["under-review"].reference.name).toBe("🤖 Review");
  });
  it("keeps pending intermediate history, handles stale events and a rename back without current aliases", () => {
    const live = source(); live[0].name = "Intermediate";
    const first = reconcileReferenceManifest({ manifest: manifest(), live }).manifest;
    live[0].name = "🤖 Under review"; live[0].color = "ffffff";
    const next = reconcileReferenceManifest({ manifest: manifest(), pendingManifest: first, live, event: event([{ ...live[0], name: "Stale event name" }], { changes: { name: { from: "Missed intermediate" } } }) }).manifest;
    expect(next.labels["under-review"].name).toBe("🤖 Under review");
    expect(next.labels["under-review"].previousNames).toEqual(["🤖 Review", "Intermediate", "Missed intermediate"]);
  });
  it("honours an explicit UI reversion to the original bootstrap name and preserves case-only aliases", () => {
    const live = source();
    expect(reconcileReferenceManifest({ manifest: manifest(), live, event: event(live) }).manifest.labels["under-review"].name).toBe("🤖 Under review");
    live[0].name = "🤖 REVIEW";
    const next = reconcileReferenceManifest({ manifest: manifest(), live, event: event(live) }).manifest;
    expect(next.labels["under-review"].previousNames).toContain("🤖 Review");
  });
  it("ignores unmanaged/created labels and never adopts a recreated name with another id", () => {
    const live = source();
    for (const action of ["created", "edited", "deleted"]) {
      expect(reconcileReferenceManifest({ manifest: manifest(), live, event: event(live, { action, label: { ...live[0], id: 1 } }) }).disposition).toBe("unmanaged");
    }
    expect(reconcileReferenceManifest({ manifest: manifest(), live, event: event(live, { action: "created" }) }).disposition).toBe("unmanaged");
  });
  it.each([
    (live: any[]) => live[0].name = "",
    (live: any[]) => live[0].name = "🤖 Approved",
    (live: any[]) => live[0].name = "🤖 Changes needed",
    (live: any[]) => live[0].color = "bad",
    (live: any[]) => live[0].description = "x".repeat(101),
    (live: any[]) => live[0].node_id = "replacement",
    (live: any[]) => live.shift(),
  ])("rejects invalid/colliding edits or missing/replaced references", mutate => {
    const live = source(); mutate(live);
    expect(() => reconcileReferenceManifest({ manifest: manifest(), live })).toThrow();
  });
  it("reports deleted reference and invalid events without propagating deletion", () => {
    const live = source();
    expect(() => reconcileReferenceManifest({ manifest: manifest(), live, event: event(live, { action: "deleted" }) })).toThrow("deleted");
    expect(() => reconcileReferenceManifest({ manifest: manifest(), live, event: event(live, { repository: { full_name: "other/repo" } }) })).toThrow("matching");
    expect(() => reconcileReferenceManifest({ manifest: manifest(), live, event: event(live, { changes: { name: { from: null } } }) })).toThrow("previous");
  });
});

describe("protected reference publication", () => {
  it("publishes a newly created source identity through a topic PR, never default-branch or label writes", async () => {
    const f = aligned(), main = f.refs.trunk;
    f.manifests[main].labels["merge-ready"] = { name: "ready", color: "1a7f37", description: "", previousNames: [] };
    const label = { name: "ready", color: "1a7f37", description: "", id: 999, node_id: "READY_ID" };
    f.live.push(label);
    const result = await reconcileReference({ api: f.api, apply: true, bootstrapActor: "delivery[bot]", event: {
      action: "created", repository: { full_name: repository }, label, sender: { type: "Bot", login: "delivery[bot]" },
    }, now: () => 123 });
    expect(result.disposition).toBe("published");
    expect(f.manifests[f.refs["chore/reference-labels-123"]].labels["merge-ready"].reference).toMatchObject({ id: 999, nodeId: "READY_ID" });
    expect(f.refs.trunk).toBe(main);
    expect(f.api.mock.calls.filter(([method]) => method !== "GET").every(([, route]) => !route.includes("/labels"))).toBe(true);
    expect(f.pulls[0].draft).toBe(true);
  });
  it.each([["edited", "created"], ["created", "edited"]])("keeps one identity-safe pending PR when migration events arrive %s then %s", async (first, second) => {
    const f = readyMigration();
    const options = { api: f.api, apply: true, bootstrapActor: "delivery[bot]", now: () => 123 };
    for (const action of [first, second]) {
      if (action === "created") f.live.push(f.ready);
      const result = await reconcileReference({ ...options, event: f[action] });
      expect(["published", "unchanged"]).toContain(result.disposition);
      expect(f.pulls).toHaveLength(1);
      const pending = f.manifests[f.refs[f.pulls[0].head.ref]];
      expect(pending.labels["review-approved"].reference.color).toBe("0969da");
      if (action === first && first === "edited") expect(pending.labels["merge-ready"].reference).toBeUndefined();
    }
    const branch = f.pulls[0].head.ref, pending = f.manifests[f.refs[branch]];
    expect(pending.labels["merge-ready"].reference).toMatchObject({ id: 999, nodeId: "READY_ID" });
    expect((await reconcileReference(options)).disposition).toBe("unchanged");
    expect((await reconcileReference({ ...options, event: f.created })).disposition).toBe("unchanged");
    expect(f.pulls).toHaveLength(1);
    expect(f.refs.trunk).toBe(f.main);
    expect(f.api.mock.calls.filter(([method]) => method !== "GET").every(([, route]) => !route.includes("/labels"))).toBe(true);
    expect(f.pulls[0].draft).toBe(true);
  });
  it("does not bind an unbound pending entry from an unsigned creation", async () => {
    const f = readyMigration();
    const options = { api: f.api, apply: true, bootstrapActor: "delivery[bot]", now: () => 123 };
    await reconcileReference({ ...options, event: f.edited });
    f.live.push(f.ready); f.api.mockClear();
    const result = await reconcileReference({ ...options, event: { ...f.created, sender: { type: "User", login: "delivery[bot]" } } });
    expect(result.disposition).toBe("unmanaged");
    expect(f.manifests[f.refs[f.pulls[0].head.ref]].labels["merge-ready"].reference).toBeUndefined();
    expect(f.api.mock.calls.every(([method]) => method === "GET")).toBe(true);
  });
  it.each(["id", "nodeId"])("does not replace a bound pending Ready %s with a signed bootstrap", async field => {
    const f = readyMigration(); f.live.push(f.ready);
    const options = { api: f.api, apply: true, bootstrapActor: "delivery[bot]", now: () => 123 };
    await reconcileReference({ ...options, event: f.created });
    const pending = f.manifests[f.refs[f.pulls[0].head.ref]];
    pending.labels["merge-ready"].reference[field] = field === "id" ? 1000 : "REPLACEMENT_ID";
    f.api.mockClear();
    await expect(reconcileReference({ ...options, event: f.created })).rejects.toThrow("pending reference identity changed");
    expect(f.api.mock.calls.every(([method]) => method === "GET")).toBe(true);
  });
  it("reports read-only by default, then publishes only a manifest commit and a draft PR", async () => {
    const f = fake();
    expect((await referenceMain([], { api: f.api })).disposition).toBe("would-publish");
    expect(f.api.mock.calls.every(([method]) => method === "GET")).toBe(true);
    const result = await reconcileReference({ api: f.api, apply: true, now: () => 123 });
    expect(result).toMatchObject({ disposition: "published", applied: true });
    expect(f.pulls[0]).toMatchObject({ base: "trunk", draft: true, body: referenceBody });
    const writes = f.api.mock.calls.filter(([method]) => method !== "GET");
    expect(writes.map(([, route]) => route)).toEqual([`${prefix}/git/trees`, `${prefix}/git/commits`, `${prefix}/git/refs`, `${prefix}/pulls`]);
    expect(JSON.stringify(writes)).not.toContain("new_name");
    expect(f.refs.trunk).toBe("a".repeat(40));
    expect((await reconcileReference({ api: f.api, apply: true })).disposition).toBe("unchanged");
    expect(f.pulls).toHaveLength(1);
  });
  it("updates one pending branch while retaining intermediate aliases across edits", async () => {
    const f = fake();
    await reconcileReference({ api: f.api, apply: true, event: event(f.live), now: () => 123 });
    f.live[0].name = "Reading again";
    const result = await reconcileReference({ api: f.api, apply: true, event: event(f.live, { changes: { name: { from: "In progress" } } }) });
    expect(result.manifest.labels["under-review"].previousNames).toContain("In progress");
    expect(f.pulls).toHaveLength(1);
    expect(f.api.mock.calls.some(([method, route]) => method === "PATCH" && route === `${prefix}/git/refs/heads/chore%2Freference-labels-123`)).toBe(true);
  });
  it.each([[true, false], [false, false], [true, true], [false, true]])(
    "publishes the next UI edit after policy-aware refresh with strict=%s and conflict=%s", async (strict, conflict) => {
    const f = fake();
    await reconcileReference({ api: f.api, apply: true, now: () => 123 });
    const branch = f.pulls[0].head.ref, topic = f.refs[branch];
    const base = "d".repeat(40), merged = "e".repeat(40);
    f.refs.trunk = base; f.manifests[base] = manifest();
    const pull = { ...f.pulls[0], state: "open", draft: false, mergeable: !conflict, base: { ref: "trunk", repo: { full_name: repository } }, head: { ...f.pulls[0].head, sha: topic } };
    const request = vi.fn(async (route: string, options?: any) => {
      if (route.includes("/pulls?")) return { body: [pull] };
      if (route.endsWith("/pulls/1")) return { body: pull };
      if (route.includes("/git/ref/")) return { body: { object: { sha: base } } };
      if (route.includes("/compare/")) return { body: { behind_by: 1 } };
      if (route === `/${prefix}/rules/branches/trunk?per_page=100&page=1`) return { body: [
        { type: "required_status_checks", parameters: { strict_required_status_checks_policy: strict } },
      ] };
      if (route.endsWith("/update-branch")) {
        expect(options).toMatchObject({ method: "PUT", body: { expected_head_sha: topic } });
        f.refs[branch] = merged; f.manifests[merged] = structuredClone(f.manifests[topic]);
        return { status: 202 };
      }
      throw new Error("unexpected branch-refresh request");
    });
    vi.stubEnv("DELIVERY_BASE_BRANCH", "trunk");
    try {
      const result = (await refreshReadyPullRequests({ repository, request }))[0];
      expect(result.disposition).toBe(conflict ? "updated" : strict ? "blocked" : "skipped");
      if (!conflict) {
        expect(result.headSha).toBe(topic);
        expect(result.reason).toContain(strict ? "configuration drift" : "merely behind");
        expect(request.mock.calls.every(([, options]) => !options?.method || options.method === "GET")).toBe(true);
      }
    } finally { vi.unstubAllEnvs(); }
    expect(request.mock.calls.some(([route]) => route.endsWith("/update-branch"))).toBe(conflict);
    expect(f.refs[branch]).toBe(conflict ? merged : topic);
    const refresh = { sha: merged, parents: [{ sha: topic }, { sha: base }], commit: { message: "Merge branch 'trunk' into chore/reference-labels-123" } };
    const api = vi.fn(async (method, route, body?) => {
      if (conflict && route.includes("/pulls/1/commits?")) return [...await f.api(method, route, body), refresh];
      if (route === `${prefix}/compare/${base}...${base}`) return { status: "identical", merge_base_commit: { sha: base } };
      if (route === `${prefix}/compare/${base}...${merged}`) return { files: [{ filename: "labels/base.json" }] };
      return f.api(method, route, body);
    });
    f.live[0].name = "Reading after refresh";
    const result = await reconcileReference({ api, apply: true });
    expect(result.disposition).toBe("published");
    expect(result.manifest.labels["under-review"].previousNames).toContain("In progress");
    expect(f.pulls).toHaveLength(1);
  });
  it.each(["untrusted ancestry", "unrelated content", "manual palette edit"])("rejects a merge with %s before publication", async problem => {
    const f = fake(); await reconcileReference({ api: f.api, apply: true, now: () => 123 });
    const branch = f.pulls[0].head.ref, topic = f.refs[branch], base = f.refs.trunk, merged = "e".repeat(40);
    f.refs[branch] = merged; f.manifests[merged] = structuredClone(f.manifests[topic]);
    if (problem === "manual palette edit") f.manifests[merged].labels["under-review"].description = "manual";
    const refresh = { sha: merged, parents: [{ sha: topic }, { sha: base }], commit: { message: "Merge base" } };
    f.api.mockClear();
    const api = vi.fn(async (method, route, body?) => {
      if (route.includes("/pulls/1/commits?")) return [...await f.api(method, route, body), refresh];
      if (route === `${prefix}/compare/${base}...${base}`) return { status: problem === "untrusted ancestry" ? "diverged" : "identical", merge_base_commit: { sha: base } };
      if (route === `${prefix}/compare/${base}...${merged}`) return { files: [{ filename: problem === "unrelated content" ? "scripts/foreign.mjs" : "labels/base.json" }] };
      return f.api(method, route, body);
    });
    await expect(reconcileReference({ api, apply: true })).rejects.toThrow("manual or unrelated");
    expect(api.mock.calls.every(([method]) => method === "GET")).toBe(true);
  });

  it("does nothing when no PR exists and the aligned reference already matches main", async () => {
    const f = aligned();
    expect((await reconcileReference({ api: f.api, apply: true })).disposition).toBe("unchanged");
    expect(f.api.mock.calls.every(([method]) => method === "GET")).toBe(true);
    expect(f.pulls).toEqual([]);
  });
  it.each(["color", "description"])("retires a %s change reverted to main, then opens a fresh PR for another edit", async field => {
    const f = aligned(), original = f.live[0][field];
    f.live[0][field] = field === "color" ? "112233" : "temporary description";
    await reconcileReference({ api: f.api, apply: true, now: () => 123 });
    const branch = f.pulls[0].head.ref, head = f.refs[branch];
    f.live[0][field] = original;
    f.api.mockClear();
    expect((await reconcileReference({ api: f.api })).disposition).toBe("would-retire");
    expect(f.api.mock.calls.every(([method]) => method === "GET")).toBe(true);
    expect((await reconcileReference({ api: f.api, apply: true })).disposition).toBe("retired");
    expect(f.pulls[0].state).toBe("closed");
    expect(f.comments).toEqual([{ body: expect.stringContaining("reference labels now match the accepted manifest") }]);
    expect(f.api.mock.calls.filter(([method]) => method !== "GET").map(([method, route]) => [method, route])).toEqual([
      ["POST", `${prefix}/issues/1/comments`], ["PATCH", `${prefix}/pulls/1`],
    ]);
    expect(f.refs[branch]).toBe(head); // No pointless revert commit and no branch deletion.
    f.live[0][field] = field === "color" ? "334455" : "later description";
    expect((await reconcileReference({ api: f.api, apply: true, now: () => 124 })).disposition).toBe("published");
    expect(f.pulls).toHaveLength(2);
    expect(f.pulls[1].head.ref).toBe("chore/reference-labels-124");
  });
  it.each([false, true])("accepts a previously generated empty diff; a new edit=%s determines reuse versus retirement", async newEdit => {
    const f = aligned(); f.live[0].color = "112233";
    await reconcileReference({ api: f.api, apply: true, now: () => 123 });
    // Simulate the prior publisher's trusted revert commit, which left an empty PR open.
    const head = f.refs[f.pulls[0].head.ref];
    f.manifests[head] = structuredClone(f.manifests[f.refs.trunk]);
    f.messages.push(f.messages[0]);
    f.live[0].color = newEdit ? "334455" : definitions.labels["under-review"].color;
    const result = await reconcileReference({ api: f.api, apply: true });
    expect(result.disposition).toBe(newEdit ? "published" : "retired");
    expect(f.pulls).toHaveLength(1);
    expect(f.pulls[0].state === "closed").toBe(!newEdit);
  });
  it.each([false, true])("after a merged PR, deleted branch=%s, uses accepted main and opens a fresh PR only for a new edit", async deleted => {
    const f = aligned(); f.live[0].description = "accepted description";
    await reconcileReference({ api: f.api, apply: true, now: () => 123 });
    const branch = f.pulls[0].head.ref, accepted = f.manifests[f.refs[branch]];
    f.refs.trunk = "f".repeat(40); f.manifests[f.refs.trunk] = structuredClone(accepted);
    Object.assign(f.pulls[0], { state: "closed", merged: true });
    if (deleted) delete f.refs[branch];
    f.api.mockClear();
    expect((await reconcileReference({ api: f.api, apply: true })).disposition).toBe("unchanged");
    expect(f.api.mock.calls.every(([method]) => method === "GET")).toBe(true);
    f.live[0].description = "next description";
    const result = await reconcileReference({ api: f.api, apply: true, now: () => 124 });
    expect(result.disposition).toBe("published");
    expect(result.manifest.labels["under-review"].previousNames).toEqual(accepted.labels["under-review"].previousNames);
    expect(f.pulls[1].head.ref).toBe("chore/reference-labels-124");
  });
  it("fails visibly without writes when an open PR's branch is missing, and recovers after the person closes it", async () => {
    const f = fake(); await reconcileReference({ api: f.api, apply: true, now: () => 123 });
    delete f.refs[f.pulls[0].head.ref]; f.api.mockClear();
    await expect(reconcileReference({ api: f.api, apply: true })).rejects.toMatchObject({ status: 404 });
    expect(f.api.mock.calls.every(([method]) => method === "GET")).toBe(true);
    f.pulls[0].state = "closed";
    expect((await reconcileReference({ api: f.api, apply: true, now: () => 124 })).disposition).toBe("published");
    expect(f.pulls[1].head.ref).toBe("chore/reference-labels-124");
  });
  it("leaves a branch orphaned by PR-creation failure untouched and publishes a fresh branch/PR on the next event", async () => {
    const f = fake();
    const failed = async (method, route, body?) => {
      if (method === "POST" && route.endsWith("/pulls")) throw new Error("PR creation denied");
      return f.api(method, route, body);
    };
    await expect(reconcileReference({ api: failed, apply: true, now: () => 123 })).rejects.toThrow("creation denied");
    const orphan = f.refs["chore/reference-labels-123"];
    expect(orphan).toBeTruthy(); expect(f.pulls).toHaveLength(0);
    expect((await reconcileReference({ api: f.api, apply: true, now: () => 124 })).disposition).toBe("published");
    expect(f.refs["chore/reference-labels-123"]).toBe(orphan);
    expect(f.pulls[0].head.ref).toBe("chore/reference-labels-124");
  });

  it("creates a different branch after a previous PR closes", async () => {
    const f = fake(); await reconcileReference({ api: f.api, apply: true, now: () => 123 });
    f.pulls[0].state = "closed";
    await reconcileReference({ api: f.api, apply: true, now: () => 124 });
    expect(f.pulls.map(pull => pull.head.ref)).toEqual(["chore/reference-labels-123", "chore/reference-labels-124"]);
  });
  it("blocks manual branch edits and live/head races before writes", async () => {
    const f = fake(); await reconcileReference({ api: f.api, apply: true });
    f.messages.push("manual edit"); f.api.mockClear();
    await expect(reconcileReference({ api: f.api, apply: true })).rejects.toThrow("manual");
    expect(f.api.mock.calls.every(([method]) => method === "GET")).toBe(true);
    const g = fake(); let listings = 0;
    const api = vi.fn(async (method, route, body?) => {
      if (route.includes("/labels?") && ++listings === 2) g.live[0].name = "Changed concurrently";
      return g.api(method, route, body);
    });
    await expect(reconcileReference({ api, apply: true })).rejects.toThrow("changed during");
    expect(api.mock.calls.every(([method]) => method === "GET")).toBe(true);
  });
  it("ignores unrelated events and surfaces denied/missing references without writes", async () => {
    const f = fake();
    expect((await reconcileReference({ api: f.api, apply: true, event: event(f.live, { label: { id: 1 } }) })).disposition).toBe("unmanaged");
    expect(f.api.mock.calls.every(([method]) => method === "GET")).toBe(true);
    f.live.pop();
    await expect(reconcileReference({ api: f.api, apply: true })).rejects.toThrow("missing");
    expect(f.api.mock.calls.every(([method]) => method === "GET")).toBe(true);
    await expect(reconcileReference({ api: async () => { throw new Error("denied"); }, apply: true })).rejects.toThrow("denied");
  });
  it("has a valid delivered body and a trusted isolated event workflow with no label/default-branch writes", async () => {
    // Exercise the same public validator as the delivery bot.
    expect(inspectDeliveryBody(referenceBody, { final: true }).ok).toBe(true);
    const workflow = await readFile(".github/workflows/reference-labels.yml", "utf8");
    expect(workflow).toContain("types: [edited, created, deleted]");
    expect(workflow).toContain("cancel-in-progress: false");
    expect(workflow).toContain("ref: ${{ github.event.repository.default_branch }}");
    expect(workflow).toContain("permission-contents: write");
    expect(workflow).toContain("permission-pull-requests: write");
    expect(workflow).not.toMatch(/permission-issues|git push|gh pr merge|github.event.label.name/);
  });
  it("rejects untrusted automation or a fallback write credential, and emits safe warnings", async () => {
    const report = vi.fn(), api = vi.fn();
    expect(await referenceAutomationMain({ environment: {}, api, report })).toBe(1);
    expect(await referenceAutomationMain({ environment: { GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: repository, GITHUB_EVENT_NAME: "workflow_dispatch", REFERENCE_APPLY: "true", GH_TOKEN: "fallback" }, api, report })).toBe(1);
    expect(api).not.toHaveBeenCalled();
    expect(report).toHaveBeenCalledWith(expect.stringContaining("::warning::"));
  });
});
