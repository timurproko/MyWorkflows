import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { findSupersedingJob, supersedingJob, yieldToQueuedReconciliation } from "../scripts/review-label-supersession.mjs";

const repository = "timurproko/xrbuild";
const name = (pr: number) => `review-labels / Reconcile managed review labels (advisory) (${pr})`;

function fakeApi(jobsByRun: Record<number, any[]>, runsByStatus: Record<string, number[]> = { in_progress: Object.keys(jobsByRun).map(Number) }) {
  return vi.fn(async (method: string, path: string) => {
    expect(method).toBe("GET");
    if (path === `repos/${repository}/actions/runs/100`) return { id: 100, workflow_id: 9 };
    const runs = /^repos\/timurproko\/xrbuild\/actions\/workflows\/9\/runs\?status=(\w+)&per_page=100$/.exec(path);
    if (runs) return { workflow_runs: (runsByStatus[runs[1]] ?? []).map(id => ({ id })) };
    const jobs = /^repos\/timurproko\/xrbuild\/actions\/runs\/(\d+)\/jobs\?per_page=100$/.exec(path);
    if (jobs) return { jobs: jobsByRun[Number(jobs[1])] ?? [] };
    throw new Error(`unexpected ${path}`);
  });
}

describe("review-label reconciliation yields to a newer queued wake-up", () => {
  it("matches only unfinished same-PR reconciliation jobs of other runs", () => {
    const own = { run_id: 100, name: name(152), status: "in_progress" };
    expect(supersedingJob([own], { runId: 100, pr: 152 })).toBeNull();
    expect(supersedingJob([own, { run_id: 101, name: name(152), status: "completed" }], { runId: 100, pr: 152 })).toBeNull();
    expect(supersedingJob([own, { run_id: 101, name: name(1520), status: "queued" }], { runId: 100, pr: 152 })).toBeNull();
    expect(supersedingJob([own, { run_id: 101, name: "review-labels / Capture immutable review evidence (advisory)", status: "queued" }], { runId: 100, pr: 152 })).toBeNull();
    for (const status of ["queued", "waiting", "pending", "in_progress"]) {
      expect(supersedingJob([own, { run_id: 101, name: name(152), status }], { runId: 100, pr: 152 })).toMatchObject({ run_id: 101 });
    }
    // Callers name the calling job differently; the shared suffix identifies the evaluator.
    expect(supersedingJob([{ run_id: 101, name: `labels / ${name(152).split(" / ")[1]}`, status: "queued" }], { runId: 100, pr: 152 })).toMatchObject({ run_id: 101 });
  });

  it("finds a queued newer wake-up in an unfinished run of the caller workflow", async () => {
    const api = fakeApi({ 100: [{ name: name(152), status: "in_progress" }], 101: [{ name: name(154), status: "queued" }], 102: [{ name: name(152), status: "waiting" }] });
    await expect(findSupersedingJob({ api, repository, runId: 100, pr: 152 })).resolves.toMatchObject({ run_id: 102 });
    expect(api.mock.calls.map(call => call[1])).not.toContain(`repos/${repository}/actions/runs/100/jobs?per_page=100`);
    await expect(findSupersedingJob({ api, repository, runId: 100, pr: 157 })).resolves.toBeNull();
  });

  it("evaluates normally when reads fail or inputs are not trusted identifiers", async () => {
    const report = vi.fn();
    const api = vi.fn(async () => { throw Object.assign(new Error("GitHub label API returned HTTP 403"), { status: 403,
      request: { method: "GET", path: "repos/timurproko/xrbuild/actions/runs/100", credentialRole: "readiness-evidence", headers: {}, attempts: 1 } }); });
    await expect(findSupersedingJob({ api, repository, runId: 100, pr: 152, report })).resolves.toBeNull();
    expect(report.mock.calls[0][0]).toMatch(/^::notice::Could not read queued review-label reconciliations; evaluating normally: GET repos\/timurproko\/xrbuild\/actions\/runs\/100 \[credential=readiness-evidence; HTTP 403/);
    for (const input of [{ repository: "x", runId: 100, pr: 1 }, { repository, runId: "1;2", pr: 1 }, { repository, runId: 100, pr: "" }]) {
      await expect(findSupersedingJob({ api, report, ...input })).resolves.toBeNull();
    }
    expect(api).toHaveBeenCalledTimes(1);
  });

  it("writes the step output and a notice, and skips reads when labels are opted out", async () => {
    const directory = await mkdtemp(join(tmpdir(), "supersession-"));
    try {
      const output = join(directory, "output");
      const environment = { GITHUB_REPOSITORY: repository, GITHUB_RUN_ID: "100", READINESS_PR_NUMBER: "152", GITHUB_OUTPUT: output };
      const report = vi.fn();
      const api = fakeApi({ 102: [{ name: name(152), status: "queued" }] }, { queued: [102] });
      await expect(yieldToQueuedReconciliation(environment, { api, report })).resolves.toBe(true);
      expect(report).toHaveBeenCalledWith(expect.stringContaining("Superseded: a newer review-label reconciliation for PR #152 is queued (run 102)"));
      await expect(yieldToQueuedReconciliation({ ...environment, READINESS_PR_NUMBER: "154" }, { api, report })).resolves.toBe(false);
      const optedOut = vi.fn();
      await expect(yieldToQueuedReconciliation({ ...environment, DELIVERY_LABELS_ENABLED: "false" }, { api: optedOut, report })).resolves.toBe(false);
      expect(optedOut).not.toHaveBeenCalled();
      expect(await readFile(output, "utf8")).toBe("superseded=true\nsuperseded=false\nsuperseded=false\n");
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
});
