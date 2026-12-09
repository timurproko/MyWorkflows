import { readFile } from "node:fs/promises";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import { allHeadChecksResult } from "../scripts/ready-label-policy.mjs";
import { supersedingJob } from "../scripts/review-label-supersession.mjs";

const load = async (path: string) => parse(await readFile(path, "utf8"));

describe("queued current-state assignment writer with successful supersession", () => {
  it("keeps running work and queues wake-ups instead of cancelling them into red checks", async () => {
    const labels = await load(".github/workflows/review-labels.yml");
    const writer = labels.jobs["review-label-reconciliation"];
    expect(writer.concurrency).toEqual({ group: "delivery-review-label-reconciliation-${{ github.repository }}-${{ matrix.pr }}", queue: "max", "cancel-in-progress": false });
    // xrbuild #152/#154/#157: native pending replacement concluded the older wake-up as a cancelled check.
    const names = writer.steps.map((step: any) => step.name);
    const yieldStep = writer.steps.find((step: any) => step.id === "yield");
    expect(yieldStep.run).toBe("node scripts/review-label-supersession.mjs");
    expect(yieldStep.env).toEqual({ GH_TOKEN: "${{ github.token }}", READINESS_PR_NUMBER: "${{ matrix.pr }}", DELIVERY_LABELS_ENABLED: "${{ vars.DELIVERY_LABELS_ENABLED }}" });
    expect(names.indexOf(yieldStep.name)).toBeLessThan(names.indexOf("Install trusted validation dependencies without hooks"));
    for (const step of writer.steps.slice(names.indexOf(yieldStep.name) + 1)) expect(step.if).toContain("steps.yield.outputs.superseded != 'true'");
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
  it("queued wake-ups yield to a newer queued one; only the newest evaluates the latest state", () => {
    // FIFO queue model of the group: the running job checks the other unfinished same-PR jobs.
    const name = (pr: number) => `review-labels / Reconcile managed review labels (advisory) (${pr})`;
    const queue = [{ run_id: 1, name: name(7), status: "in_progress" }, { run_id: 2, name: name(7), status: "queued" },
      { run_id: 3, name: name(7), status: "waiting" }, { run_id: 4, name: name(8), status: "queued" }];
    const evaluated: number[] = [];
    let state = 1;
    while (queue.some(job => job.name === name(7))) {
      const current = queue.findIndex(job => job.name === name(7));
      const job = queue[current]; job.status = "in_progress";
      if (!supersedingJob(queue, { runId: job.run_id, pr: 7 })) evaluated.push(job.run_id), state = 3;
      queue.splice(current, 1);
    }
    expect(evaluated).toEqual([3]);
    expect(state).toBe(3);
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
