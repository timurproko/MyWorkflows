import { execFileSync } from "node:child_process";
import { buildMatrix, matchesAny, normalizeConfig } from "./ci-plan-core.mjs";
import { retryNeed as need, retrySha as sha, withRetryMerge } from "./ci-retry-merge.mjs";

const gate = "CI required";
const id = (v) => /^[1-9]\d*$/.test(String(v)) && Number.isSafeInteger(Number(v));
const sameRepo = (a, b) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();
const safeFile = (file) => typeof file === "string" && /^[\w][\w./-]*$/.test(file)
  && file.split("/").every((part) => part && part !== "." && part !== "..");

export function retryClient(env, gh = (args, input) => execFileSync("gh", args, {
  encoding: "utf8", maxBuffer: 32 << 20, input, stdio: ["pipe", "pipe", "pipe"],
}), mergeRetry = (target, use) => withRetryMerge(env, target, use)) {
  const repo = env.GITHUB_REPOSITORY;
  const read = (path) => JSON.parse(gh(["api", `repos/${repo}/${path}`]));
  const write = (path, data) => JSON.parse(gh(["api", `repos/${repo}/${path}`, "--method", "POST", "--input", "-"], JSON.stringify(data)));
  return { env, repo, read, write, mergeRetry };
}

function verifyLatestSource(read, run, head) {
  const latest = read(`actions/workflows/${run.workflow_id}/runs?event=pull_request&head_sha=${head}&per_page=1`).workflow_runs?.[0];
  need(id(latest?.id), "GitHub did not identify the latest pull_request run for this workflow and head");
  need(latest.id === run.id, "a newer run replaced the source run");
  need(latest.run_attempt === undefined || latest.run_attempt === run.run_attempt,
    "the latest listed run does not match the source attempt");
  // The list establishes order, but can omit the attempt or lag behind the current run's state.
  const current = read(`actions/runs/${run.id}`);
  need(current.id === run.id && current.workflow_id === run.workflow_id && current.event === "pull_request" && current.head_sha === head
    && current.status === "completed" && current.conclusion === "failure" && current.run_attempt === run.run_attempt,
  "the latest source run no longer confirms a completed, failed first attempt on this head");
}

function snapshot({ env, repo, read }, requestedRun) {
  need(env.GITHUB_EVENT_NAME === "workflow_dispatch" && id(requestedRun) && id(env.GITHUB_RUN_ID), "supply a failed PR run ID in a manual dispatch from the default branch");
  const run = read(`actions/runs/${requestedRun}`);
  const dispatch = read(`actions/runs/${env.GITHUB_RUN_ID}`);
  need(String(run.id) === String(requestedRun) && id(run.workflow_id) && run.workflow_id === dispatch.workflow_id && run.event === "pull_request"
    && run.status === "completed" && run.conclusion === "failure" && run.run_attempt === 1,
  "the source must be a completed, failed first-attempt pull_request run of this workflow");
  need(run.pull_requests?.length === 1 && id(run.pull_requests[0].number), "the source does not identify exactly one pull request");
  const number = run.pull_requests[0].number;
  const pr = read(`pulls/${number}`);
  const branch = pr.base?.repo?.default_branch;
  need(pr.number === number && pr.state === "open" && pr.draft === false && branch && pr.base?.ref === branch
    && sameRepo(pr.base.repo.full_name, repo) && sameRepo(pr.head?.repo?.full_name, repo)
    && env.GITHUB_REF === `refs/heads/${branch}`, "dispatch from the default branch for an open, ready, same-repository PR targeting it");
  const head = pr.head.sha;
  need(sha(head) && head === run.head_sha, "the failed run is not for the current PR head");
  verifyLatestSource(read, run, head);
  const base = read(`branches/${encodeURIComponent(branch)}`).commit?.sha;
  need(sha(base) && base === env.GITHUB_SHA && base === pr.base.sha, "the default branch moved or GitHub has not refreshed the PR; dispatch again");
  need(pr.mergeable === true && sha(pr.merge_commit_sha), "GitHub has not confirmed a clean merge; wait for mergeability or resolve the conflict");
  const merge = pr.merge_commit_sha;
  const commit = read(`commits/${merge}`);
  const mergeBase = commit.parents?.[0]?.sha;
  need(commit.sha === merge && commit.parents?.length === 2 && sha(mergeBase) && commit.parents[1]?.sha === head,
    "the GitHub test merge does not identify a base and the unchanged PR head as its two parents");
  const tree = commit.commit?.tree?.sha;
  need(sha(tree), "GitHub did not identify the test merge tree");
  return { number, runId: run.id, branch, base, head, merge, tree, ...(mergeBase !== base ? { staleBase: mergeBase } : {}) };
}

function resolveMerge(client, target, inventory = false) {
  if (target.staleBase) {
    return client.mergeRetry(target, ({ merge, tree, files }) => ({ target: { ...target, merge, tree }, files: inventory ? files() : [] }));
  }
  if (!inventory) return { target };
  const tree = client.read(`git/trees/${target.tree}?recursive=1`);
  need(tree.truncated === false && Array.isArray(tree.tree), "the merge file inventory is incomplete");
  return { target, files: tree.tree.filter(({ mode }) => mode === "100644" || mode === "100755").map(({ path }) => path) };
}

function sourceJobs(config, original, { total_count, jobs }) {
  need(Array.isArray(jobs) && jobs.length === total_count, "the source job list is incomplete");
  const required = jobs.filter((job) => job.name === gate);
  need(required.length === 1 && required[0].conclusion === "failure" && id(required[0].id), `the source must have one failed ${gate} job`);
  need(original?.version === 1 && ["reached", "full", "fix"].includes(original.mode) && original.jobs
    && Object.keys(original.jobs).length === Object.keys(config.jobs).length, "the source has no compatible completed PR plan");
  const failures = [];
  const assigned = new Set([required[0]]);
  for (const [key, job] of Object.entries(config.jobs)) {
    const prior = original.jobs[key];
    const group = (name) => / (\d+)\/(\d+)$/.exec(name);
    const mine = jobs.filter(({ name }) => name === job.name || (prior?.state === "skip" && name === key)
      || (job.tests && group(name) && name.slice(0, -group(name)[0].length) === job.name));
    need(mine.every((entry) => !assigned.has(entry)), `ambiguous source job name: ${job.name}`);
    mine.forEach((entry) => assigned.add(entry));
    if (prior?.state === "skip") {
      need(mine.length === 1 && mine[0].conclusion === "skipped", `source did not skip ${job.name} as planned`);
      continue;
    }
    need(prior?.state === "run" && mine.length > 0, `source did not run ${job.name} as planned`);
    const groups = mine.map(({ name }) => group(name)?.slice(1).map(Number));
    const count = mine.length;
    need(job.tests
      ? groups.every((g) => g && g[0] >= 1 && g[0] <= count && g[1] === count) && new Set(groups.map((g) => g[0])).size === count
      : count === 1, `source groups for ${job.name} are incomplete`);
    for (const [i, entry] of mine.entries()) {
      if (entry.conclusion === "success") continue;
      const failedSteps = entry.steps?.filter((step) => !["success", "skipped"].includes(step.conclusion));
      need(entry.conclusion === "failure" && job.tests && !job.nightlyOnly && job.retryStep
        && failedSteps?.length === 1 && failedSteps[0].name === job.retryStep && failedSteps[0].conclusion === "failure",
      `${entry.name} did not fail solely in a configured test step`);
      failures.push({ key, job, group: groups[i][0], prior });
    }
  }
  need(jobs.every((job) => assigned.has(job) || ["success", "skipped"].includes(job.conclusion)), "an unrelated source job did not pass");
  need(failures.length > 0, "no eligible failed test groups were found");
  return { failures, gateId: required[0].id };
}

function sourceCheck({ read }, receipt) {
  const check = read(`check-runs/${receipt.gateId}`);
  need(check.head_sha === receipt.head && check.name === gate && check.status === "completed" && check.conclusion === "failure"
    && check.app?.slug === "github-actions" && id(check.app.id), `no failed GitHub Actions ${gate} check exists on this head`);
  return check;
}

export function prepareRetry(client, requestedRun, raw, loadArtifact) {
  const observed = snapshot(client, requestedRun);
  const config = normalizeConfig(raw);
  const original = loadArtifact(observed.runId, "ci-plan", "ci-plan.json");
  const { failures, gateId } = sourceJobs(config, original, client.read(`actions/runs/${observed.runId}/jobs?per_page=100`));
  sourceCheck(client, { ...observed, gateId });
  const { target, files } = resolveMerge(client, observed, true);
  const receipt = { ...target, gateId };
  const tracked = new Set(files);
  const selected = {};
  for (const { key, job, group, prior } of failures) {
    const report = loadArtifact(target.runId, `failed-tests-${key}-${group}`, "failed-tests.json");
    need(report?.version === 1 && report.job === key && String(report.group) === String(group) && Array.isArray(report.files) && report.files.length > 0,
      `missing or invalid report for ${key} group ${group}`);
    for (const file of report.files) {
      need(safeFile(file) && Array.isArray(prior.files) && prior.files.includes(file) && tracked.has(file)
        && matchesAny(file, job.tests) && !matchesAny(file, job.ignore), `a reported file from ${key} group ${group} is not an eligible test in the merge`);
      (selected[key] ??= new Set()).add(file);
    }
  }
  const origin = target.staleBase ? `locally verified merge (GitHub still names base ${target.staleBase})` : "GitHub test merge";
  const reason = `failed files from run ${target.runId}; PR #${target.number} head ${target.head}, base ${target.base}, ${origin} ${target.merge}`;
  const lists = Object.fromEntries(Object.entries(selected).map(([key, files]) => [key, [...files].sort()]));
  const jobs = Object.fromEntries(Object.keys(config.jobs).map((key) => [key, lists[key]
    ? { state: "run", reason: "reported failed files only", full: false, files: lists[key] }
    : { state: "skip", reason: "no reported failures", full: false, files: [] }]));
  const matrix = buildMatrix(config, jobs, lists, config.maxTestJobs.pull_request);
  return { plan: { mode: "retry", reason, jobs, matrix }, receipt };
}

export function publishRetry(client, receipt) {
  const observed = snapshot(client, receipt?.runId);
  const identity = ["number", "runId", "branch", "base", "head"];
  const sameInputs = (target) => identity.every((key) => target[key] === receipt[key]);
  need(sameInputs(observed) && id(receipt.gateId) && sha(receipt.merge) && sha(receipt.tree), "the tested PR snapshot is no longer current");
  const { target: current } = resolveMerge(client, observed);
  const sameTest = (target) => target.tree === receipt.tree && (target.merge === receipt.merge
    || (sha(receipt.staleBase) && !target.staleBase));
  need(sameTest(current), "the tested PR snapshot is no longer current");
  const check = sourceCheck(client, receipt);
  if (observed.staleBase) {
    // The local fetch and merge may take time. If GitHub refreshed meanwhile, accept only the same tree.
    const latest = snapshot(client, receipt.runId);
    need(sameInputs(latest) && (latest.staleBase ? latest.merge === observed.merge && latest.staleBase === observed.staleBase : sameTest(latest)),
      "the tested PR snapshot is no longer current");
  }
  const published = client.write("check-runs", {
    name: gate,
    head_sha: current.head,
    status: "completed",
    conclusion: "success",
    details_url: `${client.env.GITHUB_SERVER_URL}/${client.repo}/actions/runs/${client.env.GITHUB_RUN_ID}`,
    output: {
      title: "Failed-test retry passed",
      summary: `PR #${current.number}: failed files from run ${current.runId} passed on ${receipt.staleBase ? "locally verified" : "test"} merge ${receipt.merge} (base ${current.base}, unchanged head ${current.head}).`,
    },
  });
  need(published.head_sha === current.head && published.name === gate && published.app?.id === check.app.id && published.conclusion === "success",
    "GitHub did not return a successful check on the tested head from the original check app");
  return published;
}
