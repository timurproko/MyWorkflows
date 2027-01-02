#!/usr/bin/env node
// Gathers the facts a CI plan needs from the checkout and GitHub, runs the planner and writes the step outputs.
//   node ci-plan.mjs [--config .delivery/ci.json] [--durations <json of test file to seconds>]
// Environment: GH_TOKEN, GITHUB_EVENT_NAME, GITHUB_EVENT_PATH, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_WORKFLOW_REF,
// GITHUB_OUTPUT, GITHUB_STEP_SUMMARY. The checkout must have full history.
//
// Ordinary plans broaden coverage when a GitHub read fails and log the reason. An explicit failed-file retry must
// instead refuse incomplete or conflicting evidence: broadening a retry would run files that did not fail. A first
// attempt that kept no evidence at all gets the ordinary plan again.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { artifactDocuments, readError as reason } from "./ci-artifacts.mjs";
import { importTargets, matchesAny, normalizeConfig, planCi, planSummary, retryJobs as retryable, unarchivedChanges } from "./ci-plan-core.mjs";
import { prepareRetry, retryClient } from "./ci-retry.mjs";
import { retryNeed } from "./ci-retry-merge.mjs";

const sh = (cmd, args, options = {}) => execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 256 << 20, stdio: ["ignore", "pipe", "pipe"], ...options });
const lines = (text) => text.split(/\r?\n/).filter(Boolean);
const realGh = (args) => sh("gh", args);
const api = (gh, path) => JSON.parse(gh(["api", path]));

function attempt(what, fallback, fn) {
  try { return fn(); } catch (error) {
    console.log(`::warning title=CI plan::${what} failed (${reason(error)}); planning without it`);
    return fallback;
  }
}

// The events the planner always plans as `full`, so a map either uploaded covers every test.
const FULL_RUN_EVENTS = ["schedule", "workflow_dispatch"];

// The footprints job uploads the merged map as its last step. Other jobs can still be running, so the artifact,
// not the run's completion, determines when the map is ready. Merge the separate event listings by age. A repository
// with the nightly gate has about nine scheduled tries a night and only the one that ran the night's work has a map,
// so the listing reaches back about three nights.
const FULL_RUNS_READ = 30;
function fullRunFootprints(gh, repo, workflow, branch) {
  const runs = attempt("listing the scheduled and dispatched runs", [], () => FULL_RUN_EVENTS
    .flatMap((event) => api(gh, `repos/${repo}/actions/workflows/${workflow}/runs?event=${event}&branch=${branch}&per_page=${FULL_RUNS_READ}`).workflow_runs)
    .filter((r) => r.conclusion !== "cancelled")
    .sort((a, b) => b.created_at.localeCompare(a.created_at)));
  for (const run of runs) {
    const map = attempt(`reading the footprint map of run ${run.id}`, null, () => artifactDocuments(gh, repo, run.id, "ci-footprints", "ci-footprints.json")?.[0]);
    if (map?.tests) return { map, runId: run.id };
  }
  return { map: null, runId: null };
}

// Hold and light runs test only part of a pull request, so they are passed over like a cancelled run. A finalization
// push may cancel its hold run or find it already finished; passing over both gives the finalized head the same plan
// whatever the timing, and its green reached or full run then lets the merge's push skip its tree.
const PASSED_OVER_MODES = ["hold", "light"];
const artifactSuffix = (run) => run.run_attempt > 1 ? `-attempt-${run.run_attempt}` : "";
const planDocument = (gh, repo, run) => artifactDocuments(gh, repo, run.id, `ci-plan${artifactSuffix(run)}`, "ci-plan.json")?.[0] ?? null;

// The pull request's latest completed run that tested it, passing over cancelled, hold and light runs, with its plan.
function previousRun({ gh, repo, workflow, number, currentRunId }) {
  const runs = api(gh, `repos/${repo}/actions/workflows/${workflow}/runs?event=pull_request&status=completed&per_page=50`).workflow_runs
    .filter((r) => r.id !== currentRunId && r.conclusion !== "cancelled" && r.pull_requests?.some((p) => p.number === number))
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  // The run's own plan names its mode and tells a job it deliberately skipped from one that never ran. A run whose plan
  // cannot be read is not passed over: without its mode it may have been a real run.
  for (const run of runs) {
    const plan = attempt(`reading the plan of run ${run.id}`, null, () => planDocument(gh, repo, run));
    if (!PASSED_OVER_MODES.includes(plan?.mode)) return { run, plan };
  }
  return null;
}

function previousFailedRun({ gh, repo }, found) {
  if (!found || found.run.conclusion !== "failure") return null;
  const { run: previous, plan } = found;
  const jobs = api(gh, `repos/${repo}/actions/runs/${previous.id}/jobs?filter=latest&per_page=100`).jobs;
  // Each group's report names its job and group; a failed group that wrote none stays visible to the planner.
  const reports = attempt(`reading the failed-tests reports of run ${previous.id}`, [], () => artifactDocuments(gh, repo, previous.id,
    `failed-tests*${artifactSuffix(previous)}`, "failed-tests.json") ?? []);
  return {
    failed: true,
    runId: previous.id,
    headSha: previous.head_sha,
    jobs: jobs.map((j) => ({ name: j.name, conclusion: j.conclusion })),
    reports: reports.map((d) => ({ job: d.job, group: d.group, files: d.files ?? [] })),
    plan: plan && { mode: plan.mode, jobs: plan.jobs },
  };
}

// The pull request merged as the pushed commit and the plan modes of its green runs on its head. `testedMode` counts
// only when the head has the pushed commit's tree: "full" when any green run was full, else "reached". `greenMode` is
// any green run that tested the change (a first run, fix round, conflict merge's full run or retry), whatever the tree.
function mergedPullRequest({ gh, repo, workflow, sha }) {
  const pr = api(gh, `repos/${repo}/commits/${sha}/pulls`).find((p) => p.merge_commit_sha === sha && p.merged_at);
  if (!pr) return null;
  const runs = api(gh, `repos/${repo}/actions/workflows/${workflow}/runs?event=pull_request&head_sha=${pr.head.sha}&status=success&per_page=10`).workflow_runs;
  const modes = runs.map((r) => attempt(`reading the plan of run ${r.id}`, null, () => {
    const versioned = Number.isSafeInteger(r.run_attempt) ? r : api(gh, `repos/${repo}/actions/runs/${r.id}`);
    if (versioned.id !== r.id || versioned.run_attempt < 1 || !Number.isSafeInteger(versioned.run_attempt)
      || versioned.status !== "completed" || versioned.conclusion !== "success" || versioned.head_sha !== pr.head.sha) return null;
    return planDocument(gh, repo, versioned)?.mode;
  }));
  const greenMode = ["full", "reached", "fix", "retry"].find((m) => modes.includes(m)) ?? null;
  if (!greenMode) return null;
  const tree = (commit) => api(gh, `repos/${repo}/commits/${commit}`).commit.tree.sha;
  const sameTree = tree(pr.head.sha) === tree(sha);
  const testedMode = sameTree ? (modes.includes("full") ? "full" : modes.includes("reached") ? "reached" : null) : null;
  return { pr: pr.number, testedMode, greenMode };
}

// The first commit, among the pull request's commits since `since` (or all of them), that merged the default branch
// and had a conflict to resolve. Git replays each such merge; a clean replay was only an update and returns nothing.
export function conflictMergeCommit(git, { base, head, since }) {
  const merges = git("rev-list", "--merges", "--parents", "--reverse", `${since ?? base}..${head}`);
  for (const line of merges) {
    const [sha, first, ...others] = line.split(" ");
    for (const parent of others) {
      if (!git.ok("merge-base", "--is-ancestor", parent, base)) continue;
      // merge-tree exits 1 when the merge has conflicts and 0 when it is clean; anything else is an error to report.
      const status = git.status("merge-tree", "--write-tree", first, parent);
      if (status === 1) return sha;
      if (status !== 0) throw new Error(`git merge-tree exited ${status} replaying ${sha}`);
    }
  }
  return null;
}

// The repository files each test file a pull request can run imports, read from the checkout: the files of its test jobs
// and the files its whole jobs name in `covers`.
function testImports(config, repoFiles, cwd) {
  const tracked = new Set(repoFiles);
  const globs = Object.values(config.jobs).filter((j) => !j.nightlyOnly && (j.tests || j.covers)).map((j) => ({ tests: j.tests ?? j.covers, ignore: j.ignore }));
  const imports = {};
  for (const file of repoFiles) {
    if (!globs.some((j) => matchesAny(file, j.tests) && !matchesAny(file, j.ignore))) continue;
    let text;
    try { text = readFileSync(join(cwd, file), "utf8"); } catch { continue; }
    imports[file] = importTargets(file, text, (p) => tracked.has(p));
  }
  return imports;
}

export function validateReads(config, repoFiles, cwd) {
  if (config.reads === null) return;
  const jobs = Object.values(config.jobs).filter((j) => j.tests || j.covers);
  const missing = [];
  for (const file of repoFiles) {
    const test = /(?:^|[/.])(?:test|spec)\.[cm]?[jt]sx?$/.test(file) || jobs.some((j) => matchesAny(file, j.tests ?? j.covers) && !matchesAny(file, j.ignore));
    if (!test || config.reads.some((entry) => matchesAny(file, [entry.tests]))) continue;
    const text = readFileSync(join(cwd, file), "utf8");
    const code = text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g, " ");
    if (/\b(?:readdir|opendir|glob)(?:Sync)?\s*\(/.test(code)) missing.push(file);
  }
  if (missing.length) throw new Error(`reads has no entry for test files that list folders: ${missing.join(", ")}`);
}

export function gather({ env, config, cwd, gh = realGh }) {
  const repo = env.GITHUB_REPOSITORY;
  const eventName = env.GITHUB_EVENT_NAME;
  const event = env.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")) : {};
  const workflow = basename((env.GITHUB_WORKFLOW_REF ?? "").split("@")[0]);
  const repoFiles = lines(sh("git", ["ls-files"], { cwd }));
  validateReads(config, repoFiles, cwd);
  const git = (...args) => lines(sh("git", args, { cwd }));
  git.status = (...args) => {
    try { sh("git", args, { cwd }); return 0; } catch (error) { if (Number.isInteger(error.status)) return error.status; throw error; }
  };
  git.ok = (...args) => git.status(...args) === 0;
  const branch = event.repository?.default_branch ?? "main";
  const reads = { previousRun: null, footprintRun: null, testedPullRequest: null };
  const ctx = { eventName, repoFiles, changed: null, footprints: null, imports: null, previous: null, draft: false, openspecUnarchived: false, conflictMerge: null, push: null, reads };

  if (eventName === "pull_request") {
    const pr = event.pull_request;
    ctx.draft = pr.draft === true;
    ctx.changed = git("diff", "--name-only", "--no-renames", `${pr.base.sha}...${pr.head.sha}`);
    // Only this pull request's own change holds it: a stray unarchived change on the default branch must not.
    ctx.openspecUnarchived = unarchivedChanges(ctx.changed, config.openspecDir, (p) => existsSync(join(cwd, p))).length > 0;
    if (!ctx.draft && !ctx.openspecUnarchived) {
      const found = attempt("reading the previous run", null, () => previousRun({ gh, repo, workflow, number: pr.number, currentRunId: Number(env.GITHUB_RUN_ID) }));
      // A conflict resolution runs everything once: only merges since the last completed run count, unless a force push
      // left that run's head outside the branch.
      const lastHead = found?.run.head_sha;
      const since = lastHead && git.ok("merge-base", "--is-ancestor", lastHead, pr.head.sha) ? lastHead : null;
      ctx.conflictMerge = attempt("looking for a conflict merge of the default branch", null, () => conflictMergeCommit(git, { base: pr.base.sha, head: pr.head.sha, since }));
      ctx.previous = attempt("reading the previous failed run", null, () => previousFailedRun({ gh, repo }, found));
      if (ctx.previous) {
        reads.previousRun = ctx.previous.runId;
        // An unreachable previous head (force push) leaves the fix diff unknown, so the pull request's own diff stands in.
        ctx.previous.changedSince = attempt("diffing since the previous head", null, () => git("diff", "--name-only", "--no-renames", `${ctx.previous.headSha}..${pr.head.sha}`));
      }
    }
  } else if (eventName === "push") {
    const { before, after } = event;
    ctx.changed = /^0+$/.test(before ?? "0") ? null : attempt("diffing the merge", null, () => git("diff", "--name-only", "--no-renames", `${before}..${after}`));
    const merged = attempt("looking up the merged pull request's run", null, () => mergedPullRequest({ gh, repo, workflow, sha: after }));
    ctx.push = { testedMode: merged?.testedMode ?? null, greenMode: merged?.greenMode ?? null };
    reads.testedPullRequest = merged?.pr ?? null;
  }
  if (eventName === "pull_request" || eventName === "push") {
    const { map, runId } = fullRunFootprints(gh, repo, workflow, branch);
    ctx.footprints = map;
    reads.footprintRun = runId;
    ctx.imports = attempt("reading the test files' imports", null, () => testImports(config, repoFiles, cwd));
  }
  return ctx;
}

export function readsSummary(reads) {
  const show = (v) => (v === null ? "none" : v);
  return `GitHub reads: previous failed run ${show(reads.previousRun)}, footprint map from run ${show(reads.footprintRun)}, merged pull request ${show(reads.testedPullRequest)}.`;
}

/** A duration map file replaces the config's inline `durations`; it must map test files to seconds. */
export function readDurations(path) {
  const map = JSON.parse(readFileSync(path, "utf8"));
  if (!map || typeof map !== "object" || Array.isArray(map) || Object.values(map).some((v) => typeof v !== "number")) {
    throw new Error(`${path} must be an object mapping a test file to seconds`);
  }
  return map;
}

function retryConfig(client, configPath, base) {
  const parts = configPath.replace(/^\.\//, "").split("/");
  retryNeed(parts.every((part) => /^[\w.-]+$/.test(part) && part !== "." && part !== ".."), "retry CI config must be a repository-relative path");
  const file = client.read(`contents/${parts.map(encodeURIComponent).join("/")}?ref=${base}`);
  retryNeed(file.type === "file" && file.encoding === "base64" && typeof file.content === "string", "GitHub did not return the live default branch's retry config");
  return JSON.parse(Buffer.from(file.content, "base64").toString("utf8"));
}

async function main() {
  retryNeed(!process.env.CI_RETRY_RUN, "the default-branch dispatch cannot replace a native check; re-run all jobs of the failed pull_request workflow instead");
  const argv = process.argv.slice(2);
  const configPath = argv[argv.indexOf("--config") + 1] || ".delivery/ci.json";
  const raw = JSON.parse(readFileSync(configPath, "utf8"));
  const durationsAt = argv.indexOf("--durations") >= 0 ? argv[argv.indexOf("--durations") + 1] : "";
  if (durationsAt) raw.durations = readDurations(durationsAt);
  const config = normalizeConfig(raw);
  let plan, receipt, reads;
  const retryJobs = retryable(config);
  if (process.env.GITHUB_EVENT_NAME === "pull_request" && Number(process.env.GITHUB_RUN_ATTEMPT) > 1 && retryJobs.length) {
    const client = retryClient(process.env);
    ({ plan, receipt } = await prepareRetry(client, (base) => retryConfig(client, configPath, base)) ?? {});
  }
  if (!plan) {
    const ctx = gather({ env: process.env, config, cwd: process.cwd() });
    plan = planCi(raw, ctx);
    reads = ctx.reads;
  }
  const summary = reads ? `${planSummary(plan)}\n\n${readsSummary(reads)}` : planSummary(plan);
  console.log(summary);
  const document = { version: 1, mode: plan.mode, reason: plan.reason, jobs: plan.jobs };
  writeFileSync("ci-plan.json", `${JSON.stringify(document, null, 2)}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  if (process.env.GITHUB_OUTPUT) {
    const states = Object.fromEntries(Object.entries(plan.jobs).map(([id, j]) => [id, j.state]));
    appendFileSync(process.env.GITHUB_OUTPUT, [
      `mode=${plan.mode}`,
      `plan=${JSON.stringify({ mode: plan.mode, jobs: Object.fromEntries(Object.entries(states).map(([id, state]) => [id, { state }])),
        ...(retryJobs.length ? { retryJobs } : {}), ...(plan.flaked ? { flaked: plan.flaked } : {}),
        ...(plan.wholeJobs ? { wholeJobs: plan.wholeJobs } : {}) })}`,
      `jobs=${JSON.stringify(states)}`,
      `matrix=${JSON.stringify(plan.matrix)}`,
      `checkout=${receipt?.merge ?? ""}`,
      `retry=${receipt ? JSON.stringify(receipt) : ""}`,
      "",
    ].join("\n"));
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try { await main(); } catch (error) { console.error(String(error.stderr || error.message || error)); process.exit(1); }
}
