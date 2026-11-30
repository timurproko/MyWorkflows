import { describe, expect, it, vi } from "vitest";
import definitions from "./fixtures/bootstrap-labels.json";
import { syncLabels, validateManifest } from "../scripts/repository-labels.mjs";
import { managedReviewNames } from "../scripts/review-label-cleanup.mjs";

const repository = "owner/consumer";
const robot = { review: "\u{1F916} Review", approved: "\u{1F916} Approved", build: "\u{1F916} Build", rework: "\u{1F916} Rework" };
function fake(initial: any[]) {
  const labels = structuredClone(initial);
  const api = vi.fn(async (method: string, path: string, body?: any) => {
    if (method === "GET") return labels;
    const label = labels.find((item: any) => item.name === decodeURIComponent(path.split("/").at(-1)!));
    if (method === "PATCH") { Object.assign(label, { color: body.color, description: body.description, name: body.new_name ?? label.name }); return label; }
    if (method === "POST") { const result = { ...body, id: 100 + labels.length }; labels.push(result); return result; }
    throw new Error("no DELETE or assignment writes allowed");
  });
  return { api, labels, writes: () => api.mock.calls.filter(([method]) => method !== "GET") };
}
const robotLabels = (build = robot.build) => [
  { id: 11, name: robot.review, color: "840479", description: "", assignments: [3] },
  { id: 12, name: robot.approved, color: "1a7f37", description: "", assignments: [1, 2] },
  { id: 13, name: build, color: "9a6700", description: "", assignments: [4] },
  { id: 14, name: "bug", color: "d73a4a", description: "Something isn't working" },
];

// The suite must pass against any published reference manifest (test/generated-palettes.mjs), so the
// plain-text migration is modelled on the fixed bootstrap fixture instead of reading labels/base.json.
const plain = { "under-review": "Review", "review-approved": "Approved", "review-changes-needed": "Build" };
const loadBaseLabels = async () => {
  const manifest = structuredClone(definitions) as any;
  for (const [key, name] of Object.entries(plain)) {
    const label = manifest.labels[key];
    label.previousNames = [label.name, ...label.previousNames];
    label.name = name;
  }
  return validateManifest(manifest);
};

describe("plain-text review label names", () => {
  it("renames to plain names with unchanged colours and the robot names as previous names", async () => {
    const { labels } = await loadBaseLabels();
    expect(Object.fromEntries(Object.entries(labels).map(([key, label]: [string, any]) => [key, [label.name, label.color, label.description, label.previousNames]]))).toEqual({
      "under-review": ["Review", "840479", "", [robot.review, "\u{1F916} Under review"]],
      "review-approved": ["Approved", "1a7f37", "", [robot.approved]],
      "review-changes-needed": ["Build", "9a6700", "", [robot.build, robot.rework, "\u{1F916} Changes needed"]],
    });
    for (const label of Object.values(labels) as any[]) expect(label.name).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it.each([robot.build, robot.rework])("renames robot definitions (%s) in place, keeping ids and assignments, and is idempotent", async build => {
    const manifest = await loadBaseLabels();
    const f = fake(robotLabels(build));
    expect((await syncLabels({ repository, api: f.api, manifest })).labels.map(item => item.action)).toEqual(["rename", "rename", "rename"]);
    expect(f.writes()).toEqual([]);
    await syncLabels({ repository, api: f.api, manifest, apply: true });
    expect(f.labels.map(({ id, name, assignments }) => [id, name, assignments])).toEqual([
      [11, "Review", [3]], [12, "Approved", [1, 2]], [13, "Build", [4]], [14, "bug", undefined]]);
    expect(f.writes()).toEqual([
      ["PATCH", `repos/${repository}/labels/${encodeURIComponent(robot.review)}`, { new_name: "Review", color: "840479", description: "" }],
      ["PATCH", `repos/${repository}/labels/${encodeURIComponent(robot.approved)}`, { new_name: "Approved", color: "1a7f37", description: "" }],
      ["PATCH", `repos/${repository}/labels/${encodeURIComponent(build)}`, { new_name: "Build", color: "9a6700", description: "" }],
    ]);
    const again = fake(f.labels);
    expect((await syncLabels({ repository, api: again.api, manifest, apply: true })).labels.every(item => item.action === "unchanged")).toBe(true);
    expect(again.writes()).toEqual([]);
  });

  it("keeps the plain definition when both forms exist and never deletes the robot one", async () => {
    const manifest = await loadBaseLabels();
    const f = fake([...robotLabels(), { id: 21, name: "Approved", color: "1a7f37", description: "", assignments: [9] }]);
    const result = await syncLabels({ repository, api: f.api, manifest, apply: true });
    expect(result.conflicts).toEqual([{ key: "review-approved", kept: "Approved", preserved: [robot.approved] }]);
    expect(f.labels.find(label => label.id === 12)).toMatchObject({ name: robot.approved, assignments: [1, 2] });
    expect(f.labels.find(label => label.id === 21)).toMatchObject({ name: "Approved", assignments: [9] });
    expect(f.writes().map(([method, path]) => [method, decodeURIComponent(path.split("/").at(-1)!)])).toEqual([["PATCH", robot.review], ["PATCH", robot.build]]);
  });

  it("lets every review-label matcher accept both the plain and the robot names", async () => {
    const names = managedReviewNames(await loadBaseLabels());
    for (const name of ["Review", "Approved", "Build", robot.review, robot.approved, robot.build, robot.rework]) expect(names).toContain(name);
  });
});
