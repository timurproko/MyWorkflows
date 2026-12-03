import { describe, expect, it, vi } from "vitest";
import bootstrap from "./fixtures/bootstrap-labels.json";
import fourStage from "./fixtures/four-stage-labels.json";
const fixedPalette = async () => structuredClone(fourStage);
import { labelMetadata, syncLabels } from "../scripts/repository-labels.mjs";
import { managedReviewNames } from "../scripts/review-label-cleanup.mjs";
import { reconcileReferenceManifest } from "../scripts/reference-labels.mjs";

describe("four-stage palette", () => {
  it("reserves green for Ready, retains old identities and enumerates its aliases", async () => {
    const m = await fixedPalette();
    expect(m.labels["review-approved"].color).toBe("0969da");
    expect(m.labels["merge-ready"]).toMatchObject({ name: "ready", color: "1a7f37", previousNames: [] });
    expect(new Set(Object.values(m.labels).map((l: any) => l.color)).size).toBe(4);
    expect(managedReviewNames(m)).toContain("ready");
    m.labels["merge-ready"].previousNames.push("Ready");
    expect(managedReviewNames(m)).toContain("Ready");
  });
  it("creates Ready and recolours Approved automatically in consumers without replacing assignments", async () => {
    const m = await fixedPalette();
    const api = vi.fn(async (method: string) => method === "GET" ? Object.values(m.labels).filter((l: any) => l.name !== "ready").map((l: any) => ({ ...labelMetadata(l), color: l.name === "approved" ? "1a7f37" : l.color })) : {});
    await syncLabels({ repository: "owner/repo", api, manifest: m, apply: true });
    expect(api.mock.calls.filter(([method]) => method !== "GET")).toEqual([
      ["PATCH", "repos/owner/repo/labels/approved", { color: "0969da", description: "" }],
      ["POST", "repos/owner/repo/labels", { name: "ready", color: "1a7f37", description: "" }],
    ]);
  });
  it("only bootstraps absent source definitions, never adopts a same-name label", async () => {
    const m = await fixedPalette(), live = Object.values(m.labels).filter((l: any) => l.reference).map((l: any) => ({ ...l.reference, node_id: l.reference.nodeId }));
    const api = vi.fn(async (method: string, route: string) => method !== "GET" ? {} : route.includes("/pulls?") ? [] : live);
    expect((await syncLabels({ repository: "timurproko/MyWorkflows", api, manifest: m })).labels.find((l: any) => l.key === "merge-ready").action).toBe("create");
    live.push({ ...m.labels["merge-ready"], id: 99, node_id: "arbitrary" });
    expect((await syncLabels({ repository: "timurproko/MyWorkflows", api, manifest: m, apply: true })).labels.find((l: any) => l.key === "merge-ready").action).toBe("reference-drift");
    expect(api.mock.calls.filter(([method, route]) => method === "POST" && route.endsWith("/labels"))).toHaveLength(0);
  });
  it("binds a declared new role only from the configured App's signed created event", () => {
    const m: any = structuredClone(bootstrap);
    m.labels["merge-ready"] = { name: "ready", color: "1a7f37", description: "", previousNames: [] };
    const created = { ...m.labels["merge-ready"], id: 999, node_id: "NEW_ID" };
    const live = [...Object.values(bootstrap.labels).map((l: any) => ({ ...l.reference, node_id: l.reference.nodeId })), created];
    const event = { action: "created", repository: { full_name: "timurproko/MyWorkflows" }, label: created, sender: { type: "Bot", login: "delivery[bot]" } };
    const result = reconcileReferenceManifest({ manifest: m, live, event, bootstrapActor: "delivery[bot]" });
    expect(result.manifest.labels["merge-ready"].reference).toMatchObject({ id: 999, nodeId: "NEW_ID" });
    expect(reconcileReferenceManifest({ manifest: m, live, event }).manifest).toEqual(m);
    expect(reconcileReferenceManifest({ manifest: m, live, event: { ...event, sender: { type: "User", login: "delivery[bot]" } }, bootstrapActor: "delivery[bot]" }).manifest).toEqual(m);
    expect(reconcileReferenceManifest({ manifest: m, live }).manifest.labels["merge-ready"].reference).toBeUndefined();
    expect(() => reconcileReferenceManifest({ manifest: m, live: live.slice(0, -1), event, bootstrapActor: "delivery[bot]" })).toThrow("missing");
    expect(reconcileReferenceManifest({ manifest: m, live, pendingManifest: result.manifest }).manifest.labels["merge-ready"].reference.id).toBe(999);
  });
});
