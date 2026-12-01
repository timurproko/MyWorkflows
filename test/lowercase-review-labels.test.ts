import { describe, expect, it, vi } from "vitest";
import bootstrap from "./fixtures/bootstrap-labels.json";
import { folded, labelMetadata, REFERENCE_REPOSITORY, syncLabels, validateManifest } from "../scripts/repository-labels.mjs";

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
