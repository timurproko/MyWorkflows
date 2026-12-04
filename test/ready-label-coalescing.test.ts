import { describe, expect, it, vi } from "vitest";
import { coalesceReadyLabels, coalescingMain } from "../scripts/coalesce-ready-labels.mjs";

const repository = "owner/repo";
const run = (id: number, extra = {}) => ({ id, run_attempt: 1, repository: { full_name: repository }, event: "workflow_run", status: "in_progress", conclusion: null,
  path: ".github/workflows/review-labels.yml", referenced_workflows: [{ path: "timurproko/MyWorkflows/.github/workflows/review-labels.yml@main", sha: "a".repeat(40) }], ...extra });
const job = (id: number, pr = 1, extra = {}) => ({ run_id: id, run_attempt: 1, status: "queued", name: `review-labels / Reconcile managed review labels (advisory) (${pr})`, ...extra });
function fixture(runs: any[], jobs: Record<number, any[]>) {
  const api = vi.fn(async (_method, path) => path.includes("/attempts/")
    ? { jobs: jobs[Number(/runs\/(\d+)/.exec(path)![1])] ?? [] } : { workflow_runs: runs });
  const check = (runId: number, number = 1) => coalesceReadyLabels({ repository, number, runId, api });
  return { api, check };
}

describe("successful per-PR pending supersession", () => {
  it("A may finish, B is superseded, C evaluates the latest state without cancellation", async () => {
    const runs: any[] = [run(1)]; const jobs = { 1: [job(1)], 2: [job(2)], 3: [job(3)] };
    const f = fixture(runs, jobs); let state = 1;
    const evaluated: number[] = [];
    expect(await f.check(1)).toEqual({ disposition: "evaluate" }); // A is now running.
    runs.push(run(2), run(3)); state = 3;
    evaluated.push(state); // A rereads live facts and finishes; never interrupted.
    expect(await f.check(2)).toEqual({ disposition: "superseded", by: 3 });
    expect(await f.check(3)).toEqual({ disposition: "evaluate" }); evaluated.push(state);
    expect(evaluated).toEqual([3, 3]);
    expect(f.api.mock.calls.every(([method]) => method === "GET")).toBe(true);
  });
  it("reverse discovery order cannot retire the final wake-up against a completed newer run", async () => {
    const f = fixture([run(3, { status: "completed", conclusion: "success" }), run(2)], { 2: [job(2)] });
    expect(await f.check(2)).toEqual({ disposition: "evaluate" });
    expect(await f.check(3)).toEqual({ disposition: "evaluate" });
  });
  it("does not depend on later traffic, or suppress the last wake-up at queue saturation", async () => {
    const f = fixture([run(101, { status: "completed", conclusion: "cancelled" }), run(100)], { 100: [job(100)] });
    expect(await f.check(1)).toEqual({ disposition: "superseded", by: 100 });
    expect(await f.check(100)).toEqual({ disposition: "evaluate" }); // Reads final state even if 101 overflowed.
  });
  it("isolates PRs and requires an actual pending same-PR writer, not discovery or capture", async () => {
    const f = fixture([run(3)], { 3: [job(3, 2), job(3, 1, { name: "review-labels / Capture immutable review evidence (advisory)" })] });
    expect(await f.check(1)).toEqual({ disposition: "evaluate" });
    expect(await f.check(1, 2)).toEqual({ disposition: "superseded", by: 3 });
  });
  it("coalesces across delivery fallback and closure with the same PR-scoped mutex", async () => {
    for (const name of ["Recompute merge readiness (advisory)", "Clear the closed pull request's managed review labels"]) {
      const f = fixture([run(3, { event: "pull_request_target", path: ".github/workflows/delivery.yml", pull_requests: [{ number: 1 }] })], { 3: [job(3, 1, { name: `delivery / ${name}` })] });
      expect(await f.check(1)).toEqual({ disposition: "superseded", by: 3 });
    }
  });
  it.each([
    { conclusion: "failure", status: "completed" }, { conclusion: "success", status: "completed" }, { event: "pull_request" },
    { repository: { full_name: "other/repo" } }, { path: ".github/workflows/untrusted.yml" }, { referenced_workflows: [] },
  ])("unproven or terminal candidates never suppress work: %j", async extra => {
    expect(await fixture([run(3, extra)], { 3: [job(3)] }).check(1)).toEqual({ disposition: "evaluate" });
  });
  it("excludes failed/skipped jobs and previous attempts", async () => {
    for (const extra of [{ status: "completed", conclusion: "failure" }, { status: "completed", conclusion: "skipped" }, { run_attempt: 2 }]) {
      expect(await fixture([run(3)], { 3: [job(3, 1, extra)] }).check(1)).toEqual({ disposition: "evaluate" });
    }
  });
  it("bounded or unavailable Actions discovery falls back to actual evaluation, not missing evidence", async () => {
    const report = vi.fn(); const api = vi.fn(async () => { throw Object.assign(new Error("denied"), { status: 403 }); });
    expect(await coalescingMain({ GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: repository, READINESS_PR_NUMBER: "1", GITHUB_RUN_ID: "1" }, { api, report })).toEqual({ disposition: "evaluate" });
    expect(report).toHaveBeenCalledWith(expect.stringContaining("evaluating current state instead"));
    await expect(coalesceReadyLabels({ repository, number: 0, runId: 1, api })).rejects.toThrow("identity");
  });
});
