import { describe, expect, it, vi } from "vitest";
import { allHeadChecksResult } from "../scripts/ready-label-policy.mjs";
import { evaluatorCheckId } from "../scripts/ready-label-self-check.mjs";

const at = "2026-12-03T17:48:51Z", head = "4bb257e7662a8602c3f74586d04d5d1dac53f439";
const check = (extra = {}) => ({ id: 1, name: "product", status: "completed", conclusion: "success", started_at: at, head_sha: head, app: { id: 15368, slug: "github-actions" }, ...extra });
function evidence() {
  // Projected real run/job/check links from xrbuild 47165143616. Generated
  // variation: this job is still in_progress, as it is during self-evaluation.
  const run = { id: 47165143616, run_attempt: 1, check_suite_id: 127556886197, repository: { full_name: "timurproko/xrbuild" },
    referenced_workflows: [{ path: "timurproko/MyWorkflows/.github/workflows/review-labels.yml@main", sha: "771d117fb43fe89af237e3c9c09aea6594512197" }] };
  const job = { id: 144463347008, run_id: run.id, run_attempt: 1, status: "in_progress", name: "review-labels / Reconcile managed review labels (advisory) (118)", head_sha: head,
    check_run_url: "https://api.github.com/repos/timurproko/xrbuild/check-runs/144463347008" };
  const own = check({ id: job.id, name: job.name, status: "in_progress", conclusion: null, check_suite: { id: run.check_suite_id } });
  const runtime = { runId: run.id, attempt: 1, job: "review-label-reconciliation" };
  const get = vi.fn(async path => path.includes("/jobs?") ? { jobs: [job] } : run);
  return { run, job, own, runtime, get, identify: () => evaluatorCheckId({ repository: "timurproko/xrbuild", number: 118, runs: [own], get, runtime }) };
}

describe("positively zero required contexts", () => {
  it("needs nonempty successful evidence and excludes only a proven current self check", async () => {
    const f = evidence(); const id = await f.identify(); expect(id).toBe(f.own.id);
    expect(allHeadChecksResult([check(), f.own], [], id, 1).green).toBe(true);
    expect(allHeadChecksResult([f.own], [], id).green).toBe(false);
    expect(allHeadChecksResult([], []).green).toBe(false);
    expect(allHeadChecksResult([check(), f.own], []).green).toBe(false);
  });
  it.each(["neutral", "cancelled", "failure", "timed_out", "action_required", null])("does not waive another advisory %s", conclusion => {
    expect(allHeadChecksResult([check({ name: "Other advisory", conclusion })], []).green).toBe(false);
  });
  it("uses latest attempts per App and latest legacy statuses, retaining pending and foreign-App failures", async () => {
    const old = check({ id: 1, conclusion: "failure" }), latest = check({ id: 2 });
    expect(allHeadChecksResult([old, latest], [], null, 2).green).toBe(true);
    expect(allHeadChecksResult([old, check({ id: 2, status: "queued" })], []).green).toBe(false);
    expect(allHeadChecksResult([latest, check({ app: { id: 42, slug: "other" }, conclusion: "failure" })], []).green).toBe(false);
    const status = { id: 3, context: "legacy", created_at: at, state: "failure" };
    expect(allHeadChecksResult([latest], [status, { ...status, id: 4, state: "success" }], null, 2).green).toBe(true);
    expect(allHeadChecksResult([latest], [status, { ...status, id: 4, state: "pending" }]).green).toBe(false);
    const f = evidence(); const id = await f.identify();
    expect(allHeadChecksResult([latest, { ...f.own, id: f.own.id - 1, status: "completed", conclusion: "failure" }, f.own], [], id, 2).green).toBe(true);
  });
  it("accepts completed skips only beside a verified latest real success", () => {
    const skipped = check({ id: 2, name: "maintenance", conclusion: "skipped" });
    expect(allHeadChecksResult([check(), skipped], [], null, 1)).toEqual({ green: true, blockers: [] });
    expect(allHeadChecksResult([skipped], [], null, 2).green).toBe(false);
    expect(allHeadChecksResult([check(), skipped], []).blockers).toContain("no verified successful non-evaluator CI workflow check on the latest head attempts");
    expect(allHeadChecksResult([check(), check({ id: 3, conclusion: "skipped" })], [], null, 1).green).toBe(false);
    expect(allHeadChecksResult([check(), check({ id: 3, status: "queued" })], [], null, 1).green).toBe(false);
    expect(allHeadChecksResult([], [{ id: 1, context: "CI", created_at: at, state: "success" }]).green).toBe(false);
  });
  it.each(["queued", "in_progress", "waiting", "pending"])("does not accept an unfinished skip: %s", status => {
    expect(allHeadChecksResult([check(), check({ id: 2, name: "maintenance", status, conclusion: "skipped" })], [], null, 1).green).toBe(false);
  });
  it.each(["failure", "error", "pending", "skipped", "neutral"])("keeps legacy status %s strict alongside skips", state => {
    expect(allHeadChecksResult([check(), check({ id: 2, name: "maintenance", conclusion: "skipped" })],
      [{ id: 3, context: "legacy", created_at: at, state }], null, 1).green).toBe(false);
  });
  it("retains other-App failures and rejects malformed identity/order even with a witness", () => {
    expect(allHeadChecksResult([check(), check({ id: 2, app: { id: 42 }, conclusion: "failure" })], [], null, 1).green).toBe(false);
    expect(allHeadChecksResult([check({ started_at: "unknown" })], [], null, 1).green).toBe(false);
    expect(allHeadChecksResult([check()], [{ id: 2, context: "legacy", created_at: "unknown", state: "success" }], null, 1).green).toBe(false);
  });
  it.each(["workflow", "attempt", "repository", "job-name", "head", "App", "suite", "url", "duplicate"])("cannot exempt a namesake with wrong %s", async variant => {
    const f = evidence();
    if (variant === "workflow") f.run.referenced_workflows[0].path = "attacker/fork/.github/workflows/review-labels.yml@main";
    if (variant === "attempt") f.job.run_attempt = 2;
    if (variant === "repository") f.run.repository.full_name = "owner/other";
    if (variant === "job-name") f.job.name = "Other advisory";
    if (variant === "head") f.job.head_sha = "b".repeat(40);
    if (variant === "App") f.own.app.id = 42;
    if (variant === "suite") f.own.check_suite.id++;
    if (variant === "url") f.job.check_run_url = "https://api.github.com/repos/owner/other/check-runs/144463347008";
    if (variant === "duplicate") f.get.mockImplementation(async path => path.includes("/jobs?") ? { jobs: [f.job, f.job] } : f.run);
    expect(await f.identify()).toBe(null);
  });
});
