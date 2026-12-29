import { describe, expect, it } from "vitest";
import { finishRequired } from "../scripts/ci-required.mjs";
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
const dispatchId = 52499580392;
const workflowId = 408347351;
const app = { id: 15368, slug: "github-actions" };
const sourceListing = (headSha: string) => `actions/workflows/${workflowId}/runs?event=pull_request&head_sha=${headSha}&per_page=1`;
const raw = {
  jobs: {
    "control-panel": { name: "Control-panel tests", tests: ["packages/control-panel/test/*.test.ts"], smoke: [smoke], retry_step: testStep },
    node: { name: "Node tests" },
    native: { name: "Host build and tests", nightly_only: true },
  },
  max_test_jobs: { pull_request: 8, night: 8 },
};

function fixture() {
  const pr = { number: 627, state: "open", draft: false, mergeable: true, merge_commit_sha: merge,
    head: { sha: head, repo: { full_name: repo } }, base: { sha: base, ref: "main", repo: { full_name: repo, default_branch: "main" } } };
  const run = { id: runId, workflow_id: workflowId, event: "pull_request", status: "completed", conclusion: "failure",
    run_attempt: 1, head_sha: head, pull_requests: [{ number: pr.number }] };
  const branch = { commit: { sha: base } };
  const commit = { sha: merge, parents: [{ sha: base }, { sha: head }], commit: { tree: { sha: tree } } };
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
  const listing: { workflow_runs: Partial<typeof run>[] } = { workflow_runs: [{ ...run }] };
  const responses = new Map<string, unknown>([
    [`actions/runs/${runId}`, run],
    [`actions/runs/${dispatchId}`, { workflow_id: workflowId }],
    [`pulls/${pr.number}`, pr],
    [sourceListing(head), listing],
    ["branches/main", branch],
    [`commits/${merge}`, commit],
    [`actions/runs/${runId}/jobs?per_page=100`, { total_count: jobs.length, jobs }],
    [`check-runs/${gateId}`, { app, head_sha: head, name: "CI required", status: "completed", conclusion: "failure" }],
    [`git/trees/${tree}?recursive=1`, inventory],
  ]);
  const artifacts = new Map<string, unknown>([
    ["ci-plan/ci-plan.json", { version: 1, mode: "reached", jobs: {
      "control-panel": { state: "run", files: [publish, animation, smoke] }, node: { state: "run", files: [] }, native: { state: "skip", files: [] },
    } }],
    ["failed-tests-control-panel-4/failed-tests.json", { version: 1, job: "control-panel", group: "4", files: [animation] }],
    ["failed-tests-control-panel-5/failed-tests.json", { version: 1, job: "control-panel", group: "5", files: [publish] }],
  ]);
  const writes: unknown[] = [];
  const client = retryClient({ GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: String(dispatchId),
    GITHUB_REF: "refs/heads/main", GITHUB_SHA: base, GITHUB_SERVER_URL: "https://github.com" }, (args, input) => {
    const path = args[1].slice(`repos/${repo}/`.length);
    if (args.includes("POST")) {
      if (path !== "check-runs") throw new Error(`Unexpected write: ${path}`);
      const payload = JSON.parse(input);
      writes.push(payload);
      return JSON.stringify({ ...payload, app });
    }
    if (!responses.has(path)) throw new Error(`Unexpected read: ${path}`);
    return JSON.stringify(responses.get(path));
  });
  return { client, branch, pr, commit, jobs, artifacts, responses, writes, listing, run,
    plan: () => prepareRetry(client, String(runId), raw, (run, name, file) => run === runId ? artifacts.get(`${name}/${file}`) : null) };
}

const passed = { plan: { result: "success" }, "control-panel": { result: "success" }, node: { result: "skipped" }, native: { result: "skipped" } };

describe("retry source freshness after a false replacement refusal", () => {
  it("plans a retry when only the direct run record reports the first attempt", () => {
    const state = fixture();
    delete state.listing.workflow_runs[0].run_attempt;
    expect(state.plan().plan.mode).toBe("retry");
  });

  it("uses current run details when the same attempt is still in progress in the listing", () => {
    const state = fixture();
    Object.assign(state.listing.workflow_runs[0], { status: "in_progress", conclusion: null });
    expect(state.plan().plan.mode).toBe("retry");
  });

  it("refuses when the listing does not identify a latest run", () => {
    const state = fixture();
    state.listing.workflow_runs = [];
    expect(state.plan).toThrow("GitHub did not identify the latest pull_request run");
  });

  it("refuses a different latest run even before it completes", () => {
    const state = fixture();
    Object.assign(state.listing.workflow_runs[0], { id: 52553867948, status: "queued", conclusion: null });
    expect(state.plan).toThrow("a newer run replaced the source run");
  });

  it("refuses a newer attempt already visible in the listing", () => {
    const state = fixture();
    state.listing.workflow_runs[0].run_attempt = 2;
    expect(state.plan).toThrow("the latest listed run does not match the source attempt");
  });

  it("does not publish if the run was rerun between reading its details and the latest-run listing", () => {
    const state = fixture();
    const retry = state.plan();
    delete state.listing.workflow_runs[0].run_attempt;
    const read = state.client.read;
    state.client.read = (path: string) => {
      const response = read(path);
      if (path === sourceListing(head)) Object.assign(state.run, { run_attempt: 2, status: "in_progress", conclusion: null });
      return response;
    };
    expect(finishRequired({ ...retry, needs: passed }, state.client).problems[0]).toContain("the latest source run no longer confirms");
    expect(state.writes).toEqual([]);
  });
});

describe("retry on the current PR test merge", () => {
  it("selects just the reported failures, not smoke or the previous successful jobs, and pins the checkout", () => {
    const state = fixture();
    const { plan, receipt } = state.plan();
    expect(plan.mode).toBe("retry");
    expect(plan.matrix["control-panel"].include.flatMap(({ files }) => files).sort()).toEqual([animation, publish]);
    expect(Object.keys(plan.matrix)).toEqual(["control-panel"]);
    expect(plan.jobs.node.state).toBe("skip");
    expect(receipt).toMatchObject({ head, base, merge });
    expect(state.writes).toEqual([]);
  });

  it("refuses a conflict or a cached merge from before main advanced", () => {
    const state = fixture();
    state.pr.mergeable = false;
    expect(state.plan).toThrow("has not confirmed a clean merge");
    state.pr.mergeable = true;
    state.commit.parents[0].sha = priorBase;
    expect(state.plan).toThrow("does not have the current base and unchanged PR head as parents");
  });

  it("refuses an unavailable report or a report naming a file missing from the test merge", () => {
    const state = fixture();
    const key = "failed-tests-control-panel-5/failed-tests.json";
    const report = state.artifacts.get(key);
    state.artifacts.delete(key);
    expect(state.plan).toThrow("missing or invalid report for control-panel group 5");
    state.artifacts.set(key, report);
    state.responses.set(`git/trees/${tree}?recursive=1`, { truncated: false, tree: [{ mode: "100644", path: animation }] });
    expect(state.plan).toThrow("not an eligible test in the merge");
  });

  it("does not substitute a test retry for a setup failure or an unrelated failed check", () => {
    const state = fixture();
    const steps = state.jobs.find(({ name }) => name === "Control-panel tests 4/8")!.steps!;
    steps[0].conclusion = "failure";
    expect(state.plan).toThrow("did not fail solely in a configured test step");
    steps[0].conclusion = "success";
    state.jobs[1].conclusion = "failure";
    expect(state.plan).toThrow("Node tests did not fail solely in a configured test step");
  });

  it("publishes the unchanged head's required check only when the retry gate passes on the still-current snapshot", () => {
    const state = fixture();
    const retry = state.plan();
    expect(finishRequired({ ...retry, needs: { ...passed, "control-panel": { result: "failure" } } }, state.client).ok).toBe(false);
    expect(state.writes).toEqual([]);
    expect(finishRequired({ ...retry, needs: passed }, state.client).ok).toBe(true);
    expect(state.writes).toEqual([{
      name: "CI required", head_sha: head, status: "completed", conclusion: "success",
      details_url: `https://github.com/${repo}/actions/runs/${dispatchId}`,
      output: { title: "Failed-test retry passed", summary: `PR #627: failed files from run ${runId} passed on test merge ${merge} (base ${base}, unchanged head ${head}).` },
    }]);
  });

  it("does not publish a passing retry after the base or head moves", () => {
    const state = fixture();
    const retry = state.plan();
    state.branch.commit.sha = priorBase;
    expect(finishRequired({ ...retry, needs: passed }, state.client).problems[0]).toContain("default branch moved");
    state.branch.commit.sha = base;
    state.pr.head.sha = priorBase;
    expect(finishRequired({ ...retry, needs: passed }, state.client).problems[0]).toContain("not for the current PR head");
    expect(state.writes).toEqual([]);
  });
});
