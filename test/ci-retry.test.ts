import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { normalizeConfig, retryJobs } from "../scripts/ci-plan-core.mjs";
import { finishRequired } from "../scripts/ci-required.mjs";
import { checkoutRetry } from "../scripts/ci-retry-checkout.mjs";
import { withRetryMerge } from "../scripts/ci-retry-merge.mjs";
import { captureRetryEvidence, retryEvidenceLines } from "../scripts/ci-retry-evidence.mjs";
import { prepareRetry, retryClient } from "../scripts/ci-retry.mjs";

// The same-head retry request came from two failed browser shards with a passed Node lane and a skipped nightly lane.
const repo = "owner/product";
const head = "bafa6e05585252e4078e408c02e28a1079acd91d";
const base = "b6e7eaef0ead7ab540d799c9d4ae8131437130cf";
const merge = "7f4f4544f118d70d56296a8c4fd35a70500cf3ec";
const tree = "37f38c149d5550d3b3c89e27a108f10ac22cff7e";
const priorBase = "db093fa13e48d326d907d318454fb497dadaf777";
const publish = "packages/control-panel/test/publication-ui-browser.test.ts";
const animation = "packages/control-panel/test/design-animation-browser.test.ts";
const smoke = "packages/control-panel/test/delivery-gates.test.ts";
const testStep = "Run the group's control-panel test files";
const runId = 52498836165;
const gateId = 162431308439;
const suiteId = 142121214689;
const workflowId = 408347351;
const app = { id: 15368, slug: "github-actions" };
const gateLog = `actions/jobs/${gateId}/logs`;
const gateUrl = `https://api.github.com/repos/${repo}/${gateLog}`;
const downloadUrl = "https://results-receiver.actions.githubusercontent.com/job-log?sig=retained-log";
const sourceListing = (headSha: string) => `actions/workflows/${workflowId}/runs?event=pull_request&head_sha=${headSha}&per_page=1`;
const raw = {
  jobs: {
    "control-panel": { name: "Control-panel tests", tests: ["packages/control-panel/test/*.test.ts"], smoke: [smoke], retry_step: testStep },
    node: { name: "Node tests" },
    native: { name: "Host build and tests", nightly_only: true },
  },
  max_test_jobs: { pull_request: 8, night: 8 },
};

function fixture({ head: headCommit = head, base: baseCommit = base, merge: mergeCommit = merge,
  mergeBase = baseCommit, tree: mergeTree = tree, remote }: {
  head?: string; base?: string; merge?: string; mergeBase?: string; tree?: string; remote?: string;
} = {}) {
  const { head, base, merge, tree } = { head: headCommit, base: baseCommit, merge: mergeCommit, tree: mergeTree };
  const pr = { number: 627, state: "open", draft: false, mergeable: true, merge_commit_sha: merge,
    head: { sha: head, repo: { full_name: repo } }, base: { sha: base, ref: "main", repo: { full_name: repo, default_branch: "main" } } };
  const run = { id: runId, workflow_id: workflowId, check_suite_id: suiteId, event: "pull_request", status: "completed", conclusion: "failure",
    run_attempt: 1, head_sha: head, pull_requests: [{ number: pr.number }] };
  const current = { ...run, status: "in_progress", conclusion: null, run_attempt: 2, run_started_at: "2026-12-29T13:39:28Z" };
  const branch = { commit: { sha: base } };
  const commit = { sha: merge, parents: [{ sha: mergeBase }, { sha: head }], commit: { tree: { sha: tree } } };
  const inventory = { truncated: false, tree: [publish, animation, smoke].map((path) => ({ mode: "100644", path })) };
  const jobs = [
    { name: "Plan", conclusion: "success" },
    { name: "Node tests", conclusion: "success" },
    ...Array.from({ length: 8 }, (_, i) => ({ name: `Control-panel tests ${i + 1}/8`, conclusion: [3, 4].includes(i) ? "failure" : "success",
      steps: [{ name: "Set up job", conclusion: "success" }, { name: testStep, conclusion: [3, 4].includes(i) ? "failure" : "success" }] })),
    { name: "Host build and tests", conclusion: "skipped" },
    { id: gateId, name: "CI required", conclusion: "failure" },
    { name: "Merge the full run's footprints", conclusion: "skipped" },
  ];
  // GitHub's list schema does not require run_attempt; the list and direct responses can vary independently.
  const listing: { workflow_runs: { id?: number; run_attempt?: number; status?: string; conclusion?: string | null }[] } = { workflow_runs: [{ ...current }] };
  const responses = new Map<string, unknown>([
    [`actions/runs/${runId}`, current],
    [gateLog, "2026-12-29T13:38:51.7824837Z CI required failed:"],
    [`actions/runs/${runId}/attempts/1`, run],
    [`pulls/${pr.number}`, pr],
    [sourceListing(head), listing],
    ["branches/main", branch],
    [`commits/${merge}`, commit],
    [`actions/runs/${runId}/attempts/1/jobs?per_page=100`, { total_count: jobs.length, jobs }],
    [`actions/jobs/${gateId}`, { id: gateId, run_id: runId, run_attempt: 1, head_sha: head, name: "CI required", status: "completed", conclusion: "failure" }],
    [`check-runs/${gateId}`, { id: gateId, check_suite: { id: suiteId }, app, head_sha: head, name: "CI required", status: "completed", conclusion: "failure" }],
    [`git/trees/${tree}?recursive=1`, inventory],
  ]);
  const artifacts = new Map<string, unknown>([
    ["ci-plan/ci-plan.json", { version: 1, mode: "reached", jobs: {
      "control-panel": { state: "run", files: [publish, animation, smoke] }, node: { state: "run", files: [] }, native: { state: "skip", files: [] },
    } }],
    ["failed-tests-control-panel-4/failed-tests.json", { version: 1, job: "control-panel", group: "4", files: [animation] }],
    ["failed-tests-control-panel-5/failed-tests.json", { version: 1, job: "control-panel", group: "5", files: [publish] }],
  ]);
  const reports = new Map(["ci-plan", "failed-tests-control-panel-4", "failed-tests-control-panel-5"].map((name, i) => {
    const artifact = { id: 18147477662 + i, name, created_at: "2026-12-29T13:37:27Z", expired: false };
    responses.set(`actions/runs/${runId}/artifacts?name=${name}&per_page=2`, { total_count: 1, artifacts: [artifact] });
    return [name, artifact] as const;
  }));
  const env = { GITHUB_EVENT_NAME: "pull_request", GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: String(runId), GITHUB_RUN_ATTEMPT: "2",
    GITHUB_REF: "refs/pull/627/merge", GITHUB_SHA: merge, GITHUB_SERVER_URL: "https://github.com",
    GITHUB_API_URL: "https://api.github.com", GH_TOKEN: "workflow-test-token" };
  const logRequest = vi.fn(async (url: URL, _options: RequestInit) => {
    if (url.href === gateUrl) return new Response(null, { status: 302, headers: { location: downloadUrl } });
    if (url.href === downloadUrl) return new Response(String(responses.get(gateLog)));
    throw new Error(`Unexpected log request: ${url.href}`);
  });
  const client = retryClient(env, (args) => {
    const path = args[1].slice(`repos/${repo}/`.length);
    if (args.length !== 2 || args[0] !== "api" || !responses.has(path)) throw new Error(`Unexpected API request: ${args.join(" ")}`);
    if (path === gateLog) throw new Error("Job logs must not use gh api");
    return JSON.stringify(responses.get(path));
  }, (target, use) => {
    if (!remote) throw new Error("This fixture has no Git remote for a local merge");
    return withRetryMerge(env, target, use, remote);
  }, logRequest);
  client.loadArtifact = (run, name, file) => run === runId ? artifacts.get(`${name}/${file}`) ?? null : null;
  return { client, env, branch, pr, commit, jobs, artifacts, reports, responses, logRequest, listing, run, current,
    plan: () => prepareRetry(client, (base) => base === baseCommit ? raw : null) };
}

function advanceAfterInterruptedRetry(state: ReturnType<typeof fixture>, nextStart = "2026-12-29T13:49:00Z") {
  const attempt = state.current.run_attempt;
  const path = `actions/runs/${runId}/attempts/${attempt}`;
  const prior = { ...state.current, status: "completed", conclusion: "failure" };
  const jobs = ["Plan", "CI required", "Node tests", "matrix.name", "Host build and tests"].map((name, i) => ({
    id: 162779913461 + attempt * 10 + i, run_id: runId, run_attempt: attempt, head_sha: state.run.head_sha, name, status: "completed",
    conclusion: i < 2 ? "failure" : "skipped", steps: i < 2 ? [{ conclusion: "failure" }] : [],
  }));
  const listing = { total_count: jobs.length, jobs };
  state.responses.set(path, prior);
  state.responses.set(`${path}/jobs?per_page=100`, listing);
  state.env.GITHUB_RUN_ATTEMPT = String(attempt + 1);
  Object.assign(state.current, { run_attempt: attempt + 1, run_started_at: nextStart });
  Object.assign(state.listing.workflow_runs[0], state.current);
  return { prior, listing, jobs };
}

function checkpoint(state: ReturnType<typeof fixture>) {
  const artifacts = [...state.reports.values()];
  state.responses.set(`actions/runs/${runId}/artifacts?per_page=100&page=1`, { total_count: artifacts.length, artifacts });
  return captureRetryEvidence({ ...state.client, env: { ...state.env, GITHUB_RUN_ATTEMPT: "1" } },
    JSON.stringify({ mode: "reached", jobs: { "control-panel": { state: "run" }, node: { state: "run" }, native: { state: "skip" } },
      retryJobs: ["control-panel"] }),
    JSON.stringify({ plan: { result: "success" }, "control-panel": { result: "failure" }, node: { result: "success" }, native: { result: "skipped" } }),
    ["plan"]);
}

const gateLines = (lines: string[]) => lines.map((line) => `2026-12-29T13:38:51.7824837Z ${line}`).join("\r\n");

function hideArtifacts(state: ReturnType<typeof fixture>) {
  for (const name of state.reports.keys()) {
    state.responses.set(`actions/runs/${runId}/artifacts?name=${name}&per_page=2`, { total_count: 0, artifacts: [] });
  }
  state.artifacts.clear();
}

// Source: the disposable native rerun lost both artifacts after attempt two started, though both were present before it.
describe("first-attempt evidence after GitHub stops serving artifacts", () => {
  it("recovers the original plan and the two failed groups from the failed native gate log", async () => {
    const state = fixture();
    state.artifacts.set("failed-tests-control-panel-4/failed-tests.json",
      { version: 1, job: "control-panel", group: "4", files: [animation], tests: [{ file: animation, name: "fades in" }] });
    const evidence = checkpoint(state);
    expect(evidence).not.toBeNull();
    state.responses.set(gateLog, gateLines([...retryEvidenceLines(evidence), "CI required failed:"]));
    hideArtifacts(state);
    const { plan, receipt } = await state.plan();
    // Source: the flaky-test triage needs the failed tests' names after the artifacts are gone; a retry that passes passes these.
    expect(plan.flaked).toEqual([
      { job: "control-panel", group: 4, files: [animation], tests: [{ file: animation, name: "fades in" }] },
      { job: "control-panel", group: 5, files: [publish], tests: [] },
    ]);
    expect(plan.jobs["control-panel"].files).toEqual([animation, publish]);
    expect(plan.matrix["control-panel"].include.map(({ group }) => group)).toEqual([4, 5]);
    expect(receipt.gateId).toBe(gateId);
  });

  it("reruns a file a group's time budget left unstarted without listing it as flaky", async () => {
    const state = fixture();
    state.artifacts.set("failed-tests-control-panel-4/failed-tests.json", { version: 1, job: "control-panel", group: "4",
      files: [animation, smoke], tests: [], stopped: { minutes: 26, running: [animation], not_run: [smoke] } });
    state.responses.set(gateLog, gateLines(retryEvidenceLines(checkpoint(state))));
    hideArtifacts(state);
    const { plan } = await state.plan();
    expect(plan.jobs["control-panel"].files).toEqual([animation, smoke, publish].sort());
    expect(plan.flaked[0]).toEqual({ job: "control-panel", group: 4, files: [animation], tests: [] });
  });

  it("recovers a report that disappeared between its listing and download", async () => {
    const state = fixture();
    const evidence = checkpoint(state);
    state.responses.set(gateLog, gateLines(retryEvidenceLines(evidence)));
    const artifact = "failed-tests-control-panel-5";
    const download = state.client.loadArtifact;
    state.client.loadArtifact = (run, name, file) => {
      if (name !== artifact) return download(run, name, file);
      state.responses.set(`actions/runs/${runId}/artifacts?name=${artifact}&per_page=2`, { total_count: 0, artifacts: [] });
      return null;
    };
    expect((await state.plan()).plan.matrix["control-panel"].include[1].files).toEqual([publish]);
  });

  it("refuses a checkpoint from a different run, a different attempt, or a duplicate log payload", async () => {
    const state = fixture();
    const evidence = checkpoint(state);
    const valid = retryEvidenceLines(evidence);
    hideArtifacts(state);
    for (const lines of [retryEvidenceLines({ ...evidence, runId: runId + 1 }),
      retryEvidenceLines({ ...evidence, attempt: 2 }), [...valid, ...valid]]) {
      state.responses.set(gateLog, gateLines(lines));
      await expect(state.plan()).rejects.toThrow("the source has no compatible completed PR plan");
    }
  });

  it("does not mistake multiline plan diagnostics for the gate's evidence records", async () => {
    const state = fixture();
    const job = `control-panel\n${retryEvidenceLines(checkpoint(state)).join("\n")}`;
    const program = fileURLToPath(new URL("../scripts/ci-required.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [program, "--plan", JSON.stringify({ mode: "reached", jobs: { [job]: { state: "run" } } }),
      "--needs", JSON.stringify({ plan: { result: "success" } })], {
      env: { ...process.env, GITHUB_EVENT_NAME: "push", GITHUB_STEP_SUMMARY: "" }, encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("CI required failed:");
    hideArtifacts(state);
    state.responses.set(gateLog, gateLines(result.stdout.split("\n")));
    // With no evidence record in the log the rerun retries nothing and plans the pull request's first run again.
    expect(await state.plan()).toBeNull();
  });

  it("refuses files outside the original plan even when the native gate preserved the report", async () => {
    const state = fixture();
    const artifact = "failed-tests-control-panel-5/failed-tests.json";
    state.artifacts.set(artifact, { version: 1, job: "control-panel", group: "5", files: ["packages/control-panel/test/native-retry-validation.test.ts"] });
    const inventory = state.responses.get(`git/trees/${tree}?recursive=1`) as { tree: { mode: string; path: string }[] };
    inventory.tree.push({ mode: "100644", path: "packages/control-panel/test/native-retry-validation.test.ts" });
    const evidence = checkpoint(state);
    hideArtifacts(state);
    state.responses.set(gateLog, gateLines(retryEvidenceLines(evidence)));
    await expect(state.plan()).rejects.toThrow("a reported file from control-panel group 5 is not an eligible test in the merge");
  });
});

const passed = { plan: { result: "success" }, "control-panel": { result: "success" }, node: { result: "skipped" }, native: { result: "skipped" } };

// Source: native retry of xrbuild PR #653 stopped at gh's terminal-escape guard before selecting its one failed file.
describe("retained evidence in a GitHub Actions log with terminal escapes", () => {
  it("retries only the failed file without printing runner controls or sending the token to log storage", async () => {
    const state = fixture();
    const otherGroup = state.jobs.find(({ name }) => name === "Control-panel tests 4/8")!;
    otherGroup.conclusion = otherGroup.steps![1].conclusion = "success";
    state.reports.delete("failed-tests-control-panel-4");
    const records = retryEvidenceLines(checkpoint(state));
    hideArtifacts(state);
    state.responses.set(gateLog, gateLines(["\x1b[36;1mnode ci-required.mjs\x1b[0m", ...records, "\x1b[31mCI required failed:\x1b[0m"]));
    const output = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const { plan } = await state.plan();
      expect(plan.matrix).toEqual({ "control-panel": { include: [
        { job: "control-panel", group: 5, groups: 8, name: "Control-panel tests 5/8", files: [publish] },
      ] } });
      expect(state.logRequest.mock.calls.map(([url, options]) => [url.href, new Headers(options.headers).get("authorization")]))
        .toEqual([[gateUrl, `Bearer ${state.env.GH_TOKEN}`], [downloadUrl, null]]);
      expect(output.mock.calls).toEqual([["CI plan: recovered first-attempt evidence from the native required job log"]]);
    } finally { output.mockRestore(); }
  });

  it("does not turn a control-contaminated record into valid evidence", async () => {
    const state = fixture();
    const records = retryEvidenceLines(checkpoint(state));
    hideArtifacts(state);
    state.responses.set(gateLog, gateLines(records.map((line) => `${line}\x1b[0m`)));
    await expect(state.plan()).rejects.toThrow("the source has no compatible completed PR plan");
  });

  it("reports a failed log download without copying its body or signed URL into the error", async () => {
    const state = fixture();
    hideArtifacts(state);
    state.logRequest.mockImplementationOnce(async () => new Response(null, { status: 302, headers: { location: downloadUrl } }))
      .mockImplementationOnce(async () => new Response("\x1b[31mExpired download\x1b[0m", { status: 403 }));
    await expect(state.plan()).rejects.toThrow(/^PR CI retry refused: cannot read the first-attempt required job log \(HTTP 403\)$/);
  });
});

// Source: the approved retry plan requires GitHub's active native attempt and immutable first-attempt evidence.
describe("native retry source freshness", () => {
  it("plans a retry when only the direct run record identifies the active attempt", async () => {
    const state = fixture();
    delete state.listing.workflow_runs[0].run_attempt;
    expect((await state.plan()).plan.mode).toBe("retry");
  });

  it("refuses a second attempt when the first one neither failed nor was cancelled", async () => {
    const state = fixture();
    state.run.conclusion = "success";
    await expect(state.plan()).rejects.toThrow("the source must be a completed first attempt of this pull_request run that failed or was cancelled");
  });

  it("refuses the old default-branch dispatch", async () => {
    const state = fixture();
    state.env.GITHUB_EVENT_NAME = "workflow_dispatch";
    await expect(state.plan()).rejects.toThrow("re-run all jobs of the failed pull_request workflow");
  });

  it("refuses when the listing does not identify a latest run", async () => {
    const state = fixture();
    state.listing.workflow_runs = [];
    await expect(state.plan()).rejects.toThrow("GitHub did not identify the latest pull_request run");
  });

  it("refuses a different latest run even before it completes", async () => {
    const state = fixture();
    Object.assign(state.listing.workflow_runs[0], { id: 52553867948, status: "queued", conclusion: null });
    await expect(state.plan()).rejects.toThrow("a newer run replaced the source run");
  });

  it("refuses a newer attempt already visible in the listing", async () => {
    const state = fixture();
    state.listing.workflow_runs[0].run_attempt = 3;
    await expect(state.plan()).rejects.toThrow("the latest listed run does not match the native retry attempt");
  });

  it("fails the gate if the direct run advances despite the unchanged latest-run listing", async () => {
    const state = fixture();
    const retry = await state.plan();
    delete state.listing.workflow_runs[0].run_attempt;
    state.current.run_attempt = 3;
    const verdict = finishRequired({ ...retry, needs: passed }, state.client);
    expect(verdict.ok).toBe(false);
    expect(verdict.problems[0]).toContain("the latest run no longer confirms an active native retry");
  });
});

describe("native recovery after planning stopped before tests", () => {
  it("recovers only the original failed files from the original gate log and passes the native gate on attempt three", async () => {
    const state = fixture();
    const records = retryEvidenceLines(checkpoint(state));
    hideArtifacts(state);
    state.responses.set(gateLog, gateLines(["\x1b[36;1mnode ci-required.mjs\x1b[0m", ...records]));
    advanceAfterInterruptedRetry(state);
    delete state.listing.workflow_runs[0].run_attempt;
    const retry = await state.plan();
    expect(retry.plan.matrix).toEqual({ "control-panel": { include: [
      { job: "control-panel", group: 4, groups: 8, name: "Control-panel tests 4/8", files: [animation] },
      { job: "control-panel", group: 5, groups: 8, name: "Control-panel tests 5/8", files: [publish] },
    ] } });
    expect(retry.receipt).toMatchObject({ attempt: 3, runId, suiteId, gateId, head, base, merge, tree });
    expect(finishRequired({ ...retry, needs: passed }, state.client).ok).toBe(true);
    expect(finishRequired({ ...retry, needs: passed, receipt: { ...retry.receipt, attempt: 2 } }, state.client).problems)
      .toEqual(["PR CI retry refused: the tested PR snapshot is no longer current"]);
    state.pr.head.sha = priorBase;
    expect(finishRequired({ ...retry, needs: passed }, state.client).problems)
      .toEqual(["PR CI retry refused: the failed run is not for the current PR head"]);
  });

  it("does not accept an artifact created by attempt two before recovery started or mask it with log evidence", async () => {
    const state = fixture();
    state.responses.set(gateLog, gateLines(retryEvidenceLines(checkpoint(state))));
    advanceAfterInterruptedRetry(state);
    state.reports.get("failed-tests-control-panel-4")!.created_at = "2026-12-29T13:40:00Z";
    await expect(state.plan()).rejects.toThrow("missing or invalid report for control-panel group 4");
    expect(state.logRequest).not.toHaveBeenCalled();
  });

  it.each(["success", "failure", "cancelled"])("refuses recovery if a test job was %s", async (conclusion) => {
    const state = fixture();
    const prior = advanceAfterInterruptedRetry(state);
    Object.assign(prior.jobs[3], { name: "Control-panel tests 4/8", conclusion, steps: [{ conclusion }] });
    await expect(state.plan()).rejects.toThrow("attempt 2 did not stop in Plan with CI required failed and every other job skipped");
  });

  it("refuses recovery with incomplete, reused, or misattributed job evidence", async () => {
    const state = fixture();
    const { prior, listing, jobs } = advanceAfterInterruptedRetry(state);
    listing.total_count++;
    await expect(state.plan()).rejects.toThrow("attempt 2 has incomplete or inconsistent job evidence");
    listing.total_count--;
    jobs[3].run_attempt = 1;
    await expect(state.plan()).rejects.toThrow("attempt 2 has incomplete or inconsistent job evidence");
    jobs[3].run_attempt = 2;
    prior.check_suite_id++;
    await expect(state.plan()).rejects.toThrow("attempt 2 is not a verified completed failure or cancellation of this pull_request run");
  });

  it("requires proof for every intervening attempt, not just the most recent interruption", async () => {
    const state = fixture();
    const second = advanceAfterInterruptedRetry(state);
    advanceAfterInterruptedRetry(state, "2026-12-29T13:59:00Z");
    const retry = await state.plan();
    expect(retry.receipt.attempt).toBe(4);
    expect(finishRequired({ ...retry, needs: passed }, state.client).ok).toBe(true);
    second.jobs[0].conclusion = "success";
    await expect(state.plan()).rejects.toThrow("attempt 2 did not stop in Plan");
    expect(finishRequired({ ...retry, needs: passed }, state.client).problems[0]).toContain("attempt 2 did not stop in Plan");
  });
});

// Source: five pull request runs whose first attempt was cancelled, before any job ran or after some jobs passed.
// Re-run all jobs then stopped in Plan, so each pull request had to be closed and reopened to get a new run.
const cancelledFirstAttempts = {
  "before any job ran": {
    artifacts: [] as string[],
    jobs: ["Plan", "Node tests", "matrix.name", "Host build and tests", "CI required", "Merge the full run's footprints"]
      .map((name) => ({ name, status: "completed", conclusion: "cancelled", steps: [] })),
  },
  "after some jobs passed": {
    artifacts: ["ci-plan"],
    jobs: [
      { name: "Plan", status: "completed", conclusion: "success", steps: [{ name: "Run timurproko/MyWorkflows/actions/ci-plan@main", conclusion: "success" }] },
      { name: "Node tests", status: "completed", conclusion: "success", steps: [{ name: "Run timurproko/MyWorkflows/actions/ci-record@main", conclusion: "success" }] },
      ...Array.from({ length: 8 }, (_, i) => ({ name: `Control-panel tests ${i + 1}/8`, status: "completed", conclusion: "cancelled", steps: [] })),
      { name: "Host build and tests", status: "completed", conclusion: "skipped", steps: [] },
      { name: "Merge the full run's footprints", status: "completed", conclusion: "cancelled", steps: [] },
      { name: "CI required", status: "completed", conclusion: "cancelled", steps: [] },
    ],
  },
};

function cancelFirstAttempt(state: ReturnType<typeof fixture>, shape: keyof typeof cancelledFirstAttempts) {
  const { jobs, artifacts } = cancelledFirstAttempts[shape];
  state.run.conclusion = "cancelled";
  state.responses.set(`actions/runs/${runId}/attempts/1/jobs?per_page=100`, { total_count: jobs.length, jobs });
  for (const name of state.reports.keys()) {
    if (!artifacts.includes(name)) state.responses.set(`actions/runs/${runId}/artifacts?name=${name}&per_page=2`, { total_count: 0, artifacts: [] });
  }
  const reads: string[] = [];
  const read = state.client.read;
  state.client.read = (path: string) => { reads.push(path); return read(path); };
  return reads;
}

describe("native rerun after a cancelled first attempt", () => {
  it.each(Object.keys(cancelledFirstAttempts) as (keyof typeof cancelledFirstAttempts)[])(
    "leaves the plan to the first-run planner when the first attempt was cancelled %s, reading none of its jobs or evidence", async (shape) => {
      const state = fixture();
      const reads = cancelFirstAttempt(state, shape);
      const output = vi.spyOn(console, "log").mockImplementation(() => {});
      try {
        expect(await state.plan()).toBeNull();
        expect(output.mock.calls).toEqual([[`CI plan: the first attempt of run ${runId} was cancelled, so attempt 2 plans the pull request's first run again`]]);
      } finally { output.mockRestore(); }
      expect(reads.filter((path) => /\/jobs|\/artifacts|^check-runs\//.test(path))).toEqual([]);
      expect(state.logRequest).not.toHaveBeenCalled();
    });

  it("lets CI required pass on the first-run plan, which carries no retry receipt", async () => {
    const state = fixture();
    cancelFirstAttempt(state, "after some jobs passed");
    expect(await state.plan()).toBeNull();
    // The plan the first run of this pull request gets; the gate's action passes ci-plan's empty retry output on as is.
    const plan = { mode: "reached", jobs: { "control-panel": { state: "run" }, node: { state: "run" }, native: { state: "skip" } }, retryJobs: ["control-panel"] };
    const needs = { ...passed, node: { result: "success" } };
    expect(finishRequired({ plan, needs, receipt: "" }, state.client)).toEqual({ ok: true, problems: [] });
  });

  it("keeps refusing a changed head, a conflict with the default branch and a run that is not this pull request's latest", async () => {
    const state = fixture();
    cancelFirstAttempt(state, "before any job ran");
    state.pr.head.sha = priorBase;
    await expect(state.plan()).rejects.toThrow("the failed run is not for the current PR head");
    state.pr.head.sha = head;
    state.pr.mergeable = false;
    await expect(state.plan()).rejects.toThrow("has not confirmed a clean merge");
    state.pr.mergeable = true;
    state.run.pull_requests = [];
    await expect(state.plan()).rejects.toThrow("the source does not identify exactly one pull request");
    state.run.pull_requests = [{ number: state.pr.number }];
    Object.assign(state.listing.workflow_runs[0], { id: 52553867948, status: "queued", conclusion: null, run_attempt: 1 });
    await expect(state.plan()).rejects.toThrow("a newer run replaced the source run");
  });

  it("plans the first run again on a third attempt after the second was cancelled too", async () => {
    const state = fixture();
    cancelFirstAttempt(state, "before any job ran");
    state.responses.set(`actions/runs/${runId}/attempts/2`, { ...state.current, status: "completed", conclusion: "cancelled" });
    state.env.GITHUB_RUN_ATTEMPT = "3";
    Object.assign(state.current, { run_attempt: 3, run_started_at: "2026-12-29T13:49:00Z" });
    Object.assign(state.listing.workflow_runs[0], state.current);
    expect(await state.plan()).toBeNull();
  });
});

// Source: a manual dispatch sharing the pull request's concurrency group cancelled a failed-files retry while its
// shards ran, and Re-run all jobs on attempt three stopped in Plan, so the pull request needed a new commit.
function cancelRetry(state: ReturnType<typeof fixture>) {
  const { prior, listing, jobs } = advanceAfterInterruptedRetry(state);
  prior.conclusion = "cancelled";
  Object.assign(jobs[0], { conclusion: "success", steps: [{ name: "Run timurproko/MyWorkflows/actions/ci-plan@main", conclusion: "success" }] });
  Object.assign(jobs[1], { conclusion: "cancelled", steps: [] });
  Object.assign(jobs[3], { name: "Control-panel tests 4/8", conclusion: "success",
    steps: [{ name: "Set up job", conclusion: "success" }, { name: testStep, conclusion: "success" }] });
  jobs.push({ ...jobs[3], id: jobs[3].id + 5, name: "Control-panel tests 5/8", conclusion: "cancelled",
    steps: [{ name: "Set up job", conclusion: "success" }, { name: testStep, conclusion: "cancelled" }] });
  listing.total_count = jobs.length;
  return jobs;
}

describe("native rerun after a cancelled failed-files retry", () => {
  it("runs the same failed-files retry again on attempt three, and CI required passes on it", async () => {
    const state = fixture();
    const retried = await state.plan();
    cancelRetry(state);
    const retry = await state.plan();
    expect(retry.plan).toEqual(retried.plan);
    expect(retry.receipt).toMatchObject({ attempt: 3, runId, gateId, head, base, merge, tree });
    expect(finishRequired({ ...retry, needs: passed }, state.client)).toEqual({ ok: true, problems: [],
      retry: `PR #627: failed files from the first attempt of run ${runId} passed on merge ${merge} (base ${base}, unchanged head ${head}).`,
    });
  });

  it("still refuses attempt three when a test in the cancelled retry had already failed", async () => {
    const state = fixture();
    const jobs = cancelRetry(state);
    Object.assign(jobs[3], { conclusion: "failure", steps: [{ name: "Set up job", conclusion: "success" }, { name: testStep, conclusion: "failure" }] });
    await expect(state.plan()).rejects.toThrow("attempt 2 was cancelled after a job had already failed");
  });
});

// Source: GitHub's reading of a job that never got a hosted runner, from a nightly run in one adopting repository:
// cancelled with no steps and GitHub's allocation annotation. A pull request run with such a job ends failed because
// CI required fails on it, and Re-run all jobs then refused the cancelled job.
const recoveryReading = JSON.parse(readFileSync(new URL("fixtures/runner-recovery/allocation-only.json", import.meta.url), "utf8"));
const neverAllocated = recoveryReading.jobs.jobs.find((job: { conclusion: string }) => job.conclusion === "cancelled");
const hostTest = "packages/host/test/window-session.test.ts";
const withHost = { ...raw, jobs: { ...raw.jobs,
  host: { name: "macOS host tests", tests: ["packages/host/test/*.test.ts"], retry_step: "Run the group's host test files" } } };

function neverGotRunner(state: ReturnType<typeof fixture>, name: string) {
  const jobs = [...state.jobs.filter((job) => job.name !== name), { ...neverAllocated, run_id: runId, name, steps: [] }];
  state.responses.set(`actions/runs/${runId}/attempts/1/jobs?per_page=100`, { total_count: jobs.length, jobs });
  state.responses.set(`check-runs/${neverAllocated.id}/annotations?per_page=100&page=1`, recoveryReading.annotations[neverAllocated.id]);
  const reads: string[] = [];
  const read = state.client.read;
  state.client.read = (path: string) => { reads.push(path); return read(path); };
  return { jobs, reads };
}

function addHostJob(state: ReturnType<typeof fixture>) {
  const plan = state.artifacts.get("ci-plan/ci-plan.json") as { jobs: Record<string, { state: string; files: string[] }> };
  plan.jobs.host = { state: "run", files: [hostTest] };
  (state.responses.get(`git/trees/${tree}?recursive=1`) as { tree: { mode: string; path: string }[] }).tree.push({ mode: "100644", path: hostTest });
  return () => prepareRetry(state.client, (at: string) => at === base ? withHost : null);
}

describe("native rerun after a job never got a hosted runner", () => {
  it("reruns that job's planned files beside the files that really failed, reading no report for it", async () => {
    const state = fixture();
    const plan = addHostJob(state);
    const { reads } = neverGotRunner(state, "macOS host tests 1/1");
    const retry = await plan();
    expect(retry!.plan.matrix).toEqual({
      "control-panel": { include: [
        { job: "control-panel", group: 4, groups: 8, name: "Control-panel tests 4/8", files: [animation] },
        { job: "control-panel", group: 5, groups: 8, name: "Control-panel tests 5/8", files: [publish] },
      ] },
      host: { include: [{ job: "host", group: 1, groups: 1, name: "macOS host tests 1/1", files: [hostTest] }] },
    });
    expect(retry!.plan.jobs.host).toMatchObject({ state: "run", files: [hostTest] });
    // It failed no test, so a passing retry must not report its files as tests that passed only on retry.
    expect(retry!.plan.flaked.map(({ job, group }: { job: string; group: number }) => `${job} ${group}`)).toEqual(["control-panel 4", "control-panel 5"]);
    expect(reads).toContain(`check-runs/${neverAllocated.id}/annotations?per_page=100&page=1`);
    expect(reads.filter((path) => path.includes("failed-tests-host"))).toEqual([]);
    expect(finishRequired({ ...retry!, needs: { ...passed, host: { result: "success" } } }, state.client).ok).toBe(true);
  });

  it.each([
    ["a group of a job split into several groups", "Control-panel tests 6/8"],
    ["a job that runs no listed test files", "Node tests"],
  ])("plans the pull request's first run when it is %s, since no safe file list exists", async (_, name) => {
    const state = fixture();
    const { reads } = neverGotRunner(state, name);
    const output = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      expect(await state.plan()).toBeNull();
      expect(output.mock.calls).toEqual([[`CI plan: a job of run ${runId} never got a hosted runner and its own test files are not known, so attempt 2 plans the pull request's first run again`]]);
    } finally { output.mockRestore(); }
    expect(reads.filter((path) => path.includes("failed-tests-"))).toEqual([]);
  });

  it("finds the plan in the first attempt's CI required log when that job was the only failure and artifacts are gone", async () => {
    const state = fixture();
    const plan = addHostJob(state);
    for (const job of state.jobs.filter(({ name }) => /^Control-panel tests [45]\/8$/.test(name))) job.conclusion = job.steps![1].conclusion = "success";
    neverGotRunner(state, "macOS host tests 1/1");
    state.responses.set(`actions/runs/${runId}/artifacts?per_page=100&page=1`, { total_count: 1, artifacts: [state.reports.get("ci-plan")] });
    const evidence = captureRetryEvidence({ ...state.client, env: { ...state.env, GITHUB_RUN_ATTEMPT: "1" } },
      JSON.stringify({ mode: "reached", jobs: { "control-panel": { state: "run" }, node: { state: "run" }, native: { state: "skip" },
        host: { state: "run" } }, retryJobs: ["control-panel", "host"] }),
      JSON.stringify({ ...passed, node: { result: "success" }, host: { result: "cancelled" } }), ["plan"]);
    hideArtifacts(state);
    state.responses.set(gateLog, gateLines(retryEvidenceLines(evidence)));
    expect((await plan())!.plan.matrix).toEqual({
      host: { include: [{ job: "host", group: 1, groups: 1, name: "macOS host tests 1/1", files: [hostTest] }] },
    });
  });

  it("still refuses a cancelled job that ran steps or lacks GitHub's allocation annotation", async () => {
    const state = fixture();
    const plan = addHostJob(state);
    const { jobs } = neverGotRunner(state, "macOS host tests 1/1");
    const host = jobs.at(-1)!;
    host.steps = [{ name: "Set up job", conclusion: "success" }, { name: "Run the group's host test files", conclusion: "cancelled" }];
    await expect(plan()).rejects.toThrow("macOS host tests 1/1 did not fail solely in a configured test step");
    host.steps = [];
    state.responses.set(`check-runs/${neverAllocated.id}/annotations?per_page=100&page=1`,
      [{ annotation_level: "failure", title: "", message: "The operation was canceled." }]);
    await expect(plan()).rejects.toThrow("macOS host tests 1/1 did not fail solely in a configured test step");
  });
});

// Source: xrbuild CI run 53134336351 failed its first attempt only in Embedded public boundaries, a whole job with no
// failed-files step, so CI required copied no evidence to its log. Re-run all jobs made GitHub remove the first
// attempt's artifacts, and Plan refused attempt two as having no compatible plan, so no test ran.
function wholeJobFailed(state: ReturnType<typeof fixture>) {
  for (const job of state.jobs.filter(({ name }) => /^Control-panel tests [45]\/8$/.test(name))) job.conclusion = job.steps![1].conclusion = "success";
  state.jobs[1].conclusion = "failure";
  const evidence = captureRetryEvidence({ ...state.client, env: { ...state.env, GITHUB_RUN_ATTEMPT: "1" } },
    JSON.stringify({ mode: "reached", jobs: { "control-panel": { state: "run" }, node: { state: "run" }, native: { state: "skip" } },
      retryJobs: ["control-panel"] }),
    JSON.stringify({ ...passed, node: { result: "failure" } }), ["plan"]);
  hideArtifacts(state);
  state.responses.set(gateLog, gateLines(["CI required failed:", "  - node: planned to run, result failure"]));
  return evidence;
}

describe("native rerun of a first attempt that kept no evidence", () => {
  it("plans the pull request's first run again instead of refusing a plan that no longer exists", async () => {
    const state = fixture();
    expect(wholeJobFailed(state)).toBeNull();
    const output = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      expect(await state.plan()).toBeNull();
      expect(output.mock.calls).toEqual([[`CI plan: the first attempt of run ${runId} kept no plan in its artifacts or its CI required log, so attempt 2 plans the pull request's first run again`]]);
    } finally { output.mockRestore(); }
    expect(state.logRequest).toHaveBeenCalled();
  });

  it("plans the first run again on a later attempt, also after an attempt that ran that first run and failed", async () => {
    const state = fixture();
    wholeJobFailed(state);
    const { jobs } = advanceAfterInterruptedRetry(state);
    jobs[0].conclusion = "success";
    Object.assign(jobs[2], { conclusion: "failure", steps: [{ conclusion: "failure" }] });
    expect(await state.plan()).toBeNull();
  });

  it("still requires every later attempt to have run no tests before it uses evidence from the log", async () => {
    const state = fixture();
    const records = retryEvidenceLines(checkpoint(state));
    hideArtifacts(state);
    state.responses.set(gateLog, gateLines(records));
    const { jobs } = advanceAfterInterruptedRetry(state);
    Object.assign(jobs[2], { conclusion: "failure", steps: [{ conclusion: "failure" }] });
    await expect(state.plan()).rejects.toThrow("attempt 2 did not stop in Plan with CI required failed and every other job skipped");
  });
});

// Source: xrbuild pull request runs whose first attempt failed in a control-panel group and in Embedded public
// boundaries, a whole job with no list of failed tests. Re-run all jobs refused with "Embedded public boundaries did not
// fail solely in a configured test step", so CI ran again only on a new commit.
const wholeRetry = { ...raw, jobs: { ...raw.jobs, node: { ...raw.jobs.node, retry_whole: true } } };

function wholeJobAlsoFailed(state: ReturnType<typeof fixture>, config: typeof raw = wholeRetry, groupsFailed = true) {
  if (!groupsFailed) {
    for (const job of state.jobs.filter(({ name }) => /^Control-panel tests [45]\/8$/.test(name))) job.conclusion = job.steps![1].conclusion = "success";
    for (const name of ["failed-tests-control-panel-4", "failed-tests-control-panel-5"]) state.reports.delete(name);
  }
  state.jobs[1].conclusion = "failure";
  state.responses.set(`actions/runs/${runId}/artifacts?per_page=100&page=1`, { total_count: state.reports.size, artifacts: [...state.reports.values()] });
  // What the first attempt's CI required kept in its log, with the retry jobs ci-plan names for this configuration.
  const evidence = captureRetryEvidence({ ...state.client, env: { ...state.env, GITHUB_RUN_ATTEMPT: "1" } },
    JSON.stringify({ mode: "reached", jobs: { "control-panel": { state: "run" }, node: { state: "run" }, native: { state: "skip" } },
      retryJobs: retryJobs(normalizeConfig(config)) }),
    JSON.stringify({ ...passed, "control-panel": { result: groupsFailed ? "failure" : "success" }, node: { result: "failure" } }), ["plan"]);
  hideArtifacts(state);
  state.responses.set(gateLog, gateLines(evidence ? retryEvidenceLines(evidence) : ["CI required failed:"]));
  return () => prepareRetry(state.client, (at: string) => at === base ? config : null);
}

describe("native rerun after a failed-files group and a whole job both failed", () => {
  it("reruns the whole job beside the failed files, and CI required passes only once both pass", async () => {
    const state = fixture();
    const retry = (await wholeJobAlsoFailed(state)())!;
    expect(retry.plan.matrix).toEqual({ "control-panel": { include: [
      { job: "control-panel", group: 4, groups: 8, name: "Control-panel tests 4/8", files: [animation] },
      { job: "control-panel", group: 5, groups: 8, name: "Control-panel tests 5/8", files: [publish] },
    ] } });
    expect(retry.plan.jobs.node).toEqual({ state: "run", reason: "a whole job that failed: reruns whole", full: false, files: [] });
    expect(retry.plan.flaked.map(({ job, group }: { job: string; group: number }) => `${job} ${group}`)).toEqual(["control-panel 4", "control-panel 5"]);
    expect(finishRequired({ ...retry, needs: passed }, state.client).problems).toEqual(["node: planned to run, result skipped"]);
    expect(finishRequired({ ...retry, needs: { ...passed, node: { result: "failure" } } }, state.client).ok).toBe(false);
    expect(finishRequired({ ...retry, needs: { ...passed, node: { result: "success" } } }, state.client)).toEqual({ ok: true, problems: [],
      retry: `PR #627: failed files and the whole job Node tests from the first attempt of run ${runId} passed on merge ${merge} (base ${base}, unchanged head ${head}).`,
    });
  });

  it("reruns only the whole job when it failed alone, from the plan its CI required log kept", async () => {
    const state = fixture();
    const retry = (await wholeJobAlsoFailed(state, wholeRetry, false)())!;
    expect(retry.plan.matrix).toEqual({});
    expect(retry.plan.jobs).toMatchObject({ "control-panel": { state: "skip" }, node: { state: "run" }, native: { state: "skip" } });
    expect(finishRequired({ ...retry, needs: { ...passed, "control-panel": { result: "skipped" }, node: { result: "success" } } }, state.client).retry)
      .toBe(`PR #627: the whole job Node tests from the first attempt of run ${runId} passed on merge ${merge} (base ${base}, unchanged head ${head}).`);
  });

  it("plans the pull request's first run again when the whole job has no retry_whole", async () => {
    const state = fixture();
    const plan = wholeJobAlsoFailed(state, raw);
    const output = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      expect(await plan()).toBeNull();
      expect(output.mock.calls.at(-1)).toEqual([`CI plan: Node tests of run ${runId} failed, and a retry reruns a whole job only with retry_whole, so attempt 2 plans the pull request's first run again`]);
    } finally { output.mockRestore(); }
  });

  it("accepts retry_whole only as true or false on a whole job that pull requests run", () => {
    const jobs = (job: object) => ({ ...raw, jobs: { ...raw.jobs, extra: job } });
    expect(retryJobs(normalizeConfig(wholeRetry))).toEqual(["control-panel", "node"]);
    expect(() => normalizeConfig(jobs({ name: "Extra", retry_whole: "true" }))).toThrow("jobs.extra.retry_whole must be true or false");
    expect(() => normalizeConfig(jobs({ name: "Extra", tests: ["x/*.test.ts"], retry_whole: true }))).toThrow("jobs.extra.retry_whole must be true or false");
    expect(() => normalizeConfig(jobs({ name: "Extra", nightly_only: true, retry_whole: true }))).toThrow("jobs.extra.retry_whole must be true or false");
  });
});

// Source: an adopting repository calls the nightly gate on every event, so each attempt of its pull request runs has a
// green "Nightly gate / Nightly gate" job that Plan waits on.
describe("native recovery after an attempt whose nightly gate passed before Plan stopped", () => {
  function gatedInterruption(state: ReturnType<typeof fixture>, gateEnded: string) {
    const { listing, jobs } = advanceAfterInterruptedRetry(state);
    Object.assign(jobs[0], { started_at: "2026-12-29T13:39:45Z" });
    jobs.push(Object.assign({ ...jobs[2], id: jobs[2].id + 7, name: "Nightly gate / Nightly gate", conclusion: "success",
      steps: [{ conclusion: "success" }] }, { started_at: "2026-12-29T13:39:31Z", completed_at: gateEnded }));
    listing.total_count = jobs.length;
  }

  it("recovers the original failed files on attempt three and passes CI required", async () => {
    const state = fixture();
    const records = retryEvidenceLines(checkpoint(state));
    hideArtifacts(state);
    state.responses.set(gateLog, gateLines(records));
    gatedInterruption(state, "2026-12-29T13:39:42Z");
    const retry = await state.plan();
    expect(retry.plan.jobs["control-panel"].files).toEqual([animation, publish]);
    expect(finishRequired({ ...retry, needs: passed }, state.client).ok).toBe(true);
  });

  it("still refuses a job that succeeded after Plan started", async () => {
    const state = fixture();
    gatedInterruption(state, "2026-12-29T13:39:50Z");
    await expect(state.plan()).rejects.toThrow("attempt 2 did not stop in Plan with CI required failed and every other job skipped");
  });
});

describe("retry on the current PR test merge", () => {
  it("selects just the reported failures, not smoke or the previous successful jobs, and pins the checkout", async () => {
    const state = fixture();
    const { plan, receipt } = await state.plan();
    expect(plan.mode).toBe("retry");
    expect(plan.matrix).toEqual({ "control-panel": { include: [
      { job: "control-panel", group: 4, groups: 8, name: "Control-panel tests 4/8", files: [animation] },
      { job: "control-panel", group: 5, groups: 8, name: "Control-panel tests 5/8", files: [publish] },
    ] } });
    expect(plan.jobs.node.state).toBe("skip");
    expect(receipt).toMatchObject({ head, base, merge, runId, suiteId, gateId });
  });

  it("refuses a known conflict or a cached merge for any other PR head", async () => {
    const state = fixture();
    state.pr.mergeable = false;
    await expect(state.plan()).rejects.toThrow("has not confirmed a clean merge");
    state.pr.mergeable = true;
    state.commit.parents[1].sha = priorBase;
    await expect(state.plan()).rejects.toThrow("does not identify a base and the unchanged PR head as its two parents");
  });

  it("refuses an unavailable report or a report naming a file missing from the test merge", async () => {
    const state = fixture();
    const key = "failed-tests-control-panel-5/failed-tests.json";
    const report = state.artifacts.get(key);
    state.artifacts.delete(key);
    await expect(state.plan()).rejects.toThrow("missing or invalid report for control-panel group 5");
    state.artifacts.set(key, report);
    state.responses.set(`git/trees/${tree}?recursive=1`, { truncated: false, tree: [{ mode: "100644", path: animation }] });
    await expect(state.plan()).rejects.toThrow("not an eligible test in the merge");
  });

  it("refuses a first-attempt report replaced during the native retry", async () => {
    const state = fixture();
    state.responses.set(gateLog, gateLines(retryEvidenceLines(checkpoint(state))));
    state.reports.get("failed-tests-control-panel-4")!.created_at = "2026-12-29T13:45:00Z";
    await expect(state.plan()).rejects.toThrow("missing or invalid report for control-panel group 4");
  });

  it("does not substitute a test retry for a setup failure, also beside a failed whole job", async () => {
    const state = fixture();
    const steps = state.jobs.find(({ name }) => name === "Control-panel tests 4/8")!.steps!;
    steps[0].conclusion = "failure";
    await expect(state.plan()).rejects.toThrow("did not fail solely in a configured test step");
    state.jobs[1].conclusion = "failure";
    await expect(state.plan()).rejects.toThrow("Control-panel tests 4/8 did not fail solely in a configured test step");
  });

  it("lets the native gate pass with read-only credentials only after the planned jobs succeed", async () => {
    const state = fixture();
    const retry = await state.plan();
    expect(finishRequired({ ...retry, needs: { ...passed, "control-panel": { result: "failure" } } }, state.client)).toEqual({
      ok: false, problems: ["control-panel: planned to run, result failure"],
    });
    expect(finishRequired({ ...retry, needs: passed }, state.client)).toEqual({ ok: true, problems: [],
      retry: `PR #627: failed files from the first attempt of run ${runId} passed on merge ${merge} (base ${base}, unchanged head ${head}).`,
    });
  });

  it("fails the gate after the head moves", async () => {
    const state = fixture();
    const retry = await state.plan();
    state.pr.head.sha = priorBase;
    expect(finishRequired({ ...retry, needs: passed }, state.client)).toEqual({ ok: false,
      problems: ["PR CI retry refused: the failed run is not for the current PR head"],
    });
  });
});

async function withGitMerge(scenario: string, use: (state: ReturnType<typeof fixture>, git: (repo: string, ...args: string[]) => string,
  refs: { workspace: string; published: string; remote: string; base: string; head: string; merge: string;
    advance: (file: string, text: string) => string }) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), "ci-stale-retry-test-"));
  const published = join(root, "published.git");
  const workspace = join(root, "worker");
  const remote = pathToFileURL(published).href;
  const { GIT_AUTHOR_NAME, GIT_AUTHOR_EMAIL, GIT_COMMITTER_NAME, GIT_COMMITTER_EMAIL, ...env } = process.env;
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, {
    cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }).trimEnd();
  const write = (file: string, text: string) => {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${text}\n`);
  };
  const commit = (subject: string) => {
    git(root, "add", "--all");
    git(root, "commit", "-qm", subject);
    return git(root, "rev-parse", "HEAD");
  };
  try {
    git(root, "init", "-qb", "main");
    git(root, "config", "user.name", "Repository maintainer");
    git(root, "config", "user.email", "maintainer@example.test");
    git(root, "config", "commit.gpgsign", "false");
    git(root, "config", "core.autocrlf", "false");
    write(animation, "export const animationPreference = 'system';");
    write(publish, "export const releaseChannel = 'preview';");
    write(smoke, "export const deliveryCheck = 'required';");
    const oldBase = commit("Add control-panel browser test inputs");
    git(root, "switch", "-qc", "respect-reduced-motion");
    let mergeBase = oldBase;
    if (scenario === "unrelated base") {
      write(smoke, "export const deliveryCheck = 'preview';");
      mergeBase = commit("Record the replaced default-branch tip in the PR history");
    }
    write(animation, "export const animationPreference = 'reduced';");
    const head = commit("Respect reduced motion in the animation test");
    const tree = git(root, "rev-parse", "HEAD^{tree}");
    const merge = git(root, "commit-tree", tree, "-p", mergeBase, "-p", head, "-m", "Old test merge");
    git(root, "switch", "-q", "main");
    if (scenario === "conflict") write(animation, "export const animationPreference = 'full';");
    else if (scenario === "deleted failure") git(root, "rm", "--", publish);
    else write(smoke, "export const deliveryCheck = 'passed';");
    const base = commit("Update default-branch control-panel checks");
    // "fresh": GitHub has already remade its test merge on the live base, so the plan uses it as is.
    const fresh = scenario === "fresh" ? git(root, "merge-tree", "--write-tree", "--no-messages", base, head) : null;
    const test = fresh ? { merge: git(root, "commit-tree", fresh, "-p", base, "-p", head, "-m", "Current test merge"), mergeBase: base, tree: fresh }
      : { merge, mergeBase, tree };
    git(root, "init", "-q", "--bare", published);
    git(root, "push", remote, "refs/heads/main", `${scenario === "changed pull ref" ? oldBase : head}:refs/pull/627/head`,
      `${test.merge}:refs/pull/627/merge`);
    const advance = (file: string, text: string) => {
      write(file, text);
      const moved = commit("Merge another pull request into the default branch");
      git(root, "push", "-q", remote, "refs/heads/main");
      return moved;
    };
    await use(fixture({ head, base, ...test, remote }), git, { workspace, published, remote, base, head, merge: test.merge, advance });
  } finally { rmSync(root, { force: true, recursive: true }); }
}

describe("retry when GitHub caches a test merge from before main advanced", () => {
  it.each([2, 3])("verifies a checkout of the live base and unchanged head despite a cached PR base on attempt %i", async (attempt) => {
    await withGitMerge("clean", async (state, git, { workspace, published, remote, base, head, merge }) => {
      // GitHub can report the same stale base in both the PR and the test merge's first parent.
      state.pr.base.sha = state.commit.parents[0].sha;
      if (attempt === 3) advanceAfterInterruptedRetry(state);
      const retry = await state.plan();
      expect(retry.receipt.merge).not.toBe(merge);
      git(dirname(workspace), "clone", "-q", "--depth=1", "--branch", "main", remote, workspace);
      git(workspace, "fetch", "-q", "--depth=1", "origin", "refs/pull/627/merge");
      git(workspace, "checkout", "-q", "--detach", "FETCH_HEAD");
      if (attempt === 3) {
        expect(() => checkoutRetry(state.env, { ...retry.receipt, attempt: 2 }, workspace, remote))
          .toThrow("the local checkout needs a stale-merge receipt for this native pull request retry");
      }
      checkoutRetry(state.env, retry.receipt, workspace, remote);
      expect(git(workspace, "show", "-s", "--format=%P", "HEAD")).toBe(`${base} ${head}`);
      expect(git(workspace, "rev-parse", "HEAD^{tree}")).toBe(retry.receipt.tree);
      expect(readFileSync(join(workspace, animation), "utf8").trim()).toBe("export const animationPreference = 'reduced';");
      expect(readFileSync(join(workspace, smoke), "utf8").trim()).toBe("export const deliveryCheck = 'passed';");
      expect(finishRequired({ ...retry, needs: passed }, state.client).ok).toBe(true);
      expect(git(published, "show-ref").split("\n")).toEqual([
        `${base} refs/heads/main`, `${head} refs/pull/627/head`, `${merge} refs/pull/627/merge`,
      ]);
    });
  });

  it.each([
    ["conflict", "the current base and unchanged PR head conflict"],
    ["deleted failure", "not an eligible test in the merge"],
    ["changed pull ref", "the PR head changed during Git fetch"],
    ["unrelated base", "the stale test merge base is not an ancestor of the current base"],
  ])("fails closed before testing: %s", async (scenario, reason) => {
    await withGitMerge(scenario, async (state) => {
      await expect(state.plan()).rejects.toThrow(reason);
    });
  });

  it("accepts refreshed GitHub metadata only when it names the tree the retry tested", async () => {
    await withGitMerge("clean", async (state, git, { workspace, base, head }) => {
      const root = dirname(workspace);
      const retry = await state.plan();
      const observe = (merge: string) => {
        state.pr.merge_commit_sha = merge;
        state.responses.set(`commits/${merge}`, { sha: merge, parents: [{ sha: base }, { sha: head }],
          commit: { tree: { sha: git(root, "rev-parse", `${merge}^{tree}`) } } });
      };
      const differentTree = git(root, "rev-parse", `${base}^{tree}`);
      observe(git(root, "commit-tree", differentTree, "-p", base, "-p", head, "-m", "Test merge with different contents"));
      expect(finishRequired({ ...retry, needs: passed }, state.client).problems[0]).toContain("tested PR snapshot is no longer current");
      git(root, "merge", "--no-ff", "-qm", "Refreshed test merge", head);
      observe(git(root, "rev-parse", "HEAD"));
      expect(finishRequired({ ...retry, needs: passed }, state.client).ok).toBe(true);
    });
  });
});

const checkOutRetryWorkspace = (git: (repo: string, ...args: string[]) => string, workspace: string, remote: string) => {
  git(dirname(workspace), "clone", "-q", "--depth=1", "--branch", "main", remote, workspace);
  git(workspace, "fetch", "-q", "--depth=1", "origin", "refs/pull/627/merge");
  git(workspace, "checkout", "-q", "--detach", "FETCH_HEAD");
};
const movedOn = ({ merge, base, head, tip }: Record<"merge" | "base" | "head" | "tip", string>) => `PR #627: failed files from the first`
  + ` attempt of run ${runId} passed on merge ${merge} (base ${base}, unchanged head ${head}); the default branch has since moved to ${tip},`
  + " which merges with the unchanged head without conflicts.";

// Source: xrbuild PR #706. Two native retries stopped at checkout with "the base or PR head changed during Git fetch" and
// one passed its failed file but failed CI required with "the tested PR snapshot is no longer current", each time because
// another pull request merged into main after the retry was planned. A pull request may merge without updating to main
// when it has no conflicts, so the retry must too.
describe("retry after the default branch moves on", () => {
  it("checks out the planned merge after main moved and passes the gate while GitHub recomputes mergeability", async () => {
    await withGitMerge("clean", async (state, git, { workspace, remote, base, head, advance }) => {
      const retry = await state.plan();
      expect(retry.receipt).toMatchObject({ base, head, staleBase: expect.any(String) });
      const moved = advance(publish, "export const releaseChannel = 'stable';");
      checkOutRetryWorkspace(git, workspace, remote);
      checkoutRetry(state.env, retry.receipt, workspace, remote);
      expect(git(workspace, "show", "-s", "--format=%P", "HEAD")).toBe(`${base} ${head}`);
      expect(git(workspace, "rev-parse", "HEAD^{tree}")).toBe(retry.receipt.tree);
      expect(readFileSync(join(workspace, publish), "utf8").trim()).toBe("export const releaseChannel = 'preview';");
      state.branch.commit.sha = moved;
      state.pr.mergeable = null;
      expect(finishRequired({ ...retry, needs: passed }, state.client)).toEqual({ ok: true, problems: [],
        retry: movedOn({ merge: retry.receipt.merge, base, head, tip: moved }) });
    });
  });

  it("passes the gate on GitHub's own test merge after main moved", async () => {
    await withGitMerge("fresh", async (state, _git, { base, head, merge, advance }) => {
      const retry = await state.plan();
      expect(retry.receipt.merge).toBe(merge);
      expect(retry.receipt).not.toHaveProperty("staleBase");
      const moved = advance(publish, "export const releaseChannel = 'stable';");
      state.branch.commit.sha = moved;
      state.pr.mergeable = null;
      expect(finishRequired({ ...retry, needs: passed }, state.client)).toEqual({ ok: true, problems: [],
        retry: movedOn({ merge, base, head, tip: moved }) });
    });
  });

  it("plans against the tip it read when main moves during the plan's Git fetch", async () => {
    await withGitMerge("clean", async (state, _git, { base, head, advance }) => {
      advance(publish, "export const releaseChannel = 'stable';");
      const { receipt } = await state.plan();
      expect(receipt).toMatchObject({ base, head });
    });
  });

  it("checks the newer tip when main moves during the gate's own Git check", async () => {
    await withGitMerge("clean", async (state, _git, { base, head, advance }) => {
      const retry = await state.plan();
      const moved = advance(publish, "export const releaseChannel = 'stable';");
      let reads = 0;
      state.responses.set("branches/main", { get commit() { return { sha: reads++ ? moved : base }; } });
      expect(finishRequired({ ...retry, needs: passed }, state.client)).toEqual({ ok: true, problems: [],
        retry: movedOn({ merge: retry.receipt.merge, base, head, tip: moved }) });
    });
  });

  // GitHub answers mergeable: null while its background job recomputes the verdict after main moves, and documents asking again.
  it("plans once GitHub's pending mergeability verdict arrives, and refuses after a bounded wait without one", async () => {
    const state = fixture();
    state.pr.mergeable = null;
    const waits: number[] = [];
    state.client.wait = async (ms: number) => { waits.push(ms); state.pr.mergeable = true; };
    expect((await state.plan()).plan.mode).toBe("retry");
    expect(waits).toHaveLength(1);
    state.pr.mergeable = null;
    waits.length = 0;
    state.client.wait = async (ms: number) => { waits.push(ms); };
    await expect(state.plan()).rejects.toThrow("GitHub has not computed mergeability yet");
    expect(waits.length).toBeGreaterThan(1);
    expect(waits.reduce((total, ms) => total + ms, 0)).toBeLessThanOrEqual(30_000);
  });

  it("refuses the gate when the moved main conflicts with the unchanged head", async () => {
    await withGitMerge("fresh", async (state, _git, { advance }) => {
      const retry = await state.plan();
      state.branch.commit.sha = advance(animation, "export const animationPreference = 'full';");
      state.pr.mergeable = null;
      expect(finishRequired({ ...retry, needs: passed }, state.client)).toEqual({ ok: false,
        problems: ["PR CI retry refused: the moved default branch and unchanged PR head conflict"] });
    });
  });

  it("refuses the gate when GitHub reports a conflict with the moved main", async () => {
    const state = fixture();
    const retry = await state.plan();
    state.branch.commit.sha = priorBase;
    state.pr.mergeable = false;
    expect(finishRequired({ ...retry, needs: passed }, state.client)).toEqual({ ok: false,
      problems: ["PR CI retry refused: the moved default branch and unchanged PR head conflict"] });
  });

  it("refuses the checkout when the head changed after main moved", async () => {
    await withGitMerge("clean", async (state, git, { workspace, remote, head, advance }) => {
      const retry = await state.plan();
      advance(publish, "export const releaseChannel = 'stable';");
      const root = dirname(workspace);
      const pushed = git(root, "commit-tree", `${head}^{tree}`, "-p", head, "-m", "Address review feedback");
      git(root, "push", "-q", remote, `+${pushed}:refs/pull/627/head`);
      checkOutRetryWorkspace(git, workspace, remote);
      expect(() => checkoutRetry(state.env, retry.receipt, workspace, remote)).toThrow("the PR head changed during Git fetch");
    });
  });

  it("refuses the gate when the planned base is no longer on the rewritten main", async () => {
    await withGitMerge("clean", async (state, git, { workspace, remote, base }) => {
      const retry = await state.plan();
      const root = dirname(workspace);
      const rewritten = git(root, "commit-tree", `${base}^{tree}`, "-p", `${base}~1`, "-m", "Rewrite the default branch");
      git(root, "push", "-q", "--force", remote, `${rewritten}:refs/heads/main`);
      state.branch.commit.sha = rewritten;
      expect(finishRequired({ ...retry, needs: passed }, state.client)).toEqual({ ok: false,
        problems: ["PR CI retry refused: the planned base is no longer on the default branch"] });
    });
  });
});
