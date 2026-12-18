import { readFile } from "node:fs/promises";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import { allHeadChecksResult } from "../scripts/ready-label-policy.mjs";

const load = async (path: string) => parse(await readFile(path, "utf8"));

describe("native multi-pending review-label queues", () => {
  it("serializes the live-state writer per PR without replacing normal pending work", async () => {
    const labels = await load(".github/workflows/review-labels.yml");
    const writer = labels.jobs["review-label-reconciliation"];
    expect(writer.concurrency).toEqual({ group: "delivery-review-label-reconciliation-${{ github.repository }}-${{ matrix.pr }}", queue: "max", "cancel-in-progress": false });
    expect(labels.concurrency).toBeUndefined();
    expect(labels.jobs.discover.concurrency).toBeUndefined();
    expect(writer.needs).toEqual(["discover", "capture"]);
    expect(writer.if).toContain("needs.capture.outputs.ok == 'true'");
    expect(writer.steps.find((step: any) => step.env?.LABELS_OPERATION === "ready").env.READINESS_LIVE_STATE).toBe("true");
    expect(JSON.stringify(writer)).not.toContain("coalesce-ready-labels");
  });
  it("capture cannot be replaced by a level-triggered completion", async () => {
    const labels = await load(".github/workflows/review-labels.yml"), delivery = await load(".github/workflows/delivery.yml");
    expect(labels.jobs.capture.concurrency).toMatchObject({ queue: "max", "cancel-in-progress": false });
    expect(labels.jobs.capture.concurrency.group).not.toBe(labels.jobs["review-label-reconciliation"].concurrency.group);
    expect(delivery.jobs.readiness.concurrency.group).toBe(labels.jobs.capture.concurrency.group);
    expect(delivery.jobs.readiness.name).toBe("Capture delivery push evidence (advisory)");
    expect(JSON.stringify(delivery.jobs.readiness)).not.toMatch(/LABELS_OPERATION.*ready|run-label-automation/);
    expect(delivery.jobs["review-label-cleanup"].concurrency.group).not.toBe(labels.jobs["review-label-reconciliation"].concurrency.group);
  });
  it.each(["capture", "review-label-reconciliation"])("drains a same-PR %s burst without any cancelled conclusions", async job => {
    const { jobs } = await load(".github/workflows/review-labels.yml");
    // Model GitHub admission below its max-queue limit, using the actual YAML.
    // A is running while C, D and the older B reach the group, in that order.
    function burst(queue?: string) {
      const pending: string[] = [];
      const cancelled: string[] = [];
      for (const event of ["C", "D", "B"]) {
        if (queue !== "max" && pending.length) cancelled.push(pending.shift()!);
        pending.push(event);
      }
      return { successful: ["A", ...pending], cancelled };
    }
    expect(burst()).toEqual({ successful: ["A", "B"], cancelled: ["C", "D"] });
    const { successful, cancelled } = burst(jobs[job].concurrency.queue);
    expect(cancelled).toEqual([]);
    expect(successful).toEqual(["A", "C", "D", "B"]);

    if (job === "review-label-reconciliation") {
      // Earlier attempts have settled; the final writer can qualify even in
      // proven-zero-context repositories without exempting any other check.
      const at = "2026-12-04T10:00:00Z";
      const ci = { id: 1, name: "CI", app: { id: 15368 }, started_at: at, status: "completed", conclusion: "success" };
      const checks = successful.map((_, index) => ({ ...ci, id: index + 2, name: `review-labels / ${jobs[job].name} (1)` }));
      const final = { ...checks.at(-1)!, status: "in_progress", conclusion: null };
      expect(allHeadChecksResult([ci, ...checks.slice(0, -1), final], [], final.id, ci.id).green).toBe(true);
      expect(allHeadChecksResult([ci, ...checks], [], null, ci.id).green).toBe(true);
    }
  });
  it("same-named superseded checks do not broaden the zero-context self-check exclusion", () => {
    const at = "2026-12-04T10:00:00Z";
    const ci = { id: 1, name: "CI", app: { id: 15368 }, started_at: at, status: "completed", conclusion: "success" };
    const obsolete = { ...ci, id: 2, name: "review-labels / Reconcile managed review labels (advisory) (1)", conclusion: "cancelled" };
    const current = { ...obsolete, id: 3, status: "in_progress", conclusion: null };
    expect(allHeadChecksResult([ci, obsolete, current], [], 3, 1).green).toBe(true);
    expect(allHeadChecksResult([ci, obsolete, current, { ...obsolete, id: 4, name: "Other advisory" }], [], 3, 1).green).toBe(false);
  });
});
