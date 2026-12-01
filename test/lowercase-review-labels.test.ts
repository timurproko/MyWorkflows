import { describe, expect, it, vi } from "vitest";
import bootstrap from "./fixtures/bootstrap-labels.json";
import { folded, labelMetadata, REFERENCE_REPOSITORY, syncLabels, validateManifest } from "../scripts/repository-labels.mjs";
import { cleanupClosedReviewLabels, managedReviewNames } from "../scripts/review-label-cleanup.mjs";
import { latestReviewAssignment, reconcileReviewLabels } from "../scripts/review-label-reconciliation.mjs";
import { sweepReviewLabels } from "../scripts/review-label-sweep.mjs";
import { reconcileReferenceManifest } from "../scripts/reference-labels.mjs";
import { GITHUB_DEFAULT_LABELS, pruneDefaultLabels } from "../scripts/prune-default-labels.mjs";

const repository = "owner/consumer";
const capitals = ["Review", "Approved", "Build"];
// Fixed historical fixture, never labels/base.json: reference UI palettes may change independently.
function manifest() {
  const value = structuredClone(bootstrap);
  Object.values(value.labels).forEach((label, index) => {
    label.previousNames = [capitals[index], label.name, ...label.previousNames];
    label.name = capitals[index].toLowerCase();
    label.reference.name = capitals[index];
  });
  return validateManifest(value);
}
function definitions(names = capitals) {
  return Object.values(manifest().labels).map((label, index) => ({
    ...labelMetadata(label), name: names[index], id: label.reference.id, node_id: label.reference.nodeId, assignments: [index + 1],
  }));
}
// Model GitHub's case-insensitive definition lookup/uniqueness, including PATCH to one's own new casing.
function fake(initial = definitions(), { pending = false } = {}) {
  const labels = structuredClone(initial);
  const api = vi.fn(async (method: string, route: string, body?: any) => {
    if (method === "GET" && route.includes("/pulls?")) return pending
      ? [{ head: { ref: "chore/reference-labels-123", repo: { full_name: REFERENCE_REPOSITORY } } }] : [];
    if (method === "GET" && route.includes("/labels?")) return structuredClone(labels);
    const name = decodeURIComponent(route.split("/").at(-1)!);
    const item = labels.find(label => folded(label.name) === folded(name));
    if (method === "GET" && item) return structuredClone(item);
    if (method === "PATCH" && item) {
      const nextName = body.new_name ?? item.name;
      if (labels.some(label => label.id !== item.id && folded(label.name) === folded(nextName))) throw new Error("422 already_exists");
      Object.assign(item, { name: nextName, color: body.color, description: body.description });
      return structuredClone(item);
    }
    if (method === "POST") {
      if (labels.some(label => folded(label.name) === folded(body.name))) throw new Error("422 already_exists");
      const created = { ...body, id: 100 + labels.length, assignments: [] };
      labels.push(created); return created;
    }
    throw new Error(`unexpected ${method} ${route}; definition DELETE and assignment writes forbidden`);
  });
  return { api, labels, writes: () => api.mock.calls.filter(([method]) => method !== "GET") };
}
const variants = [
  ["review", "approved", "build"], capitals,
  ["🤖 Review", "🤖 Approved", "🤖 Build"],
  ["🤖 Under review", "🤖 Approved", "🤖 Rework"],
  ["review", "Approved", "🤖 Changes needed"],
];
const pull = (state = "closed") => ({ number: 7, state, base: { repo: { full_name: repository } } });
const addition = (name: string, id: number) => ({ event: "labeled", id, label: { name }, created_at: `2026-01-01T00:00:0${id}Z` });
function assignments(initial: string[], { state = "closed", events = [], renameOnDelete = false }: { state?: string; events?: any[]; renameOnDelete?: boolean } = {}) {
  const names = [...initial, "unrelated"];
  const api = vi.fn(async (method: string, route: string) => {
    if (method === "GET" && route.includes("/pulls?")) return [pull(state)];
    if (method === "GET" && route.endsWith("/pulls/7")) return pull(state);
    if (method === "GET" && route.includes("/issues/7/labels?")) return names.map(name => ({ name }));
    if (method === "GET" && route.includes("/issues/7/events?")) return events;
    if (method === "DELETE" && route.includes("/issues/7/labels/")) {
      const name = decodeURIComponent(route.split("/").at(-1)!);
      expect(name).not.toBe("unrelated");
      const index = names.indexOf(name);
      if (renameOnDelete) {
        renameOnDelete = false; names[index] = name.toLowerCase();
        throw Object.assign(new Error("renamed concurrently"), { status: 404 });
      }
      if (index < 0) throw new Error("duplicate deletion");
      names.splice(index, 1); return null;
    }
    throw new Error(`unexpected ${method} ${route}`);
  });
  return { api, names, writes: () => api.mock.calls.filter(([method]) => method !== "GET") };
}

describe("lowercase stage label migration", () => {
  it("keeps metadata and capitalised reference snapshots, with capitalised aliases before robot history", () => {
    expect(Object.values(manifest().labels).map(label => [label.name, label.color, label.description, label.previousNames, label.reference.name])).toEqual([
      ["review", "840479", "", ["Review", "🤖 Review", "🤖 Under review"], "Review"],
      ["approved", "1a7f37", "", ["Approved", "🤖 Approved"], "Approved"],
      ["build", "9a6700", "", ["Build", "🤖 Build", "🤖 Rework", "🤖 Changes needed"], "Build"],
    ]);
  });

  it.each([
    ["capitalised", capitals],
    ["robot", ["🤖 Review", "🤖 Approved", "🤖 Build"]],
    ["older robot", ["🤖 Under review", "🤖 Approved", "🤖 Rework"]],
    ["mixed", ["Review", "approved", "🤖 Changes needed"]],
  ])("renames %s definitions once, preserving ids and assignments without false conflicts", async (_, names) => {
    const value = manifest(), original = definitions(names as string[]), f = fake(original);
    const dry = await syncLabels({ repository, manifest: value, api: f.api });
    expect(dry.conflicts).toBeUndefined();
    expect(f.writes()).toEqual([]);
    const result = await syncLabels({ repository, manifest: value, api: f.api, apply: true });
    expect(result.conflicts).toBeUndefined();
    expect(f.labels).toEqual(original.map((label, index) => ({ ...label, name: capitals[index].toLowerCase() })));
    expect(f.writes()).toEqual(original.filter(label => label.name !== label.name.toLowerCase()).map(label => [
      "PATCH", `repos/${repository}/labels/${encodeURIComponent(label.name)}`,
      { new_name: capitals[original.indexOf(label)].toLowerCase(), color: label.color, description: "" },
    ]));
    f.api.mockClear();
    expect((await syncLabels({ repository, manifest: value, api: f.api, apply: true })).labels.map(label => label.action)).toEqual(["unchanged", "unchanged", "unchanged"]);
    expect(f.writes()).toEqual([]);
  });

  it("leaves already-lowercase definitions alone, without seeing their capitalised aliases as collisions", async () => {
    const f = fake(definitions(["review", "approved", "build"]));
    expect((await syncLabels({ repository, manifest: manifest(), api: f.api, apply: true })).labels.map(label => label.action)).toEqual(["unchanged", "unchanged", "unchanged"]);
    expect(f.writes()).toEqual([]);
  });

  it("creates lowercase definitions when none exist and is then idempotent", async () => {
    const f = fake([]);
    expect((await syncLabels({ repository, manifest: manifest(), api: f.api, apply: true })).labels.map(label => label.action)).toEqual(["create", "create", "create"]);
    expect(f.writes().every(([method]) => method === "POST")).toBe(true);
    expect(f.labels.map(label => label.name)).toEqual(["review", "approved", "build"]);
    f.api.mockClear();
    await syncLabels({ repository, manifest: manifest(), api: f.api, apply: true });
    expect(f.writes()).toEqual([]);
  });

  it("preserves and reports genuinely distinct robot definitions when lowercase definitions already exist", async () => {
    const current = definitions(["review", "approved", "build"]);
    const robots = definitions(["🤖 Review", "🤖 Approved", "🤖 Build"]).map((label, index) => ({ ...label, id: 20 + index }));
    const f = fake([...current, ...robots]);
    const result = await syncLabels({ repository, manifest: manifest(), api: f.api, apply: true });
    expect(result.conflicts).toEqual(Object.keys(manifest().labels).map((key, index) => ({ key, kept: current[index].name, preserved: [robots[index].name] })));
    expect(f.labels).toEqual([...current, ...robots]);
    expect(f.writes()).toEqual([]);
  });

  it("rejects an impossible old/new case-duplicate listing before writes", async () => {
    const f = fake([...definitions(), { ...definitions()[0], name: "review", id: 1 }]);
    await expect(syncLabels({ repository, manifest: manifest(), api: f.api, apply: true })).rejects.toThrow("invalid or repeated label");
    expect(f.writes()).toEqual([]);
  });

  it("still fails closed for unlisted casing and cross-role collisions", async () => {
    const f = fake(definitions(["REVIEW", "Approved", "Build"]));
    await expect(syncLabels({ repository, manifest: manifest(), api: f.api, apply: true })).rejects.toThrow("collides");
    expect(f.writes()).toEqual([]);
    const value = manifest(); value.labels["review-approved"].previousNames.push("REVIEW");
    expect(() => validateManifest(value)).toThrow("invalid base-label manifest");
  });
});

describe("lowercase reference identities and publication", () => {
  it("renames the capitalised reference ids in place, then publishes snapshots without losing case aliases", async () => {
    const value = manifest(), original = definitions(), f = fake(original);
    expect((await syncLabels({ repository: REFERENCE_REPOSITORY, manifest: value, api: f.api, apply: true })).labels.map(label => label.action)).toEqual(["rename", "rename", "rename"]);
    expect(f.labels).toEqual(original.map((label, index) => ({ ...label, name: capitals[index].toLowerCase() })));
    expect(f.writes().map(([method, route, body]) => [method, decodeURIComponent(route.split("/").at(-1)!), body.new_name])).toEqual([
      ["PATCH", "Review", "review"], ["PATCH", "Approved", "approved"], ["PATCH", "Build", "build"],
    ]);
    const event = { action: "edited", repository: { full_name: REFERENCE_REPOSITORY }, label: f.labels[0], changes: { name: { from: "Review" } } };
    const published = reconcileReferenceManifest({ manifest: value, live: f.labels, event });
    expect(published.disposition).toBe("reconciled");
    Object.values(published.manifest.labels).forEach((label, index) => {
      expect(label.reference).toEqual({ ...value.labels[Object.keys(value.labels)[index]].reference, name: capitals[index].toLowerCase() });
      expect(label.previousNames).toEqual(Object.values(value.labels)[index].previousNames);
      expect(label.previousNames).not.toContain(label.name);
    });
    expect(reconcileReferenceManifest({ manifest: published.manifest, pendingManifest: published.manifest, live: f.labels, event }).disposition).toBe("unchanged");
    f.api.mockClear();
    expect((await syncLabels({ repository: REFERENCE_REPOSITORY, manifest: published.manifest, api: f.api, apply: true })).labels.every(label => label.action === "unchanged")).toBe(true);
    expect(f.writes()).toEqual([]);
  });

  it("keeps remaining lowercase requests through a partial reference rename and pending publication", async () => {
    const value = manifest(), live = definitions(["review", "Approved", "Build"]);
    const event = { action: "edited", repository: { full_name: REFERENCE_REPOSITORY }, label: live[0], changes: { name: { from: "Review" } } };
    const partial = reconcileReferenceManifest({ manifest: value, live, event }).manifest;
    expect(Object.values(partial.labels).map(label => [label.name, label.reference.name])).toEqual([
      ["review", "review"], ["approved", "Approved"], ["build", "Build"],
    ]);
    const pending = fake(live, { pending: true });
    expect((await syncLabels({ repository: REFERENCE_REPOSITORY, manifest: partial, api: pending.api, apply: true })).labels.map(label => label.action)).toEqual(["unchanged", "reference-drift", "reference-drift"]);
    expect(pending.writes()).toEqual([]);
    const resumed = fake(live);
    expect((await syncLabels({ repository: REFERENCE_REPOSITORY, manifest: partial, api: resumed.api, apply: true })).labels.map(label => label.action)).toEqual(["unchanged", "rename", "rename"]);
  });

  it.each(["id", "node_id", "color", "description"])("does not overwrite reference %s drift", async field => {
    const f = fake();
    (f.labels[0] as any)[field] = field === "id" ? 123 : field === "color" ? "ffffff" : "drift";
    expect((await syncLabels({ repository: REFERENCE_REPOSITORY, manifest: manifest(), api: f.api, apply: true })).labels[0].action).toBe("reference-drift");
    expect(f.writes().some(([, route]) => route.endsWith("/Review"))).toBe(false);
  });
});

describe("lowercase managed-name consumers", () => {
  it("lists all exact lowercase, capitalised and robot spellings without folding away rename history", () => {
    const value = manifest(), names = managedReviewNames(value);
    expect(names).toEqual(Object.values(value.labels).flatMap(label => [label.name, ...label.previousNames]));
    for (const variant of variants) for (const name of variant) expect(names).toContain(name);
    expect(new Set(names).size).toBe(names.length);
  });

  it.each(variants.map(names => [names.join(", "), names]))("cleans closed assignments once and sweeps idempotently: %s", async (_, names) => {
    const value = manifest(), f = assignments(names as string[]);
    const report = await cleanupClosedReviewLabels({ repository, number: 7, manifest: value, api: f.api });
    expect(report).toEqual({ number: 7, disposition: "would-remove", names });
    expect(f.writes()).toEqual([]);
    expect((await sweepReviewLabels({ repository, manifest: value, api: f.api, apply: true, environment: {} })).pulls).toEqual([{ number: 7, disposition: "removed" }]);
    expect(f.names).toEqual(["unrelated"]);
    expect(f.writes()).toHaveLength(3);
    expect((await sweepReviewLabels({ repository, manifest: value, api: f.api, apply: true, environment: {} })).pulls).toEqual([{ number: 7, disposition: "absent" }]);
    expect(f.writes()).toHaveLength(3);
  });

  it("rescans after a case-only rename races cleanup instead of looping or missing the new spelling", async () => {
    const f = assignments(["Review"], { renameOnDelete: true });
    expect(await cleanupClosedReviewLabels({ repository, number: 7, manifest: manifest(), api: f.api, apply: true })).toEqual({ number: 7, disposition: "removed" });
    expect(f.writes().map(([, route]) => decodeURIComponent(route.split("/").at(-1)!))).toEqual(["Review", "review"]);
    expect(f.names).toEqual(["unrelated"]);
  });

  it.each(variants.map(names => [names.join(", "), names]))("reconciles all spellings while preserving the newest exact assignment: %s", async (_, names) => {
    const assigned = names as string[], events = assigned.map((name, index) => addition(name, index + 1));
    const f = assignments(assigned, { state: "open", events });
    const event = { action: "labeled", number: 7, repository: { full_name: repository }, pull_request: pull("open"), label: { name: assigned[0] } };
    const options = { repository, event, manifest: manifest(), api: f.api, enabled: "true" };
    expect(await reconcileReviewLabels(options)).toEqual({ number: 7, disposition: "reconciled", kept: assigned[2] });
    expect(f.names).toEqual([assigned[2], "unrelated"]);
    expect(f.writes()).toHaveLength(2);
    expect((await reconcileReviewLabels(options)).disposition).toBe("unchanged");
    expect(f.writes()).toHaveLength(2);
  });

  it("does not borrow event history across case spellings or a distinct robot alias", () => {
    const value = manifest();
    expect(latestReviewAssignment(["review", "approved"], [addition("Review", 9), addition("🤖 Review", 8), addition("approved", 1)], value).name).toBe("approved");
    expect(() => latestReviewAssignment(["review", "approved"], [addition("Review", 9), addition("Approved", 8)], value)).toThrow("lack labeled history");
  });

  it.each(["current", "previous", "reference"])("protects folded %s names even if they look like an unused GitHub default", async source => {
    const value = manifest();
    const label = value.labels["under-review"];
    if (source === "current") label.name = "BUG";
    if (source === "previous") label.previousNames.unshift("BUG");
    if (source === "reference") label.reference.name = "BUG";
    const f = fake([{ ...GITHUB_DEFAULT_LABELS.find(label => label.name === "bug")!, id: 1, default: true }] as any);
    expect(await pruneDefaultLabels({ repository, manifest: value, api: f.api, apply: true })).toMatchObject({ labels: [], preserved: ["bug"] });
    expect(f.writes()).toEqual([]);
    expect(f.api).toHaveBeenCalledTimes(1);
  });

  it.each(variants.map(names => [names.join(", "), names]))("never prunes stage definitions: %s", async (_, names) => {
    const f = fake(definitions(names as string[]));
    expect(await pruneDefaultLabels({ repository, manifest: manifest(), api: f.api, apply: true })).toMatchObject({ labels: [], preserved: names });
    expect(f.writes()).toEqual([]);
  });
});
