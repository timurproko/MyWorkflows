import { describe, expect, it, vi } from "vitest";
import replay from "./fixtures/ready-label/xrbuild-124-github-clean.json";
import captureFailure from "./fixtures/ready-label/xrbuild-122-capture-unavailable.json";
import queuedCancellation from "./fixtures/ready-label/herdr-181-advisory-cancelled.json";
import { githubMergeReadiness, MERGE_CHECKS_QUERY } from "../scripts/ready-label-merge-state.mjs";

function fixture(state = "CLEAN") {
  const graphql: any = structuredClone(replay.graphql), pull = graphql.data.repository.pullRequest;
  pull.mergeStateStatus = state;
  const node: any = { __typename: "CheckRun", databaseId: 300, name: "review-labels / Reconcile managed review labels (advisory) (124)",
    isRequired: false, status: "COMPLETED", conclusion: "CANCELLED", detailsUrl: `https://github.com/${replay.repository}/actions/runs/99/job/100`,
    checkSuite: { databaseId: 200, app: { databaseId: 15368, slug: "github-actions" } } };
  const contexts: any = { nodes: [node], pageInfo: { hasNextPage: false, endCursor: null } };
  pull.commits = { nodes: [{ commit: { oid: replay.head, statusCheckRollup: { contexts } } }] };
  const run: any = { id: 99, run_attempt: 1, repository: { full_name: replay.repository }, head_sha: replay.head, check_suite_id: 200,
    referenced_workflows: [{ path: "timurproko/MyWorkflows/.github/workflows/review-labels.yml@main", sha: "a".repeat(40) }] };
  const job: any = { id: 100, run_id: 99, run_attempt: 1, head_sha: replay.head, name: node.name,
    status: "completed", conclusion: "cancelled", check_run_url: `https://api.github.com/repos/${replay.repository}/check-runs/300` };
  const readApi = vi.fn(async () => structuredClone(graphql));
  const get = vi.fn(async path => {
    if (path === "/actions/runs/99") return structuredClone(run);
    if (path === "/actions/runs/99/attempts/1/jobs?per_page=100&page=1") return { jobs: [structuredClone(job)] };
    throw new Error(`unexpected protected check read ${path}`);
  });
  const evaluate = () => githubMergeReadiness({ repository: replay.repository, number: replay.number, head: replay.head, base: "main", readApi, get });
  return { graphql, pull, node, contexts, run, job, readApi, get, evaluate };
}

describe("GitHub owns protected readiness, not latest required attempt selection", () => {
  it("PR 124: later dispatch red plus PR green and GitHub CLEAN qualifies without reading checks", async () => {
    const [green, red] = replay.checks;
    expect(red.started_at > green.started_at).toBe(true);
    expect(red.name).toBe(green.name); expect(red.conclusion).toBe("failure");
    const f = fixture();
    expect(await f.evaluate()).toEqual({ green: true, reason: "GitHub merge state CLEAN" });
    expect(f.get).not.toHaveBeenCalled(); expect(f.readApi).toHaveBeenCalledOnce();
    expect(f.readApi.mock.calls[0][2].query).not.toContain("statusCheckRollup");
  });
  it.each(["CLEAN", "HAS_HOOKS"])("accepts head-bound %s", async state => {
    expect(await fixture(state).evaluate()).toMatchObject({ green: true });
  });
  it.each(["BLOCKED", "BEHIND", "DIRTY", "DRAFT"])("refuses %s even with complete delivery elsewhere", async state => {
    expect(await fixture(state).evaluate()).toMatchObject({ green: false, reason: `GitHub merge state ${state}` });
  });
  it.each(["draft", "closed", "conflict", "head", "base", "repository", "errors", "unknown"])("never certifies invalid or %s evidence", async kind => {
    const f = fixture();
    if (kind === "draft") f.pull.isDraft = true;
    if (kind === "closed") f.pull.state = "MERGED";
    if (kind === "conflict") f.pull.mergeable = "CONFLICTING";
    if (kind === "head") f.pull.headRefOid = "b".repeat(40);
    if (kind === "base") f.pull.baseRefName = "other";
    if (kind === "repository") f.graphql.data.repository.nameWithOwner = "other/repo";
    if (kind === "errors") f.graphql.errors = [{ message: "not logged" }];
    if (kind === "unknown") f.pull.mergeable = "UNKNOWN";
    expect(await f.evaluate()).toMatchObject({ green: false });
  });
  it("UNKNOWN requests a short retry rather than guessing green", async () => {
    expect(await fixture("UNKNOWN").evaluate()).toMatchObject({ green: false, retryable: true });
  });
});

describe("UNSTABLE is ready only for positively proven own non-required advisory checks", () => {
  it.each([
    [captureFailure, "failure"], [captureFailure, "neutral"], [queuedCancellation, "cancelled"],
  ] as const)("accepts real advisory provenance without requiring that advisory to pass: %j / %s", async (snapshot, conclusion) => {
    const { repository, number, head, run } = snapshot;
    const job = { ...snapshot.job, conclusion };
    const node: any = { __typename: "CheckRun", databaseId: job.id, name: job.name, isRequired: false,
      status: "COMPLETED", conclusion: conclusion.toUpperCase(), detailsUrl: job.html_url,
      checkSuite: { databaseId: run.check_suite_id, app: { databaseId: 15368, slug: "github-actions" } } };
    const pull = { number, state: "OPEN", isDraft: false, headRefOid: head, baseRefName: "main", mergeable: "MERGEABLE", mergeStateStatus: "UNSTABLE",
      commits: { nodes: [{ commit: { oid: head, statusCheckRollup: { contexts: { nodes: [node], pageInfo: { hasNextPage: false } } } } }] } };
    const readApi = vi.fn(async () => ({ data: { repository: { nameWithOwner: repository, pullRequest: structuredClone(pull) } } }));
    const get = vi.fn(async path => {
      if (path === `/actions/runs/${run.id}`) return structuredClone(run);
      if (path === `/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100&page=1`) return { jobs: [structuredClone(job)] };
      throw new Error(`unexpected advisory provenance read ${path}`);
    });
    const evaluate = () => githubMergeReadiness({ repository, number, head, base: "main", readApi, get });
    expect(await evaluate()).toMatchObject({ green: true, reason: expect.stringContaining("only proven non-required") });
    node.isRequired = true;
    expect(await evaluate()).toMatchObject({ green: false });
    // Pending product CI still blocks Herdr. The advisory exception never changes
    // GitHub BLOCKED to green merely because an Approved label is assigned.
    node.isRequired = false; pull.mergeStateStatus = "BLOCKED";
    expect(await evaluate()).toMatchObject({ green: false, reason: "GitHub merge state BLOCKED" });
  });
  it("accepts our canceled advisory with exact App/run/attempt/job/suite/head proof", async () => {
    const f = fixture("UNSTABLE");
    expect(await f.evaluate()).toMatchObject({ green: true, reason: expect.stringContaining("only proven non-required") });
    expect(f.readApi.mock.calls[1][2].query).toBe(MERGE_CHECKS_QUERY);
  });
  it.each(["Capture delivery push evidence (advisory)", "Policy and default-branch health (advisory)", "Sync the base labels", "Clear the closed pull request's managed review labels"])("can prove the actual delivery advisory %s without exempting required jobs", async name => {
    const f = fixture("UNSTABLE"); f.node.name = `delivery / ${name}`; f.job.name = f.node.name;
    f.run.referenced_workflows[0].path = "timurproko/MyWorkflows/.github/workflows/delivery.yml@main";
    expect(await f.evaluate()).toMatchObject({ green: true });
  });
  it.each(["required", "external", "name", "url", "suite", "run-head", "run-attempt", "run-repository", "reference", "job-url", "job-status", "job-attempt", "job-head"])("does not exempt %s", async kind => {
    const f = fixture("UNSTABLE");
    if (kind === "required") f.node.isRequired = true;
    if (kind === "external") f.node.checkSuite.app.slug = "external";
    if (kind === "name") f.node.name = "Other advisory";
    if (kind === "url") f.node.detailsUrl += "?forged=true";
    if (kind === "suite") f.node.checkSuite.databaseId++;
    if (kind === "run-head") f.run.head_sha = "b".repeat(40);
    if (kind === "run-attempt") f.run.run_attempt++;
    if (kind === "run-repository") f.run.repository.full_name = "other/repo";
    if (kind === "reference") f.run.referenced_workflows = [];
    if (kind === "job-url") f.job.check_run_url += "0";
    if (kind === "job-status") f.job.status = "in_progress";
    if (kind === "job-attempt") f.job.run_attempt++;
    if (kind === "job-head") f.job.head_sha = "b".repeat(40);
    expect(await f.evaluate()).toMatchObject({ green: false });
  });
  it("never exempts a failing legacy status or unknown required flag", async () => {
    const f = fixture("UNSTABLE"); f.contexts.nodes.push({ __typename: "StatusContext", context: "legacy", state: "FAILURE", isRequired: false });
    expect(await f.evaluate()).toMatchObject({ green: false });
    f.contexts.nodes.pop(); delete f.node.isRequired;
    expect(await f.evaluate()).toMatchObject({ green: false });
  });
  it("requires complete paginated same-head evidence and does not overlook a later external failure", async () => {
    const f = fixture("UNSTABLE"); f.contexts.pageInfo = { hasNextPage: true, endCursor: "next" };
    const original = f.readApi.getMockImplementation()!;
    f.readApi.mockImplementation(async (method, path, body) => {
      const response = await original(method, path, body);
      if (body.variables.cursor === "next") response.data.repository.pullRequest.commits.nodes[0].commit.statusCheckRollup.contexts = {
        nodes: [{ __typename: "StatusContext", context: "later failure", state: "FAILURE", isRequired: false }], pageInfo: { hasNextPage: false },
      };
      return response;
    });
    expect(await f.evaluate()).toMatchObject({ green: false });
  });
  it("unknown/incomplete/changing advisory evidence never certifies", async () => {
    const f = fixture("UNSTABLE"); f.contexts.nodes.splice(0);
    expect(await f.evaluate()).toMatchObject({ green: false, retryable: true });
    f.pull.commits.nodes[0].commit.oid = "b".repeat(40);
    expect(await f.evaluate()).toMatchObject({ green: false, retryable: true });
  });
});
