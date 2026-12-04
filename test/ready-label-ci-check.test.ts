import { describe, expect, it, vi } from "vitest";
import replay from "./fixtures/ready-label/xrbuild-34-unprotected.json";
import { successfulCiCheckId } from "../scripts/ready-label-ci-check.mjs";
import { allHeadChecksResult, requiredChecksResult } from "../scripts/ready-label-policy.mjs";

function fixture() {
  const data = structuredClone(replay) as any;
  const check = data.checks[0], run = data.ciRun, jobs = data.ciJobs;
  const get = vi.fn(async path => {
    if (path === `/actions/runs/${run.id}`) return run;
    if (path === `/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100&page=1`) return jobs;
    throw new Error(`unexpected ${path}`);
  });
  const identify = (extra = {}) => successfulCiCheckId({ repository: data.repository, head: data.head, runs: data.checks, get, ...extra });
  return { data, check, run, jobs, get, identify };
}

describe("verified real CI success in the unprotected fallback", () => {
  it("replays .xrbuild PR 34's pre-closure head: the three skipped jobs no longer strand Ready", async () => {
    const f = fixture();
    expect(f.data.checks.every(check => check.head_sha === f.data.head && check.started_at < f.data.closedAt)).toBe(true);
    const strict = requiredChecksResult(f.data.checks.map(check => ({ context: check.name })), f.data.checks, []);
    expect(strict.blockers).toHaveLength(3);
    for (const name of ["Clear the closed pull request's managed review labels", "Delete the merged topic branch", "Refresh stale ready pull requests"]) {
      expect(strict.blockers.some(blocker => blocker.includes(name) && blocker.includes("skipped"))).toBe(true);
    }
    const witness = await f.identify();
    expect(witness).toBe(144894209111);
    expect(allHeadChecksResult(f.data.checks, [], f.data.historicalEvaluatorId, witness)).toEqual({ green: true, blockers: [] });
  });
  it.each(["run-id", "repository", "run-head", "suite", "attempt", "workflow", "references", "bad-reference", "job-id", "job-name", "job-head", "job-attempt", "job-run", "job-status", "job-conclusion", "job-url", "duplicate", "incomplete", "check-App", "check-slug", "check-head", "check-suite", "check-url", "check-job-url", "check-id", "pending", "skipped"])("does not certify wrong or unknown %s", async variant => {
    const f = fixture(), job = f.jobs.jobs[1];
    if (variant === "run-id") f.run.id++;
    if (variant === "repository") f.run.repository.full_name = "owner/other";
    if (variant === "run-head") f.run.head_sha = "b".repeat(40);
    if (variant === "suite") f.run.check_suite_id++;
    if (variant === "attempt") f.run.run_attempt++;
    if (variant === "workflow") f.run.path = "unknown";
    if (variant === "references") delete f.run.referenced_workflows;
    if (variant === "bad-reference") f.run.referenced_workflows = [{ path: "unknown", sha: "x" }];
    if (variant === "job-id") job.id++;
    if (variant === "job-name") job.name = "Other check";
    if (variant === "job-head") job.head_sha = "b".repeat(40);
    if (variant === "job-attempt") job.run_attempt++;
    if (variant === "job-run") job.run_id++;
    if (variant === "job-status") job.status = "in_progress";
    if (variant === "job-conclusion") job.conclusion = "skipped";
    if (variant === "job-url") job.check_run_url = "https://api.github.com/repos/owner/other/check-runs/144894209111";
    if (variant === "duplicate") { f.jobs.jobs.push({ ...job }); f.jobs.total_count++; }
    if (variant === "incomplete") f.jobs.total_count++;
    if (variant === "check-App") f.check.app.id = 42;
    if (variant === "check-slug") f.check.app.slug = "other";
    if (variant === "check-head") f.check.head_sha = "b".repeat(40);
    if (variant === "check-suite") f.check.check_suite.id++;
    if (variant === "check-url") f.check.details_url = "https://github.com/owner/other/actions/runs/47287661751/job/144894209111";
    if (variant === "check-job-url") f.check.details_url += "?forged=true";
    if (variant === "check-id") f.check.id++;
    if (variant === "pending") f.check.status = "queued";
    if (variant === "skipped") f.check.conclusion = "skipped";
    expect(await f.identify()).toBe(null);
  });
  it.each(["delivery.yml", "review-labels.yml", "self-delivery.yml", "self-review-labels.yml"])("does not use evaluator workflow %s as its success witness", async workflow => {
    const f = fixture(); f.run.path = `.github/workflows/${workflow}`;
    expect(await f.identify()).toBe(null);
  });
  it.each(["delivery.yml", "review-labels.yml"])("also rejects a wrapper around shared %s", async workflow => {
    const f = fixture(); f.run.referenced_workflows = [{ path: `timurproko/MyWorkflows/.github/workflows/${workflow}@main`, sha: "a".repeat(40) }];
    expect(await f.identify()).toBe(null);
  });
  it("allows a non-evaluator reusable workflow with positive reference identity", async () => {
    const f = fixture(); f.run.referenced_workflows = [{ path: "owner/repo/.github/workflows/product.yml@main", sha: "a".repeat(40) }];
    expect(await f.identify()).toBe(f.check.id);
  });
  it("does not count the executing evaluator run even under an unfamiliar name", async () => {
    const f = fixture(); expect(await f.identify({ runtime: { runId: f.run.id } })).toBe(null);
    expect(f.get).not.toHaveBeenCalled();
  });
  it("rejects superseded successes before reading producer evidence", async () => {
    const f = fixture(); f.data.checks.push({ ...f.check, id: f.check.id + 1, status: "queued" });
    expect(await f.identify()).toBe(null); expect(f.get).not.toHaveBeenCalled();
  });
  it.each(["denied", "malformed", "pagination-limit"])("fails closed on %s producer reads", async variant => {
    const f = fixture();
    if (variant === "denied") f.get.mockRejectedValue(new Error("HTTP 403"));
    if (variant === "malformed") f.get.mockImplementation(async path => path.includes("/jobs?") ? {} : f.run);
    if (variant === "pagination-limit") f.get.mockImplementation(async path => path.includes("/jobs?") ? { jobs: Array(100).fill(f.jobs.jobs[1]), total_count: 3001 } : f.run);
    expect(await f.identify()).toBe(null);
    expect(f.get.mock.calls.length).toBeLessThanOrEqual(31);
  });
  it.each(["run", "jobs"])("preserves the classified %s denial when no other producer qualifies", async boundary => {
    const f = fixture();
    const path = boundary === "run" ? `/actions/runs/${f.run.id}` : `/actions/runs/${f.run.id}/attempts/1/jobs?per_page=100&page=1`;
    const failure = Object.assign(new Error(`readiness evidence unavailable: GET repos/${replay.repository}${path} (HTTP 403); no Ready certification`),
      { code: "READINESS_READ_UNAVAILABLE", status: 403 });
    const original = f.get.getMockImplementation()!;
    f.get.mockImplementation(async route => { if (route === path) throw failure; return original(route); });
    await expect(f.identify()).rejects.toBe(failure);
  });
  it("can use another positively verified producer after a classified denied one", async () => {
    const f = fixture();
    const bad = { ...f.check, id: f.check.id + 10, name: "other", details_url: "https://github.com/timurproko/.xrbuild/actions/runs/99/job/100" };
    f.data.checks.unshift(bad);
    const original = f.get.getMockImplementation()!;
    f.get.mockImplementation(async path => {
      if (path === "/actions/runs/99") throw Object.assign(new Error("denied independent producer"), { code: "READINESS_READ_UNAVAILABLE", status: 403 });
      return original(path);
    });
    expect(await f.identify()).toBe(f.check.id);
  });
});
