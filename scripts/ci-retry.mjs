import { execFileSync } from "node:child_process";
import { retryArtifactDocument } from "./ci-artifacts.mjs";
import { notRunFiles } from "./ci-failed-reporter.mjs";
import { namedTests, readRetryArtifact, readRetryEvidence } from "./ci-retry-evidence.mjs";
import { matchesAny, normalizeConfig } from "./ci-plan-core.mjs";
import { retryNeed as need, retryReceiptAttempt, retrySha as sha, withRetryMerge } from "./ci-retry-merge.mjs";
import { assessJobs } from "./runner-recovery.mjs";

const gate = "CI required";
const id = (v) => /^[1-9]\d*$/.test(String(v)) && Number.isSafeInteger(Number(v));
const sameRepo = (a, b) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();
const safeFile = (file) => typeof file === "string" && /^[\w][\w./-]*$/.test(file)
  && file.split("/").every((part) => part && part !== "." && part !== "..");

async function readJobLog(env, jobId, request) {
  const repo = env.GITHUB_REPOSITORY;
  need(/^[\w.-]+\/[\w.-]+$/.test(repo) && id(jobId), "invalid GitHub repository or job ID for the required log");
  need(env.GH_TOKEN, "the required job log needs the workflow's Actions read token");
  const https = (value) => {
    const url = URL.canParse(value) && new URL(value);
    return url && url.protocol === "https:" && !url.username && !url.password ? url : null;
  };
  const api = https(`${(env.GITHUB_API_URL ?? "https://api.github.com").replace(/\/+$/, "")}/`);
  need(api && !api.search && !api.hash, "invalid GitHub API URL for the required log");
  const cannotRead = (reason) => need(false, `cannot read the first-attempt required job log (${reason})`);
  const abort = new AbortController();
  const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(20_000)]);
  const get = async (url, options) => {
    try { return await request(url, { signal, ...options }); }
    catch { cannotRead("request failed"); }
  };
  try {
    // gh api rejects terminal escapes even with piped stdout. Keep the body in memory, never in diagnostics.
    let response = await get(new URL(`repos/${repo}/actions/jobs/${jobId}/logs`, api), {
      redirect: "manual", headers: { authorization: `Bearer ${env.GH_TOKEN}`, accept: "application/vnd.github+json" },
    });
    if (response.status === 302) {
      const download = https(response.headers.get("location"));
      if (!download) cannotRead("invalid HTTPS download URL");
      // GitHub signs the download URL; the workflow token is only for the API request.
      response = await get(download, { redirect: "error" });
    }
    if (response.status !== 200 || !response.body) cannotRead(`HTTP ${response.status}`);
    const chunks = [];
    const maxBytes = 32 << 20;
    let size = 0;
    try {
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > maxBytes) break;
        chunks.push(chunk);
      }
    } catch { cannotRead("incomplete download"); }
    if (size > maxBytes) cannotRead("download exceeds 32 MiB");
    return Buffer.concat(chunks).toString("utf8");
  } finally { abort.abort(); }
}

export function retryClient(env, gh = (args) => execFileSync("gh", args, {
  encoding: "utf8", maxBuffer: 32 << 20, stdio: ["ignore", "pipe", "pipe"],
}), mergeRetry = (target, use) => withRetryMerge(env, target, use), request = fetch) {
  const repo = env.GITHUB_REPOSITORY;
  const read = (path) => JSON.parse(gh(["api", `repos/${repo}/${path}`]));
  const loadArtifact = (runId, name, file) => retryArtifactDocument(gh, repo, runId, name, file);
  const readLog = (jobId) => readJobLog(env, jobId, request);
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  return { env, repo, read, mergeRetry, loadArtifact, readLog, wait };
}

function sameRun(candidate, source) {
  return candidate?.id === source.id && candidate.workflow_id === source.workflow_id && candidate.check_suite_id === source.check_suite_id
    && candidate.event === source.event && candidate.head_sha === source.head_sha;
}

function verifyLatestAttempt(read, run, attempt) {
  const latest = read(`actions/workflows/${run.workflow_id}/runs?event=pull_request&head_sha=${run.head_sha}&per_page=1`).workflow_runs?.[0];
  need(id(latest?.id), "GitHub did not identify the latest pull_request run for this workflow and head");
  need(latest.id === run.id, "a newer run replaced the source run");
  need(latest.run_attempt === undefined || latest.run_attempt === attempt, "the latest listed run does not match the native retry attempt");
  // The list establishes order; the direct record establishes the active attempt.
  const current = read(`actions/runs/${run.id}`);
  need(sameRun(current, run) && current.run_attempt === attempt && current.status === "in_progress",
    "the latest run no longer confirms an active native retry on this head");
  return current;
}

function firstRetryStart(read, source, current) {
  let cutoff = Date.parse(current.run_started_at);
  need(Number.isFinite(cutoff), "GitHub did not identify when the active retry started");
  for (let attempt = current.run_attempt - 1; attempt >= 2; attempt--) {
    const path = `actions/runs/${source.id}/attempts/${attempt}`;
    const prior = read(path);
    const started = Date.parse(prior?.run_started_at);
    const cancelled = prior?.conclusion === "cancelled";
    need(sameRun(prior, source) && prior.run_attempt === attempt && prior.status === "completed" && (prior.conclusion === "failure" || cancelled)
      && started < cutoff, `attempt ${attempt} is not a verified completed failure or cancellation of this pull_request run`);
    const { total_count, jobs } = read(`${path}/jobs?per_page=100`);
    need(Array.isArray(jobs) && jobs.length === total_count && new Set(jobs.map((job) => job.id)).size === jobs.length
      && jobs.every((job) => id(job.id) && job.run_id === source.id && job.run_attempt === attempt
        && job.head_sha === source.head_sha && job.status === "completed"), `attempt ${attempt} has incomplete or inconsistent job evidence`);
    if (cancelled) {
      // A retry cancelled before any job ended failed never finished, so running it again repeats no finished failure.
      need(jobs.every((job) => ["success", "skipped", "cancelled"].includes(job.conclusion)),
        `attempt ${attempt} was cancelled after a job had already failed`);
    } else {
      const planners = jobs.filter((job) => /^plan$/i.test(job.name));
      const gates = jobs.filter((job) => job.name === gate);
      // A job that succeeded before Plan started, such as a nightly gate that Plan waits on, ran no planned test.
      const beforePlan = (job) => job.conclusion === "success" && planners.length === 1
        && Date.parse(job.completed_at) <= Date.parse(planners[0].started_at);
      need(planners.length === 1 && planners[0].conclusion === "failure" && gates.length === 1 && gates[0].conclusion === "failure"
        && jobs.every((job) => job === planners[0] || job === gates[0] || beforePlan(job)
          || (job.conclusion === "skipped" && Array.isArray(job.steps) && job.steps.length === 0)),
      `attempt ${attempt} did not stop in Plan with CI required failed and every other job skipped`);
    }
    // Artifacts from any retry are ineligible, even if they predate this recovery attempt.
    cutoff = started;
  }
  return cutoff;
}

function pullSnapshot({ env, repo, read }, { lazyProof = false } = {}) {
  const attempt = Number(env.GITHUB_RUN_ATTEMPT);
  need(env.GITHUB_EVENT_NAME === "pull_request" && id(env.GITHUB_RUN_ATTEMPT) && attempt >= 2 && id(env.GITHUB_RUN_ID),
    "re-run all jobs of the failed pull_request workflow");
  const run = read(`actions/runs/${env.GITHUB_RUN_ID}/attempts/1`);
  // A cancelled first attempt holds no complete list of failed tests, so every rerun of it plans the first run again.
  const cancelled = run.conclusion === "cancelled";
  need(String(run.id) === env.GITHUB_RUN_ID && id(run.workflow_id) && id(run.check_suite_id) && run.event === "pull_request"
    && run.status === "completed" && (run.conclusion === "failure" || cancelled) && run.run_attempt === 1,
  "the source must be a completed first attempt of this pull_request run that failed or was cancelled");
  need(run.pull_requests?.length === 1 && id(run.pull_requests[0].number), "the source does not identify exactly one pull request");
  const number = run.pull_requests[0].number;
  const pr = read(`pulls/${number}`);
  const branch = pr.base?.repo?.default_branch;
  need(pr.number === number && pr.state === "open" && pr.draft === false && branch && pr.base?.ref === branch
    && sameRepo(pr.base.repo.full_name, repo) && sameRepo(pr.head?.repo?.full_name, repo)
    && env.GITHUB_REF === `refs/pull/${number}/merge`, "rerun an open, ready, same-repository PR targeting its default branch");
  const head = pr.head.sha;
  need(sha(head) && head === run.head_sha, "the failed run is not for the current PR head");
  const current = verifyLatestAttempt(read, run, attempt);
  // Only a failed first attempt's evidence is read, so only its later attempts must prove they ran no tests or never
  // finished. With lazyProof the proof waits until evidence turns up: a rerun without any retries nothing.
  let cutoff;
  const artifactBefore = () => cancelled ? Infinity : (cutoff ??= firstRetryStart(read, run, current));
  if (!lazyProof) artifactBefore();
  // The PR base field and the rerun's event SHA may both predate the live default tip.
  const base = read(`branches/${encodeURIComponent(branch)}`).commit?.sha;
  need(sha(base), "GitHub did not identify the live default-branch tip");
  return { number, runId: run.id, suiteId: run.check_suite_id, attempt, artifactBefore, branch, base, head,
    ...(cancelled ? { cancelled } : {}), github: { mergeable: pr.mergeable, merge: pr.merge_commit_sha } };
}

function githubMerge({ read }, { github, ...observed }) {
  need(github.mergeable !== null, "GitHub has not computed mergeability yet; re-run all jobs again once it has");
  need(github.mergeable === true && sha(github.merge), "GitHub has not confirmed a clean merge; wait for mergeability or resolve the conflict");
  const { merge } = github;
  const commit = read(`commits/${merge}`);
  const mergeBase = commit.parents?.[0]?.sha;
  need(commit.sha === merge && commit.parents?.length === 2 && sha(mergeBase) && commit.parents[1]?.sha === observed.head,
    "the GitHub test merge does not identify a base and the unchanged PR head as its two parents");
  const tree = commit.commit?.tree?.sha;
  need(sha(tree), "GitHub did not identify the test merge tree");
  return { ...observed, merge, tree, ...(mergeBase !== observed.base ? { staleBase: mergeBase } : {}) };
}

// After the default branch moves GitHub answers mergeable: null while a background job recomputes the verdict, and
// documents asking again. A busy default branch is exactly when retries happen, so the plan waits a bounded time.
const mergeabilityWaits = [2_000, 4_000, 8_000, 16_000];

async function snapshot(client) {
  for (const delay of mergeabilityWaits) {
    const observed = pullSnapshot(client, { lazyProof: true });
    if (observed.github.mergeable !== null) return githubMerge(client, observed);
    await client.wait(delay);
  }
  return githubMerge(client, pullSnapshot(client, { lazyProof: true }));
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

function sourceGate({ total_count, jobs }) {
  need(Array.isArray(jobs) && jobs.length === total_count, "the source job list is incomplete");
  const required = jobs.filter((job) => job.name === gate);
  need(required.length === 1 && required[0].conclusion === "failure" && id(required[0].id), `the source must have one failed ${gate} job`);
  return required[0];
}

// Returns the reason the rerun plans the pull request's first run again when no retry can safely rerun what failed: a job
// that never got a hosted runner has no list of files to rerun, or a whole job without `retry_whole` failed.
function sourceJobs(config, original, jobs, required, unallocated, runId) {
  need(original?.version === 1 && ["reached", "full", "fix"].includes(original.mode) && original.jobs
    && Object.keys(original.jobs).length === Object.keys(config.jobs).length, "the source has no compatible completed PR plan");
  const failures = [];
  const assigned = new Set([required]);
  let unsafe = null;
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
      // A whole job names no failed tests, so it reruns whole, however it ended. Only a job whose checkout follows the
      // retry's test merge can: that is what `retry_whole` declares.
      if (!job.tests && job.retryWhole) {
        failures.push({ key, job, whole: true, name: entry.name });
        continue;
      }
      if (unallocated.has(entry)) {
        // It ran nothing, so it is rerun whole. Only a single group's planned files are known: the plan lists a job's
        // files, not how they were split into groups.
        if (job.tests && !job.nightlyOnly && job.retryStep && count === 1 && prior.files?.length) {
          failures.push({ key, job, group: 1, groups: 1, name: entry.name, prior, files: prior.files });
        } else unsafe ??= `a job of run ${runId} never got a hosted runner and its own test files are not known`;
        continue;
      }
      if (!job.tests) {
        unsafe ??= `${entry.name} of run ${runId} failed, and a retry reruns a whole job only with retry_whole`;
        continue;
      }
      const failedSteps = entry.steps?.filter((step) => !["success", "skipped"].includes(step.conclusion));
      need(entry.conclusion === "failure" && !job.nightlyOnly && job.retryStep
        && failedSteps?.length === 1 && failedSteps[0].name === job.retryStep && failedSteps[0].conclusion === "failure",
      `${entry.name} did not fail solely in a configured test step`);
      failures.push({ key, job, group: groups[i][0], groups: count, name: entry.name, prior });
    }
  }
  need(jobs.every((job) => assigned.has(job) || ["success", "skipped"].includes(job.conclusion)), "an unrelated source job did not pass");
  if (unsafe) return unsafe;
  need(failures.length > 0, "no eligible failed test groups were found");
  return failures;
}

function sourceCheck({ read }, receipt) {
  const check = read(`check-runs/${receipt.gateId}`);
  need(check.id === receipt.gateId && check.check_suite?.id === receipt.suiteId && check.head_sha === receipt.head
    && check.name === gate && check.status === "completed" && check.conclusion === "failure" && check.app?.slug === "github-actions"
    && id(check.app.id), `no failed GitHub Actions ${gate} check exists in the source suite on this head`);
  const job = read(`actions/jobs/${receipt.gateId}`);
  need(job.id === check.id && job.run_id === receipt.runId && job.run_attempt === 1 && job.head_sha === receipt.head
    && job.name === gate && job.status === "completed" && job.conclusion === "failure", `the failed ${gate} check is not a native first-attempt job`);
}

// GitHub's reading of a job that never got a hosted runner, as runner recovery reads it: such a job ran nothing.
// An ordinary cancellation among them leaves none recognized, so the source job checks refuse every one.
async function unallocatedJobs(client, runId, jobs) {
  const cancelled = jobs.filter((job) => job.conclusion === "cancelled");
  if (!cancelled.length) return new Set();
  const { unallocated } = await assessJobs({ github: client, run: { id: runId }, jobs: cancelled, ignore: [] });
  return new Set(unallocated);
}

// Returns null when the first attempt was cancelled, kept no plan, or failed in a job no retry can safely rerun (see
// sourceJobs): the caller then plans the pull request's first run again.
export async function prepareRetry(client, loadConfig) {
  const observed = await snapshot(client);
  if (observed.cancelled) {
    console.log(`CI plan: the first attempt of run ${observed.runId} was cancelled, so attempt ${observed.attempt} plans the pull request's first run again`);
    return null;
  }
  const config = normalizeConfig(loadConfig(observed.base));
  const source = client.read(`actions/runs/${observed.runId}/attempts/1/jobs?per_page=100`);
  const required = sourceGate(source);
  const gateId = required.id;
  sourceCheck(client, { ...observed, gateId });
  let log;
  const artifact = async (name, file) => {
    const document = readRetryArtifact(client, observed.runId, name, file, observed.artifactBefore);
    if (document !== null) return document;
    if (log === undefined) {
      // A shard's output is not gate evidence. Read only the GitHub job ID verified above for this run and attempt.
      log = { checkpoint: readRetryEvidence(await client.readLog(gateId), observed.runId) };
      if (log.checkpoint) {
        observed.artifactBefore();
        console.log("CI plan: recovered first-attempt evidence from the native required job log");
      }
    }
    return name === "ci-plan" ? log.checkpoint?.plan : log.checkpoint?.reports?.[name];
  };
  const original = await artifact("ci-plan", "ci-plan.json");
  // GitHub removes the first attempt's artifacts once all its jobs rerun, and CI required copies evidence to its log only
  // when a failed-files job failed. With neither, nothing can be retried: the rerun plans what the first attempt planned.
  if (original === undefined && log?.checkpoint === null) {
    console.log(`CI plan: the first attempt of run ${observed.runId} kept no plan in its artifacts or its ${gate} log, so attempt ${observed.attempt} plans the pull request's first run again`);
    return null;
  }
  const failures = sourceJobs(config, original, source.jobs, required, await unallocatedJobs(client, observed.runId, source.jobs), observed.runId);
  if (typeof failures === "string") {
    console.log(`CI plan: ${failures}, so attempt ${observed.attempt} plans the pull request's first run again`);
    return null;
  }
  const whole = new Set(failures.filter((failure) => failure.whole).map(({ key }) => key));
  need(failures.length - whole.size <= config.maxTestJobs.pull_request, "the original failed groups exceed the current PR retry job budget");
  const { target, files } = resolveMerge(client, observed, true);
  const { artifactBefore, ...tested } = target;
  const receipt = { ...tested, gateId };
  const tracked = new Set(files);
  const selected = {};
  const matrix = {};
  // What the first attempt failed: if the retry passes, these tests passed only on retry.
  const flaked = [];
  const rerun = new Set();
  for (const { key, job, group, groups, name, prior, files: planned } of failures.filter((failure) => !failure.whole)) {
    let listed = planned;
    if (planned) rerun.add(key);
    else {
      const report = await artifact(`failed-tests-${key}-${group}`, "failed-tests.json");
      need(report?.version === 1 && report.job === key && String(report.group) === String(group) && Array.isArray(report.files) && report.files.length > 0,
        `missing or invalid report for ${key} group ${group}`);
      listed = report.files;
      // A group that never got a runner failed no test, so only reported groups can have passed only on retry; nor did a
      // file its group's time budget left unstarted.
      const notRun = notRunFiles(report);
      flaked.push({ job: key, group, files: [...new Set(report.files)].filter((file) => !notRun.has(file)).sort(), tests: namedTests(report) });
    }
    for (const file of listed) {
      need(safeFile(file) && Array.isArray(prior.files) && prior.files.includes(file) && tracked.has(file)
        && matchesAny(file, job.tests) && !matchesAny(file, job.ignore),
      `a ${planned ? "planned" : "reported"} file from ${key} group ${group} is not an eligible test in the merge`);
      (selected[key] ??= new Set()).add(file);
    }
    // The failed shard keeps its native check name, so it can be replaced by the retry attempt.
    (matrix[key] ??= { include: [] }).include.push({ job: key, group, groups, name, files: [...new Set(listed)].sort() });
  }
  const origin = target.staleBase ? `locally verified merge (GitHub still names base ${target.staleBase})` : "GitHub test merge";
  const what = [Object.keys(selected).length && "failed files", whole.size && "failed whole jobs"].filter(Boolean).join(" and ");
  const reason = `${what} from run ${target.runId}; PR #${target.number} head ${target.head}, base ${target.base}, ${origin} ${target.merge}`;
  const lists = Object.fromEntries(Object.entries(selected).map(([key, files]) => [key, [...files].sort()]));
  const jobs = Object.fromEntries(Object.keys(config.jobs).map((key) => [key, lists[key]
    ? { state: "run", reason: rerun.has(key) ? "planned files of a group that never got a hosted runner" : "reported failed files only",
      full: false, files: lists[key] }
    : whole.has(key) ? { state: "run", reason: "a whole job that failed: reruns whole", full: false, files: [] }
      : { state: "skip", reason: "no reported failures", full: false, files: [] }]));
  // CI required names the whole jobs it passes by their native names.
  const wholeJobs = failures.filter((failure) => failure.whole).map(({ key, name }) => ({ job: key, name }));
  return { plan: { mode: "retry", reason, jobs, matrix, flaked, ...(wholeJobs.length ? { wholeJobs } : {}) }, receipt };
}

// Same base: the tested merge must still be the PR's test merge. Returns a newer snapshot if the base moved meanwhile.
function verifySameBase(client, receipt, observed, sameInputs) {
  const sameTest = (target) => target.tree === receipt.tree && (target.merge === receipt.merge
    || (sha(receipt.staleBase) && !target.staleBase));
  const current = githubMerge(client, observed);
  const { target } = resolveMerge(client, current);
  need(sameTest(target), "the tested PR snapshot is no longer current");
  if (!current.staleBase) return null;
  // The local fetch and merge may take time. If GitHub refreshed meanwhile, accept only the same tree.
  const later = pullSnapshot(client);
  need(sameInputs(later), "the tested PR snapshot is no longer current");
  if (later.base !== receipt.base) return later;
  const latest = githubMerge(client, later);
  need(latest.staleBase ? latest.merge === current.merge && latest.staleBase === current.staleBase : sameTest(latest),
    "the tested PR snapshot is no longer current");
  return null;
}

// A pull request may merge without updating to its default branch when they do not conflict. So the tested merge
// stays valid after the branch moves on, while the planned base is in its history and the unchanged head merges
// with its new tip.
function verifyMovedBase(client, receipt, observed) {
  // Just after the branch moves, GitHub may name no verdict or its older merge; a conflict it does name stands.
  need(observed.github.mergeable !== false, "the moved default branch and unchanged PR head conflict");
  const { branch, number, base, head, merge, tree, staleBase } = receipt;
  const planned = "the tested merge is not the planned base and unchanged PR head";
  if (!staleBase) {
    const commit = client.read(`commits/${merge}`);
    need(commit.sha === merge && commit.parents?.length === 2 && commit.parents[0]?.sha === base
      && commit.parents[1]?.sha === head && commit.commit?.tree?.sha === tree, planned);
  }
  return client.mergeRetry({ branch, number, base, head, ...(staleBase ? { staleBase } : {}) }, (local) => {
    if (staleBase) need(local.merge === merge && local.tree === tree, planned);
    need(local.contains(observed.base), "Git did not fetch the default-branch tip GitHub reported");
    need(sha(local.mergeWithTip()), "Git did not identify the moved default branch's merge tree");
    return local.tip;
  });
}

// `rerun` says what the retry ran: failed files of test groups, and the whole jobs (`{ job, name }`) that ran again whole.
export function verifyRetry(client, receipt, { files = true, whole = [] } = {}) {
  const identity = ["number", "runId", "suiteId", "branch", "head"];
  const sameInputs = (target) => target.attempt === retryReceiptAttempt(receipt)
    && identity.every((key) => target[key] === receipt?.[key]);
  const observed = pullSnapshot(client);
  need(sameInputs(observed) && id(receipt.gateId) && [receipt.base, receipt.merge, receipt.tree].every(sha),
    "the tested PR snapshot is no longer current");
  sourceCheck(client, receipt);
  const moved = observed.base === receipt.base ? verifySameBase(client, receipt, observed, sameInputs) : observed;
  const names = whole.map(({ name }) => name);
  const jobs = names.length && `the whole job${names.length > 1 ? "s" : ""} ${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ` : ""}${names.at(-1)}`;
  const what = [files && "failed files", jobs].filter(Boolean).join(" and ");
  const passed = `PR #${receipt.number}: ${what} from the first attempt of run ${receipt.runId} passed on merge ${receipt.merge}`
    + ` (base ${receipt.base}, unchanged head ${receipt.head})`;
  if (!moved) return `${passed}.`;
  const tip = verifyMovedBase(client, receipt, moved);
  return `${passed}; the default branch has since moved to ${tip}, which merges with the unchanged head without conflicts.`;
}
