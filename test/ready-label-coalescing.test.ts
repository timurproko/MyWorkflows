import { readFile } from "node:fs/promises";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import { allHeadChecksResult } from "../scripts/ready-label-policy.mjs";

const load = async (path: string) => parse(await readFile(path, "utf8"));

describe("native single-pending current-state assignment writer", () => {
  it("keeps running work, replaces pending work and has no FIFO backlog", async () => {
    const labels = await load(".github/workflows/review-labels.yml");
    const writer = labels.jobs["review-label-reconciliation"];
    expect(writer.concurrency).toEqual({ group: "delivery-review-label-reconciliation-${{ github.repository }}-${{ matrix.pr }}", "cancel-in-progress": false });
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
  it("A finishes; C replaces pending B; a later-discovered old event still reads the latest state", () => {
    // GitHub's configured single-pending semantics, not an arrival-order stage
    // policy: the survivor is a wake-up and reads current state, even in reverse
    // discovery order. Runner tests cover the corresponding real live snapshots.
    let active = "A", pending: string | null = null, state = 1;
    const enqueue = (value: string) => { pending = value; };
    enqueue("B"); state = 2; enqueue("C"); state = 3;
    expect(active).toBe("A"); expect(pending).toBe("C");
    const observed = [state]; active = pending!; pending = null; observed.push(state);
    expect(active).toBe("C"); expect(observed).toEqual([3, 3]);
    enqueue("old-event-discovered-late"); expect(state).toBe(3);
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
