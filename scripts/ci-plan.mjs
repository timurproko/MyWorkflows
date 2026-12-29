#!/usr/bin/env node
// Gathers the facts a CI plan needs from the checkout and GitHub, runs the planner and writes the step outputs.
//   node ci-plan.mjs [--config .delivery/ci.json] [--durations <json of test file to seconds>]
// Environment: GH_TOKEN, GITHUB_EVENT_NAME, GITHUB_EVENT_PATH, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_WORKFLOW_REF,
// GITHUB_OUTPUT, GITHUB_STEP_SUMMARY. The checkout must have full history.
//
// Ordinary plans broaden coverage when a GitHub read fails and log the reason. An explicit failed-file retry must
// instead refuse missing evidence: broadening a retry would run files that did not fail.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeConfig, planCi, planSummary, unarchivedChanges } from "./ci-plan-core.mjs";
import { prepareRetry, retryClient } from "./ci-retry.mjs";
import { retryNeed } from "./ci-retry-merge.mjs";

const sh = (cmd, args, options = {}) => execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 256 << 20, stdio: ["ignore", "pipe", "pipe"], ...options });
const lines = (text) => text.split(/\r?\n/).filter(Boolean);
const realGh = (args) => sh("gh", args);
const api = (gh, path) => JSON.parse(gh(["api", path]));
const reason = (error) => String(error.stderr || error.message || error).trim().split(/\r?\n/)[0];

function attempt(what, fallback, fn) {
  try { return fn(); } catch (error) {
    console.log(`::warning title=CI plan::${what} failed (${reason(error)}); planning without it`);
    return fallback;
  }
}

function readJsonFiles(dir, name) {
  const found = [];
  const walk = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.name === name) found.push(JSON.parse(readFileSync(p, "utf8")));
    }
  };
  walk(dir);
  return found;
}

// The documents named `name` in a run's artifacts matching `pattern`. A run that simply has no such artifact is normal
// (null, quietly); any other failure, such as a token without `actions: read`, is reported by the caller's attempt.
function artifactDocuments(gh, repo, runId, pattern, name) {
  const dir = mkdtempSync(join(tmpdir(), "ci-plan-"));
  try {
    gh(["run", "download", String(runId), "-R", repo, "-p", pattern, "-D", dir]);
    return readJsonFiles(dir, name);
  } catch (error) {
    if (/^(no valid artifacts found to download|no artifact matches any of the names or patterns provided)$/i.test(reason(error))) return null;
    throw error;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The events the planner always plans as `full`, so a map either uploaded covers every test.
const FULL_RUN_EVENTS = ["schedule", "workflow_dispatch"];

// The footprints job uploads the merged map as its last step. Other jobs can still be running, so the artifact,
// not the run's completion, determines when the map is ready. Merge the separate event listings by age.
function fullRunFootprints(gh, repo, workflow, branch) {
  const runs = attempt("listing the scheduled and dispatched runs", [], () => FULL_RUN_EVENTS
    .flatMap((event) => api(gh, `repos/${repo}/actions/workflows/${workflow}/runs?event=${event}&branch=${branch}&per_page=10`).workflow_runs)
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

function previousFailedRun({ gh, repo, workflow, number, currentRunId }) {
  const runs = api(gh, `repos/${repo}/actions/workflows/${workflow}/runs?event=pull_request&status=completed&per_page=50`).workflow_runs
    .filter((r) => r.id !== currentRunId && r.conclusion !== "cancelled" && r.pull_requests?.some((p) => p.number === number))
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  // The run's own plan names its mode and tells a job it deliberately skipped from one that never ran. A run whose plan
  // cannot be read is not passed over: without its mode it may have been a real run.
  let previous = null;
  let plan = null;
  for (const run of runs) {
    plan = attempt(`reading the plan of run ${run.id}`, null, () => planDocument(gh, repo, run));
    if (!PASSED_OVER_MODES.includes(plan?.mode)) { previous = run; break; }
  }
  if (!previous || previous.conclusion !== "failure") return null;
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

// The merged pull request whose head has the same tree as the pushed commit, and the plan mode of its green run:
// "full" when any green run was full, else "reached"; null when there is none.
function testedTree({ gh, repo, workflow, sha }) {
  const pr = api(gh, `repos/${repo}/commits/${sha}/pulls`).find((p) => p.merge_commit_sha === sha && p.merged_at);
  if (!pr) return null;
  const tree = (commit) => api(gh, `repos/${repo}/commits/${commit}`).commit.tree.sha;
  if (tree(pr.head.sha) !== tree(sha)) return null;
  const runs = api(gh, `repos/${repo}/actions/workflows/${workflow}/runs?event=pull_request&head_sha=${pr.head.sha}&status=success&per_page=10`).workflow_runs;
  const modes = runs.map((r) => attempt(`reading the plan of run ${r.id}`, null, () => {
    const versioned = Number.isSafeInteger(r.run_attempt) ? r : api(gh, `repos/${repo}/actions/runs/${r.id}`);
    if (versioned.id !== r.id || versioned.run_attempt < 1 || !Number.isSafeInteger(versioned.run_attempt)
      || versioned.status !== "completed" || versioned.conclusion !== "success" || versioned.head_sha !== pr.head.sha) return null;
    return planDocument(gh, repo, versioned)?.mode;
  }));
  const mode = modes.includes("full") ? "full" : modes.includes("reached") ? "reached" : null;
  return mode && { pr: pr.number, mode };
}

export function gather({ env, config, cwd, gh = realGh }) {
  const repo = env.GITHUB_REPOSITORY;
  const eventName = env.GITHUB_EVENT_NAME;
  const event = env.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")) : {};
  const workflow = basename((env.GITHUB_WORKFLOW_REF ?? "").split("@")[0]);
  const repoFiles = lines(sh("git", ["ls-files"], { cwd }));
  const git = (...args) => lines(sh("git", args, { cwd }));
  const branch = event.repository?.default_branch ?? "main";
  const reads = { previousRun: null, footprintRun: null, testedPullRequest: null };
  const ctx = { eventName, repoFiles, changed: null, footprints: null, previous: null, draft: false, openspecUnarchived: false, push: null, reads };

  if (eventName === "pull_request") {
    const pr = event.pull_request;
    ctx.draft = pr.draft === true;
    ctx.changed = git("diff", "--name-only", "--no-renames", `${pr.base.sha}...${pr.head.sha}`);
    // Only this pull request's own change holds it: a stray unarchived change on the default branch must not.
    ctx.openspecUnarchived = unarchivedChanges(ctx.changed, config.openspecDir, (p) => existsSync(join(cwd, p))).length > 0;
    if (!ctx.draft && !ctx.openspecUnarchived) {
      ctx.previous = attempt("reading the previous run", null, () => previousFailedRun({ gh, repo, workflow, number: pr.number, currentRunId: Number(env.GITHUB_RUN_ID) }));
      if (ctx.previous) {
        reads.previousRun = ctx.previous.runId;
        // An unreachable previous head (force push) leaves the fix diff unknown, so the pull request's own diff stands in.
        ctx.previous.changedSince = attempt("diffing since the previous head", null, () => git("diff", "--name-only", "--no-renames", `${ctx.previous.headSha}..${pr.head.sha}`));
      }
    }
  } else if (eventName === "push") {
    const { before, after } = event;
    ctx.changed = /^0+$/.test(before ?? "0") ? null : attempt("diffing the merge", null, () => git("diff", "--name-only", "--no-renames", `${before}..${after}`));
    const tested = attempt("looking up the merged pull request's run", null, () => testedTree({ gh, repo, workflow, sha: after }));
    ctx.push = { testedMode: tested?.mode ?? null };
    reads.testedPullRequest = tested?.pr ?? null;
  }
  if (eventName === "pull_request" || eventName === "push") {
    const { map, runId } = fullRunFootprints(gh, repo, workflow, branch);
    ctx.footprints = map;
    reads.footprintRun = runId;
  }
  return ctx;
}

export function readsSummary(reads) {
  const show = (v) => (v === null ? "none" : v);
  return `GitHub reads: previous failed run ${show(reads.previousRun)}, footprint map from run ${show(reads.footprintRun)}, tested-tree pull request ${show(reads.testedPullRequest)}.`;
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

function main() {
  retryNeed(!process.env.CI_RETRY_RUN, "the default-branch dispatch cannot replace a native check; re-run all jobs of the failed pull_request workflow instead");
  const argv = process.argv.slice(2);
  const configPath = argv[argv.indexOf("--config") + 1] || ".delivery/ci.json";
  const raw = JSON.parse(readFileSync(configPath, "utf8"));
  const durationsAt = argv.indexOf("--durations") >= 0 ? argv[argv.indexOf("--durations") + 1] : "";
  if (durationsAt) raw.durations = readDurations(durationsAt);
  const config = normalizeConfig(raw);
  let plan, receipt, reads;
  if (process.env.GITHUB_EVENT_NAME === "pull_request" && Number(process.env.GITHUB_RUN_ATTEMPT) > 1
    && Object.values(config.jobs).some((job) => job.retryStep)) {
    const client = retryClient(process.env);
    ({ plan, receipt } = prepareRetry(client, (base) => retryConfig(client, configPath, base), (run, artifact, file) => {
      const docs = artifactDocuments(realGh, client.repo, run, artifact, file);
      return docs?.length === 1 ? docs[0] : null;
    }));
  } else {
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
      `plan=${JSON.stringify({ mode: plan.mode, jobs: Object.fromEntries(Object.entries(states).map(([id, state]) => [id, { state }])) })}`,
      `jobs=${JSON.stringify(states)}`,
      `matrix=${JSON.stringify(plan.matrix)}`,
      `checkout=${receipt?.merge ?? ""}`,
      `retry=${receipt ? JSON.stringify(receipt) : ""}`,
      "",
    ].join("\n"));
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try { main(); } catch (error) { console.error(String(error.stderr || error.message || error)); process.exit(1); }
}
