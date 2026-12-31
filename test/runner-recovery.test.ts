// Guards runner recovery: a completed run is rerun only when every failed or cancelled job, apart from ignored gates,
// is one GitHub never gave a hosted runner, within the attempt ceiling, after the backoff and a second reading of the
// run. Source: the nightly runs of Dec 27 and Dec 31 2026 that failed only because a macOS job got no runner, and the
// ask that a test failure, an ordinary cancellation, missing annotations or an unknown job never reruns.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GitHubError, isIgnoredJob, jobPatterns, recoverRun, recoveryOptions } from "../scripts/runner-recovery.mjs";

type Fixture = {
  run: { id: number; run_attempt: number; status: string; conclusion: string | null };
  jobs: { total_count: number; jobs: Array<Record<string, unknown> & { id: number; name: string }> };
  annotations: Record<string, Array<{ annotation_level: string; message: string }>>;
};
const fixture = (name: string): Fixture => JSON.parse(readFileSync(`test/fixtures/runner-recovery/${name}.json`, "utf8"));
const allocationOnly = fixture("allocation-only");
const mixed = fixture("mixed-failures");
const cancellation = fixture("ordinary-cancellation");
const GATE = "Complete regression required";
const MACOS = "Full regression / Complete non-physical regression (macos-15, node 24)";

/** GitHub as the run's readings answer it; `runs` are the successive readings of the run itself. */
function github(data: Fixture, { runs = [data.run], refuse }: { runs?: Fixture["run"][]; refuse?: GitHubError } = {}) {
  const calls: string[] = [];
  let runReads = 0;
  return {
    calls,
    read: async (path: string) => {
      calls.push(`GET ${path}`);
      if (path === `actions/runs/${data.run.id}`) return runs[Math.min(runReads++, runs.length - 1)];
      const jobs = /^actions\/runs\/\d+\/jobs\?filter=latest&per_page=100&page=(\d+)$/.exec(path);
      if (jobs) return jobs[1] === "1" ? data.jobs : { total_count: data.jobs.total_count, jobs: [] };
      const annotations = /^check-runs\/(\d+)\/annotations\?per_page=100&page=1$/.exec(path);
      if (annotations && annotations[1] in data.annotations) return data.annotations[annotations[1]];
      throw new GitHubError(404, "Not Found");
    },
    rerun: async (path: string) => {
      calls.push(`POST ${path}`);
      if (refuse) throw refuse;
      return null;
    },
  };
}

async function recover(data: Fixture, input: Record<string, string>, options: Parameters<typeof github>[1] = {}) {
  const api = github(data, options);
  const result = await recoverRun({
    github: api, ...recoveryOptions({ runId: String(data.run.id), ...input }),
    wait: async (ms: number) => { api.calls.push(`wait ${ms}`); },
  });
  return { result, calls: api.calls, posts: api.calls.filter((call) => call.startsWith("POST ")) };
}

describe("a run whose only failure is a job GitHub never gave a hosted runner", () => {
  it("waits 30 s, reads the run again and reruns every job in all mode", async () => {
    const { result, calls, posts } = await recover(allocationOnly, { rerun: "all", ignoreJobs: GATE });
    expect(posts).toEqual(["POST actions/runs/52897207046/rerun"]);
    expect(calls.slice(-3)).toEqual(["wait 30000", "GET actions/runs/52897207046", "POST actions/runs/52897207046/rerun"]);
    expect(result).toMatchObject({ requested: true, attempt: 2 });
    expect(result.reason).toContain(MACOS);
  });

  it("reruns only the failed jobs in failed mode", async () => {
    const { result, posts } = await recover(allocationOnly, { rerun: "failed", ignoreJobs: GATE });
    expect(posts).toEqual(["POST actions/runs/52897207046/rerun-failed-jobs"]);
    expect(result).toMatchObject({ requested: true, attempt: 2 });
  });

  it("waits 60 s before the third attempt", async () => {
    const second = { ...allocationOnly, run: { ...allocationOnly.run, run_attempt: 2 } };
    const { result, calls } = await recover(second, { ignoreJobs: GATE });
    expect(calls.filter((call) => call.startsWith("wait "))).toEqual(["wait 60000"]);
    expect(result).toMatchObject({ requested: true, attempt: 3 });
  });

  it("requests nothing once the run reached its last allowed attempt", async () => {
    const third = { ...allocationOnly, run: { ...allocationOnly.run, run_attempt: 3 } };
    const { result, calls } = await recover(third, { maxAttempt: "3", ignoreJobs: GATE });
    expect(calls.filter((call) => !call.startsWith("GET "))).toEqual([]);
    expect(result).toMatchObject({ requested: false, attempt: "" });
    expect(result.reason).toContain("is the last of 3");
    expect((await recover(allocationOnly, { maxAttempt: "1", ignoreJobs: GATE })).posts).toEqual([]);
  });

  it("observes an attempt that started during the wait instead of requesting another", async () => {
    const started = { ...allocationOnly.run, run_attempt: 2, status: "queued", conclusion: null };
    const { result, posts } = await recover(allocationOnly, { ignoreJobs: GATE }, { runs: [allocationOnly.run, started] });
    expect(posts).toEqual([]);
    expect(result).toMatchObject({ requested: true, attempt: 2 });
  });

  it("reports a refused request without claiming a rerun", async () => {
    const refuse = new GitHubError(403, "Resource not accessible by integration");
    const { result, posts } = await recover(allocationOnly, { ignoreJobs: GATE }, { refuse });
    expect(posts).toHaveLength(1);
    expect(result).toMatchObject({ requested: false, attempt: "", warning: true });
    expect(result.reason).toContain("the token needs Actions write");
  });
});

describe("a run that must be left alone", () => {
  it("does not rerun when a test failed beside the unallocated job", async () => {
    const { result, calls } = await recover(mixed, { ignoreJobs: GATE });
    expect(calls.filter((call) => !call.startsWith("GET "))).toEqual([]);
    expect(result.requested).toBe(false);
    expect(result.reason).toContain("(windows-2025, node 24, resource) failed after running steps");
  });

  it("does not rerun when the downstream gate is not ignored", async () => {
    const { result, posts } = await recover(allocationOnly, {});
    expect(posts).toEqual([]);
    expect(result.reason).toContain(`Full regression / ${GATE} failed after running steps`);
  });

  it("does not rerun an ordinary cancellation", async () => {
    const { result, posts } = await recover(cancellation, {});
    expect(posts).toEqual([]);
    expect(result.reason).toContain("Determine validation readiness was cancelled after running steps");
  });

  it("does not rerun a cancelled job that ran no steps but carries no allocation annotation", async () => {
    // GitHub cancels the jobs that never started with no steps and no annotation at all.
    const { result, posts } = await recover(cancellation, { ignoreJobs: "Determine validation readiness" });
    expect(posts).toEqual([]);
    expect(result.reason).toContain("Select PR Full regression ran no steps but carries no failure annotation");
  });

  it("does not rerun a job that ran no steps when GitHub gives another failure reason", async () => {
    // The unallocated job carrying the failure annotations GitHub wrote on the cancelled pull request run instead.
    const otherReason = { ...allocationOnly, annotations: { ...allocationOnly.annotations, 163763255202: cancellation.annotations["152855353965"] } };
    const { result, posts } = await recover(otherReason, { ignoreJobs: GATE });
    expect(posts).toEqual([]);
    expect(result.reason).toContain(`${MACOS} ran no steps but GitHub reported "Canceling since a higher priority waiting request`);
  });

  it("does not rerun when the annotations cannot be read", async () => {
    const unreadable = { ...allocationOnly, annotations: {} };
    const { result, posts } = await recover(unreadable, { ignoreJobs: GATE });
    expect(posts).toEqual([]);
    expect(result.reason).toContain(`The annotations of ${MACOS} could not be read (HTTP 404: Not Found), so nothing was rerun; on a private repository the token needs Checks read.`);
  });

  it("does not rerun when a job is in a state it does not know", async () => {
    const jobs = allocationOnly.jobs.jobs.map((job) => (job.name === MACOS ? { ...job, status: "waiting", conclusion: null } : job));
    const unknown = { ...allocationOnly, jobs: { ...allocationOnly.jobs, jobs } };
    const { result, posts } = await recover(unknown, { ignoreJobs: GATE });
    expect(posts).toEqual([]);
    expect(result.reason).toContain(`${MACOS} is waiting with conclusion none`);
  });
});

describe("inputs", () => {
  it("reruns all jobs at most until attempt 3 unless told otherwise, and refuses other values", () => {
    expect(recoveryOptions({ runId: "52897207046" })).toMatchObject({ runId: 52897207046, rerun: "all", maxAttempt: 3 });
    expect(() => recoveryOptions({ runId: "52897207046", rerun: "some" })).toThrow("rerun must be all or failed");
    expect(() => recoveryOptions({ runId: "52897207046", maxAttempt: "0" })).toThrow("max_attempt must be a whole number");
  });

  it("matches an ignore pattern against a called workflow job's own name, with * for any text", () => {
    expect(isIgnoredJob(`Full regression / ${GATE}`, jobPatterns(GATE))).toBe(true);
    expect(isIgnoredJob(`Full regression / ${GATE}`, jobPatterns("Complete * required"))).toBe(true);
    expect(isIgnoredJob(MACOS, jobPatterns(`${GATE}\nCI required`))).toBe(false);
  });
});
