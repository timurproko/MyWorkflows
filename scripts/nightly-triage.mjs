#!/usr/bin/env node
// Nightly triage: after a scheduled run on the default branch, a failure or a trend finding opens a draft PR
// `fix/nightly-<workflow id>-<date>` (label `nightly-failure`) holding an OpenSpec change scaffold with the summary;
// while that PR is open, later failures, findings and green runs of its workflow become comments on it.
// Never merges, marks ready or arms auto-merge. The summary names failing tests, 40 log lines, the
// merges since the last green night, a bounded git bisect of the failing test files and the trend judge's finding. A
// green try that the nightly gate (nightly-gate.mjs) held back ran none of the night's work and is passed over.
//
//   node nightly-triage.mjs --repo <checkout> --run <run-id> --author "<name> <email>" [--config .delivery/ci.json]
//   (GH_TOKEN as the repo's GitHub App, GH_WORKFLOW_TOKEN with Actions read, Issues write and Pull requests write,
//   GITHUB_REPOSITORY; the label and comments on the draft PR use the workflow token, and its label needs Pull requests
//   write, so a caller of nightly-triage.yml must grant pull-requests: write too. TREND_COMMAND, TREND_ARTIFACTS and
//   TREND_RUNS turn on the trend judge. IGNORE_JOBS, one pattern per line, names the gates left out of the failed jobs;
//   without it every failed job is listed.)
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { notRunFiles } from "./ci-failed-reporter.mjs";
import { claims, heldBack, passedOver } from "./nightly-gate.mjs";
import { isIgnoredJob, jobPatterns } from "./runner-recovery.mjs";

export const NIGHTLY_LABEL = "nightly-failure";
export const TAIL_LINES = 40;
export const MAX_BISECT_FILES = 5;
export const BISECT_BUDGET_MS = 40 * 60 * 1000;
export const TREND_RUNS = 3;
export const TREND_BUDGET_MS = 10 * 60 * 1000;
export const TREND_INDEX = "index.json";
const MAX_FAILURES = 10;
const MAX_MERGES = 30;
// 100 is the most GitHub returns per page; ten pages bound the read of a pull request that stayed open for months.
const MAX_COMMENT_PAGES = 10;

export const TRIAGE_IMPLEMENTATION_ITEMS = Object.freeze([
  "Reproduce the failure from the recorded jobs, steps and logs, and identify the introducing change or environmental cause.",
  "Fix the cause without weakening assertions, budgets, timeouts or coverage.",
]);

/**
 * What to do: 'open' (new draft PR), 'comment-failure', 'comment-green' or 'none'. A trend finding on a green run is
 * handled as a failure. `openPr` is a repair that already records this workflow.
 */
export function planTriage({ conclusion, openPr, finding = false }) {
  if (conclusion !== "success" && conclusion !== "failure") return "none";
  if (conclusion === "success" && !finding) return openPr ? "comment-green" : "none";
  return openPr ? "comment-failure" : "open";
}

// A hidden line in each failure or finding comment names the run's workflow, so a later green run knows whether this
// PR records that workflow's failure. The workflow id stays the same when the workflow is renamed.
export function recordLine(run) {
  return `<!-- nightly-triage: workflow ${run.workflow_id}, run ${run.id} -->`;
}

/** Ids of the workflows whose failure or finding the comments record. */
export function recordedWorkflows(comments) {
  const ids = new Set();
  for (const comment of comments) for (const m of String(comment.body ?? "").matchAll(/<!-- nightly-triage: workflow (\d+),/g)) ids.add(Number(m[1]));
  return ids;
}

const code = (name) => `\`${String(name).replaceAll("`", "'")}\``;

/**
 * The trend folder's runs, newest first: `run` and the `count - 1` newest runs of `earlier` created before it, as
 * { id, number, head_sha, url } from GitHub's workflow run objects.
 */
export function trendRuns({ run, earlier, count }) {
  const before = earlier
    .filter((r) => r.id !== run.id && r.created_at < run.created_at)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, Math.max(count - 1, 0));
  return [run, ...before].map((r) => ({ id: r.id, number: r.run_number, head_sha: r.head_sha, url: r.html_url }));
}

/**
 * Fills `dir` for the trend command: a folder per run named by its id, holding what `download(id, folder)` put there,
 * and `index.json`, `{ version: 1, runs: [{ id, number, head_sha, url, folder }] }` with the runs newest first.
 */
export function gatherTrend({ runs, dir, download }) {
  for (const r of runs) {
    const folder = path.join(dir, String(r.id));
    fs.mkdirSync(folder, { recursive: true });
    download(r.id, folder);
  }
  const index = { version: 1, runs: runs.map((r) => ({ ...r, folder: String(r.id) })) };
  fs.writeFileSync(path.join(dir, TREND_INDEX), `${JSON.stringify(index, null, 2)}\n`);
}

/**
 * Runs the trend command from the repository root with the trend folder's path appended as its last argument, and
 * returns the finding's Markdown or null. Exit 0 is no finding and exit 1 a finding whose text is stdout. Any other
 * end is returned as a finding too: a judge that crashes or hangs every night must not read as a clean trend.
 */
export function judgeTrend({ repo, command, dir, env = cleanEnvironment(), timeoutMs = TREND_BUDGET_MS }) {
  // "$1" is the folder: sh -c sets $0 to the next argument and $1 to the one after it.
  const r = spawnSync("sh", ["-c", `${command} "$1"`, "trend", dir], {
    cwd: repo, env, encoding: "utf8", timeout: timeoutMs, maxBuffer: 16 << 20, stdio: ["ignore", "pipe", "inherit"],
  });
  const out = (r.stdout ?? "").trim();
  if (r.status === 0) return null;
  // Node exits 1 on an uncaught error too, so an empty finding points to the log rather than claiming a regression.
  if (r.status === 1) return out || "The trend command exited with 1 without printing a finding; its error output is in the triage log.";
  const end = r.error?.code === "ETIMEDOUT" ? `was stopped after ${Math.round(timeoutMs / 60000)} minutes`
    : r.status !== null ? `exited with ${r.status}` : r.signal ? `was ended by ${r.signal}` : `did not start: ${r.error?.message}`;
  return [`The trend command gave no verdict: it ${end}.`, ...(out ? ["", "```text", out, "```"] : [])].join("\n");
}

function trendSettings({ command = "", artifacts = "", runs = TREND_RUNS }) {
  if (!command.trim()) return null;
  if (!artifacts.trim()) throw new Error("trend_artifacts is required with trend_command");
  const count = Number(runs);
  if (!Number.isInteger(count) || count < 1) throw new Error(`trend_runs must be a whole number of at least 1, not ${runs}`);
  return { command: command.trim(), artifacts: artifacts.trim(), runs: count };
}

const clean = (log) => log.split(/\r?\n/).map((l) => l.replace(/^﻿?\d{4}-\d{2}-\d{2}T[\d:.]+Z\s?/, "").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ""));

/**
 * The last lines of a job log up to its last error, without timestamps or terminal escapes. Failing-test lines
 * (`✖`, `not ok`) from earlier in the log come first, so a failure that other packages' output scrolled away is named.
 */
export function logTail(log, lines = TAIL_LINES) {
  const all = clean(log);
  let end = all.length;
  for (let i = all.length - 1; i >= 0; i--) if (all[i].includes("##[error]")) { end = i + 1; break; }
  const body = all.slice(0, end).filter((l) => l.trim());
  const tail = body.slice(-lines);
  const failures = [...new Set(body.filter((l) => /✖|\bnot ok\b/.test(l) && !tail.includes(l)))].slice(0, MAX_FAILURES);
  return [...failures, ...(failures.length ? ["..."] : []), ...tail].join("\n");
}

/**
 * Names of the failing tests a log reports, from node:test spec (`✖ name (12ms)`), TAP (`not ok 3 - name`) and Vitest
 * (` FAIL  file > suite > test`) lines.
 */
export function failingTestNames(log) {
  const names = new Set();
  for (const line of clean(log)) {
    const spec = /^\s*✖\s+(.+?)(?:\s+\(\d+(?:\.\d+)?ms\))?\s*$/.exec(line);
    const tap = /^\s*not ok \d+ - (.+?)\s*$/.exec(line);
    // Vitest prints a failed test's FAIL line once for each of its errors; the set keeps one name.
    const vitest = /^\s*FAIL\s+(\S.*?\s>\s.+?)\s*$/.exec(line);
    const name = spec?.[1] ?? tap?.[1] ?? vitest?.[1];
    if (name && !/^failing tests:?$/i.test(name)) names.add(name);
  }
  return [...names];
}

const NOT_STARTED = "No step ran: GitHub cancelled the job before its first step, for example because no hosted runner picked it up.";

/**
 * A job that never started: cancelled with GitHub's explicit empty steps list; an absent steps field says nothing.
 * GitHub keeps no log for such a job and answers a read of it with HTTP 404.
 */
const notStarted = (job) => job.conclusion === "cancelled" && Array.isArray(job.steps) && job.steps.length === 0;

/**
 * The jobs of a run that failed or never started, apart from those `ignoreJobs` names: one pattern per line, read as
 * runner recovery reads its ignore_jobs.
 */
function failedJobs(jobs, ignoreJobs = "") {
  const ignore = jobPatterns(ignoreJobs);
  return jobs.filter((job) => (job.conclusion === "failure" || notStarted(job)) && !isIgnoredJob(job.name, ignore));
}

/**
 * Markdown summary of a failed run, or of a green run with a trend finding: jobs [{ name, started, steps, tail, tests }]
 * (started false for a job that never started), merges [line], bisect [{ file, result }], trend (the finding's Markdown).
 */
export function failureSummary({ workflow = "CI", conclusion = "failure", runUrl, sha, jobs = [], merges = [], bisect = [], lastGreenSha = null, trend = null }) {
  const green = conclusion === "success";
  const commit = sha ? ` at ${sha.slice(0, 7)}` : "";
  const head = green
    ? `Nightly ${code(workflow)} on the default branch passed${commit}, but its trend judge reported a finding: ${runUrl}`
    : `Nightly ${code(workflow)} on the default branch failed${commit}: ${runUrl}`;
  const parts = [head, ""];
  for (const job of jobs) {
    if (job.started === false) {
      parts.push(`### ${job.name}`, "", NOT_STARTED, "");
      continue;
    }
    parts.push(`### ${job.name}`, "", `Failed step${job.steps.length === 1 ? "" : "s"}: ${job.steps.join(", ") || "unknown"}`, "");
    if (job.tests?.length) parts.push("Failing tests:", ...job.tests.slice(0, 20).map((t) => `- ${t}`), "");
    parts.push("```text", job.tail, "```", "");
  }
  if (merges.length) {
    parts.push(`### Merges since the last green night${lastGreenSha ? ` (${lastGreenSha.slice(0, 7)})` : ""}`, "", ...merges.map((m) => `- ${m}`), "");
  } else if (!lastGreenSha && !green) {
    parts.push("### Merges since the last green night", "", sha ? "No earlier green night was found."
      : "The nightly gate's tested commit could not be verified, so no comparison was made.", "");
  }
  if (bisect.length) parts.push("### Bisect", "", ...bisect.map((b) => `- \`${b.file}\`: ${b.result}`), "");
  if (trend) parts.push("### Trend", "", trend, "");
  return parts.join("\n").trimEnd();
}

function jobList(jobs) {
  const names = jobs.map((job) => code(job.name));
  if (!names.length) return "the CI aggregate";
  return `${names.slice(0, 6).join(", ")}${names.length > 6 ? ", ..." : ""}`;
}

/** What went wrong, as a clause: the failed jobs, the trend finding, or both. */
function cause({ conclusion = "failure", jobs, trend }) {
  return [
    ...(conclusion === "success" ? [] : [`${jobList(jobs)} failed`]),
    ...(trend ? ["its trend judge reported a finding"] : []),
  ].join(" and ");
}

/** A failure or finding comment; `record` (recordLine) marks the workflow it records. */
export function failureComment({ summary, repeated = false, finding = false, record = "" }) {
  const intro = repeated
    ? `Nightly triage recorded ${finding ? "a trend finding" : "another failure"} while this repair is open.`
    : `Nightly triage opened this repair from the ${finding ? "trend finding" : "failure evidence"} below.`;
  return [intro, "", summary, ...(record ? ["", record] : [])].join("\n");
}

export function greenComment({ workflow, sha, runUrl }) {
  return `Nightly ${code(workflow)} on the default branch is green again at ${sha.slice(0, 7)}: ${runUrl}`;
}

/** The OpenSpec change scaffold for a fix: { relativePath: text }. Its open tasks keep it from being finalized. */
export function scaffold({ change, date, workflow = "CI", conclusion = "failure", runUrl, sha, jobs, trend = null, summary }) {
  const dir = `openspec/changes/${change}`;
  return {
    [`${dir}/.openspec.yaml`]: `schema: spec-driven\ncreated: ${date}\n# A fix that changes behaviour adds spec deltas and drops this line.\nskip_specs: true\n`,
    [`${dir}/proposal.md`]: [
      "## Why", "",
      `Nightly ${code(workflow)} on the default branch${sha ? ` at \`${sha.slice(0, 7)}\`` : ""} (${runUrl}): ${cause({ conclusion, jobs, trend })}. This change starts from the recorded evidence instead of the failure email.`, "",
      "## What Changes", "", ...TRIAGE_IMPLEMENTATION_ITEMS.map((i) => `- ${i}`), "",
    ].join("\n"),
    [`${dir}/design.md`]: [
      "# Design", "", "## Context", "",
      "Opened by nightly triage from the completed run's latest attempt. The workflow did not edit the default branch.", "",
      "## Decisions", "", "- To be written once the cause is known: what failed, why, and the smallest safe fix.", "",
      "## Evidence", "", summary, "",
    ].join("\n"),
    [`${dir}/tasks.md`]: [
      "# Tasks", "", "## 1. Reproduce", "",
      "- [ ] 1.1 Reproduce the failure from the recorded jobs, steps and logs; verify the exact failing test or command is recorded in `design.md`.",
      "- [ ] 1.2 Identify the introducing change or record that the cause is environmental; verify the conclusion and evidence are recorded in `design.md`.", "",
      "## 2. Fix", "",
      "- [ ] 2.1 Fix the cause without weakening assertions, budgets, timeouts or coverage; verify the focused failing command passes on the fix head.", "",
      "## 3. Prove", "",
      "- [ ] 3.1 Run the affected validation and record the result in `design.md`; verify every failed nightly job is covered or an explicit gap is documented.", "",
    ].join("\n"),
  };
}

export function prBody({ change, date, workflow = "CI", conclusion = "failure", runUrl, sha, jobs, trend = null }) {
  const repaired = [
    ...(conclusion === "success" ? [] : ["its failed jobs pass on the fix head"]),
    ...(trend ? ["its trend judge reports no finding"] : []),
  ].join(" and ");
  return [
    "## Proposal", "",
    `Fix the ${date} nightly failure of ${code(workflow)} on the default branch ${sha ? `at [\`${sha.slice(0, 7)}\`]` : "in this [run]"}(${runUrl}), where ${cause({ conclusion, jobs, trend })}; the detailed evidence is in the triage comment and change design.`, "",
    "## Implementation", "", ...TRIAGE_IMPLEMENTATION_ITEMS.map((item) => `- [ ] ${item}`), "",
    "## Acceptance", "",
    `- The ${date} nightly failure of ${code(workflow)} on the default branch is repaired: ${repaired}, without weakened assertions, budgets, timeouts or coverage.`, "",
    "## Automation", "", "<details>", "<summary>Used by CI to link this PR to its OpenSpec change</summary>", "",
    "```openspec-implementation", JSON.stringify({ version: 3, change }), "```", "", "</details>",
  ].join("\n");
}

function fetchScaffoldBase({ git, gitAuth, base }) {
  gitAuth("fetch", "--quiet", "origin", `refs/heads/${base}`);
  return git("rev-parse", "FETCH_HEAD");
}

/**
 * Commits the change scaffold `files` ({ relativePath: text }) on `branch` and pushes it. The branch starts from the
 * newest `base` on origin, never from the failing commit: GitHub refuses the delivery App's push of a new branch whose
 * workflow files differ from the default branch's, because the App has no `workflows` permission, and the failing
 * commit's differ once the default branch has taken a workflow edit after it. Fetch the base just before the push,
 * because merges can land during the bisect. `start` supplies that fetched commit when naming needed to inspect it.
 * `gitAuth` runs the fetch and push. `replace` pushes over a branch that exists already.
 */
export function pushScaffold({ repo, git, gitAuth = git, base, branch, files, author, message, replace = false, start }) {
  const m = /^(.+?)\s*<([^>]+)>$/.exec(author);
  if (!m) throw new Error('author must be "Name <email>"');
  start ??= fetchScaffoldBase({ git, gitAuth, base });
  // --force: the bisect's setup and test commands can leave files that would otherwise block the switch.
  git("checkout", "--quiet", "--force", "-B", branch, start);
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  }
  git("add", "-A", "--", ...Object.keys(files));
  git("-c", `user.name=${m[1]}`, "-c", `user.email=${m[2]}`, "commit", "--quiet", "--no-verify", "-m", message);
  // A branch that already exists on origin is replaced on purpose; a new one must not exist yet, which the lease checks.
  gitAuth("push", "--quiet", replace ? "--force" : "--force-with-lease", "origin", `HEAD:refs/heads/${branch}`);
}

/** First-parent merge lines in (good, bad], newest first. */
export function mergesBetween({ repo, good, bad, git }) {
  const run = git ?? ((...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim());
  const out = run("log", "--first-parent", `--max-count=${MAX_MERGES}`, "--format=%h %s", `${good}..${bad}`);
  return out ? out.split("\n") : [];
}

// The repository's own code runs in the bisect and the trend judge, so credentials never reach it.
const SECRET_NAME = /TOKEN|SECRET|PASSWORD|PRIVATE_KEY|^GH_|CREDENTIAL/i;
export function cleanEnvironment(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !SECRET_NAME.test(name)));
}

/**
 * git bisect for up to five failing test files, sharing one time budget. `command` holds `{file}`, runs from the repo
 * root and exits non-zero on failure. The command must fail at `bad` and pass at `good` before git bisects, or a flaky
 * or broken command would name an innocent commit. `setup`, when given, runs first at every checkout (also each bisect
 * step), from the repo root with the same environment and time budget; a commit where it fails is skipped by git
 * bisect (exit 125) and ends the file early when it fails at the failing or last green commit. Returns [{ file, result }].
 */
export function bisectFiles({ repo, good, bad, files, command, setup = "", budgetMs = BISECT_BUDGET_MS, now = Date.now, env = cleanEnvironment() }) {
  const deadline = now() + budgetMs;
  const results = [];
  const git = (...a) => spawnSync("git", ["-C", repo, ...a], { encoding: "utf8" });
  const head = git("rev-parse", "--abbrev-ref", "HEAD").stdout.trim();
  const origin = head === "HEAD" ? git("rev-parse", "HEAD").stdout.trim() : head;
  const timedOut = (r) => r.error?.code === "ETIMEDOUT";
  for (const file of files.slice(0, MAX_BISECT_FILES)) {
    const run = command.replaceAll("{file}", JSON.stringify(file));
    const shell = ["sh", "-c", run];
    // 125 tells git bisect to skip a commit that cannot be built; it is never the test's own verdict.
    const stepShell = setup ? ["sh", "-c", `(\n${setup}\n) || exit 125\n${run}`] : shell;
    const at = (sha) => {
      git("checkout", "--quiet", "--detach", sha);
      return spawnSync(stepShell[0], stepShell.slice(1), { cwd: repo, env, encoding: "utf8", timeout: Math.max(deadline - now(), 1) });
    };
    const finish = (result) => results.push({ file, result });
    if (deadline - now() <= 0) { finish("not bisected: the 40 minute budget was used"); continue; }
    const atBad = at(bad);
    if (timedOut(atBad)) { finish("stopped: the 40 minute budget ran out"); continue; }
    if (setup && atBad.status === 125) { finish("not bisected: the setup command failed at the failing commit"); continue; }
    if (atBad.status === 0) { finish("not reproduced at the failing commit (flaky or already fixed)"); continue; }
    const atGood = at(good);
    if (timedOut(atGood)) { finish("stopped: the 40 minute budget ran out"); continue; }
    if (setup && atGood.status === 125) { finish("not bisected: the setup command failed at the last green night"); continue; }
    if (atGood.status !== 0) { finish("fails at the last green night too (the command may not work in this environment)"); continue; }
    git("bisect", "reset");
    git("bisect", "start", bad, good);
    const stepper = spawnSync("git", ["-C", repo, "bisect", "run", ...stepShell], { env, encoding: "utf8", timeout: Math.max(deadline - now(), 1) });
    const found = /([0-9a-f]{40}) is the first '?bad'? commit/.exec(stepper.stdout ?? "");
    if (found) finish(`first bad commit ${git("log", "-1", "--format=%h %s", found[1]).stdout.trim()}`);
    else if (timedOut(stepper)) finish("stopped: the 40 minute budget ran out");
    else finish("no single bad commit found (the failure may be flaky or environmental)");
    git("bisect", "reset");
  }
  git("checkout", "--quiet", origin);
  return results;
}

/** Separate API clients keep Actions reads off the repository App credential. */
export function apiClients({ repositoryToken, workflowToken, execute = execFileSync }) {
  if (!repositoryToken || !workflowToken) throw new Error("GH_TOKEN and GH_WORKFLOW_TOKEN are required");
  const request = (scope, token, p, method = "GET", body) => {
    try {
      return JSON.parse(execute("gh", ["api", "-X", method, p, ...(body ? ["--input", "-"] : [])], {
        encoding: "utf8", input: body && JSON.stringify(body), maxBuffer: 64 << 20,
        stdio: [body ? "pipe" : "ignore", "pipe", "pipe"], env: { ...process.env, GH_TOKEN: token },
      }) || "null");
    } catch (error) {
      throw new Error(`${scope} API ${method} ${p}: ${String(error.stderr || error.message || error).trim()}`);
    }
  };
  return {
    repository: (p, method, body) => request("repository App", repositoryToken, p, method, body),
    workflow: (p, method, body) => request("workflow token", workflowToken, p, method, body),
    actions: (p, method, body) => request("Actions reader", workflowToken, p, method, body),
  };
}

// A job's log, read with fetch: `gh api` refuses to print a response with terminal escape sequences, and CI logs have them.
export async function jobLog(repoName, id, token, request = fetch) {
  const res = await request(`https://api.github.com/repos/${repoName}/actions/jobs/${id}/logs`, {
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" },
  });
  if (!res.ok) throw new Error(`job ${id} log: HTTP ${res.status}`);
  return res.text();
}

function failedTestFiles(repoName, runId, token) {
  const dir = mkdtempSync(path.join(tmpdir(), "triage-"));
  try {
    execFileSync("gh", ["run", "download", String(runId), "-R", repoName, "-p", "failed-tests*", "-D", dir], { stdio: "ignore", env: { ...process.env, GH_TOKEN: token } });
  } catch { return []; }
  const files = new Set();
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name === "failed-tests.json") {
        // A file a group's time budget left unstarted failed nothing, so it is not bisected.
        const report = JSON.parse(readFileSync(p, "utf8"));
        const notRun = notRunFiles(report);
        for (const f of report.files ?? []) if (!notRun.has(f)) files.add(f);
      }
    }
  };
  walk(dir);
  return [...files].sort();
}

/** Downloads a run's artifacts whose names match `pattern` into `folder`, one folder per artifact as gh writes them. */
function downloadArtifacts(repoName, token) {
  return (runId, pattern, folder) => {
    try {
      execFileSync("gh", ["run", "download", String(runId), "-R", repoName, "-p", pattern, "-D", folder], { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, GH_TOKEN: token } });
    } catch (error) {
      // A run with no matching artifact leaves its folder empty, which the trend command reads as no evidence. Any other
      // failed download does the same for that run, so the night's failure is still reported; the log says why.
      const reason = String(error.stderr || error.message || error).trim();
      if (!/no artifact matches|no valid artifacts/i.test(reason)) console.warn(`run ${runId}: artifacts not downloaded: ${reason}`);
    }
  };
}

// A try the nightly gate held back ran none of the night's work, so the trend and the last green night pass over it.
// `runs` are newest first; reads each one's jobs until `count` runs that did work are found.
function workedRuns(actionsApi, repoName, runs, count) {
  const worked = [];
  for (const run of runs) {
    if (worked.length >= count) break;
    if (!heldBack(actionsApi(`repos/${repoName}/actions/runs/${run.id}/jobs?per_page=100`).jobs)) worked.push(run);
  }
  return worked;
}

async function nightlySource(run, jobs, readJobLog, readRun, log) {
  const scheduledHead = run.event === "schedule" ? run.head_sha : null;
  const gate = jobs.find(claims);
  if (!gate) return scheduledHead;
  try {
    // GitHub doesn't expose the gate's tested_sha output on a run. The successful claim logs the exact upstream run.
    for (const line of clean(await readJobLog(gate.id))) {
      const parentId = /^Run (\d+) of [\w.-]+\.ya?ml passed and no run has claimed .+, so this try runs it\.$/u.exec(line)?.[1];
      if (!parentId) continue;
      const parent = readRun(parentId);
      return parent?.id === Number(parentId) && /^[0-9a-f]{40}$/u.test(parent.head_sha) ? parent.head_sha : null;
    }
    return scheduledHead;
  } catch (error) {
    log(`run ${run.id}: could not read the nightly claim: ${error.message}`);
    return null;
  }
}

function issueComments(read, repoName, number) {
  const comments = [];
  for (let page = 1; page <= MAX_COMMENT_PAGES; page++) {
    const batch = read(`repos/${repoName}/issues/${number}/comments?per_page=100&page=${page}`);
    comments.push(...batch);
    if (batch.length < 100) break;
  }
  return comments;
}

function openNightlyPull({ read, actions, repoName, workflowId }) {
  for (let page = 1; ; page++) {
    const issues = read(`repos/${repoName}/issues?state=open&labels=${NIGHTLY_LABEL}&per_page=100&page=${page}`);
    for (const issue of issues) {
      if (!issue.pull_request) continue;
      const recorded = recordedWorkflows(issueComments(read, repoName, issue.number));
      if (recorded.has(workflowId)) return issue;
      if (recorded.size) continue;
      // Older repairs, or a repair whose first comment failed to post, can still link the original run in the proposal.
      const origin = issue.body?.match(/\]\((https:\/\/github\.com\/[^/]+\/[^/]+)\/actions\/runs\/(\d+)\)/);
      if (origin?.[1] !== `https://github.com/${repoName}`) continue;
      try {
        if (actions(`repos/${repoName}/actions/runs/${origin[2]}`)?.workflow_id === workflowId) return issue;
      } catch (error) {
        if (!/\bHTTP 404\b/.test(error.message)) throw error;
      }
    }
    if (issues.length < 100) return null;
  }
}

function repairNames({ workflowId, date, git, gitAuth, start }) {
  const stem = `nightly-${workflowId}-${date}`;
  const changes = new Set(git("ls-tree", "-r", "-d", "--name-only", start, "--", "openspec/changes").split("\n")
    .map((dir) => /^openspec\/changes\/(?:archive\/\d{4}-\d{2}-\d{2}-)?([^/]+)$/.exec(dir)?.[1]));
  const refs = new Set(gitAuth("ls-remote", "--heads", "origin", `refs/heads/fix/${stem}*`).split("\n").map((line) => line.split("\t")[1]));
  for (let attempt = 1; ; attempt++) {
    const name = attempt === 1 ? stem : `${stem}-${attempt}`;
    const change = `fix-${name}`;
    const branch = `fix/${name}`;
    if (!changes.has(change) && !refs.has(`refs/heads/${branch}`)) return { change, branch };
  }
}

/**
 * Triages one completed run. `clients` are apiClients' three; `readJobLog(jobId)` returns a job's log,
 * `failedTests(runId)` the failing test files a run reported, `download(runId, pattern, folder)` fetches a run's
 * matching artifacts, and `git`/`gitAuth` run in the checkout `repo`. `trend` holds the trend_* inputs and
 * `ignoreJobs` the ignore_jobs input. Returns the plan it carried out.
 */
export async function triage({
  repoName, runId, repo, author, config = ".delivery/ci.json", trend = {}, ignoreJobs = "", clients, readJobLog, failedTests,
  download, git, gitAuth = git, trendRoot = tmpdir(), log = console.log,
}) {
  const judge = trendSettings(trend);
  const { repository: api, workflow: workflowApi, actions: actionsApi } = clients;
  const run = actionsApi(`repos/${repoName}/actions/runs/${runId}`);
  const workflow = run.name;
  const at = `run ${run.id} (${workflow}, ${run.event}, ${run.conclusion}) at ${run.head_sha.slice(0, 7)}`;
  if (run.conclusion !== "success" && run.conclusion !== "failure") {
    log(`${at}: none`);
    return "none";
  }
  if (run.conclusion === "success" && passedOver(run, actionsApi(`repos/${repoName}/actions/runs/${run.id}/jobs?per_page=100`).jobs)) {
    log(`${at}: none, a nightly try the gate held back`);
    return "none";
  }

  let finding = null;
  if (judge) {
    const created = encodeURIComponent(`<${run.created_at}`);
    const earlier = judge.runs > 1
      ? workedRuns(actionsApi, repoName, actionsApi(`repos/${repoName}/actions/workflows/${run.workflow_id}/runs?branch=${encodeURIComponent(run.head_branch)}&status=completed&created=${created}&per_page=100`).workflow_runs, judge.runs - 1)
      : [];
    const dir = mkdtempSync(path.join(trendRoot, "trend-"));
    gatherTrend({ runs: trendRuns({ run, earlier, count: judge.runs }), dir, download: (id, folder) => download(id, judge.artifacts, folder) });
    finding = judgeTrend({ repo, command: judge.command, dir });
    log(`trend: ${finding ? "finding" : "no finding"}`);
  }

  const openPr = openNightlyPull({ read: workflowApi, actions: actionsApi, repoName, workflowId: run.workflow_id });
  const plan = planTriage({ conclusion: run.conclusion, openPr, finding: Boolean(finding) });
  log(`${at}: ${plan}`);
  if (plan === "none") return plan;
  if (plan === "comment-green") {
    workflowApi(`repos/${repoName}/issues/${openPr.number}/comments`, "POST", { body: greenComment({ workflow, sha: run.head_sha, runUrl: run.html_url }) });
    return plan;
  }

  let sha = run.head_sha;
  let detailed = [];
  let merges = [];
  let lastGreenSha = null;
  const bisect = [];
  if (run.conclusion === "failure") {
    const readJobs = (id) => actionsApi(`repos/${repoName}/actions/runs/${id}/jobs?per_page=100`).jobs;
    const jobs = readJobs(run.id);
    detailed = await Promise.all(failedJobs(jobs, ignoreJobs).map(async (j) => {
      if (notStarted(j)) return { name: j.name, started: false, steps: [], tail: "", tests: [] };
      const text = await readJobLog(j.id);
      return { name: j.name, steps: j.steps.filter((s) => s.conclusion === "failure").map((s) => s.name), tail: logTail(text), tests: failingTestNames(text) };
    }));
    const greens = (event, extra = "") => actionsApi(`repos/${repoName}/actions/workflows/${run.workflow_id}/runs?event=${event}&branch=${encodeURIComponent(run.head_branch)}&status=success&per_page=100${extra}`).workflow_runs;
    if (run.event === "workflow_run") {
      const readRun = (id) => actionsApi(`repos/${repoName}/actions/runs/${id}`);
      sha = await nightlySource(run, jobs, readJobLog, readRun, log);
      if (sha) {
        const before = `&created=${encodeURIComponent(`<${run.created_at}`)}`;
        const earlier = [...greens("schedule", before), ...greens("workflow_run", before)]
          .sort((a, b) => b.created_at.localeCompare(a.created_at));
        for (const green of earlier) {
          const greenJobs = readJobs(green.id);
          if (heldBack(greenJobs)) continue;
          lastGreenSha = await nightlySource(green, greenJobs, readJobLog, readRun, log);
          if (lastGreenSha) break;
        }
      }
    } else {
      lastGreenSha = workedRuns(actionsApi, repoName, greens("schedule"), 1)[0]?.head_sha ?? null;
    }
    if (lastGreenSha) {
      gitAuth("fetch", "--quiet", "origin", sha);
      merges = mergesBetween({ repo, good: lastGreenSha, bad: sha, git });
      const settings = fs.existsSync(path.join(repo, config)) ? JSON.parse(readFileSync(path.join(repo, config), "utf8")) : {};
      const files = failedTests(run.id);
      if (settings.bisect_command && files.length) {
        git("checkout", "--quiet", "--detach", sha);
        bisect.push(...bisectFiles({ repo, good: lastGreenSha, bad: sha, files, command: settings.bisect_command, setup: settings.bisect_setup_command }));
      }
    }
  }
  const facts = { workflow, conclusion: run.conclusion, runUrl: run.html_url, sha, jobs: detailed, trend: finding };
  const summary = failureSummary({ ...facts, merges, bisect, lastGreenSha });
  const comment = (repeated) => failureComment({ summary, repeated, finding: run.conclusion === "success", record: recordLine(run) });
  if (plan === "comment-failure") {
    workflowApi(`repos/${repoName}/issues/${openPr.number}/comments`, "POST", { body: comment(true) });
    return plan;
  }

  const date = (run.created_at ?? new Date().toISOString()).slice(0, 10);
  const base = run.head_branch;
  const start = fetchScaffoldBase({ git, gitAuth, base });
  const { change, branch } = repairNames({ workflowId: run.workflow_id, date, git, gitAuth, start });
  pushScaffold({
    repo, git, gitAuth, base, start, branch, author, message: `docs(openspec): scaffold ${change}`,
    files: scaffold({ change, date, ...facts, summary }),
  });
  const pr = api(`repos/${repoName}/pulls`, "POST", {
    title: `fix(ci): nightly failure ${date}`, head: branch, base, draft: true, body: prBody({ change, date, ...facts }),
  });
  workflowApi(`repos/${repoName}/issues/${pr.number}/labels`, "POST", { labels: [NIGHTLY_LABEL] });
  workflowApi(`repos/${repoName}/issues/${pr.number}/comments`, "POST", { body: comment(false) });
  log(`opened draft #${pr.number}`);
  return plan;
}

async function main(a) {
  const repoName = process.env.GITHUB_REPOSITORY;
  for (const k of ["repo", "run", "author"]) if (!a[k]) throw new Error(`missing --${k}`);
  const workflowToken = process.env.GH_WORKFLOW_TOKEN;
  const clients = apiClients({ repositoryToken: process.env.GH_TOKEN, workflowToken });
  const git = (...g) => execFileSync("git", ["-C", a.repo, ...g], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

  // The App credential goes only to the fetch and push, as a one-command header: never into the checkout's git config,
  // where the repository's code could read it during the bisect or the trend judge.
  const header = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${process.env.GH_TOKEN}`).toString("base64")}`;
  const gitAuth = (...g) => git("-c", `http.https://github.com/.extraheader=${header}`, ...g);

  await triage({
    repoName, runId: a.run, repo: a.repo, author: a.author, config: a.config, clients, git, gitAuth,
    trend: { command: process.env.TREND_COMMAND, artifacts: process.env.TREND_ARTIFACTS, runs: process.env.TREND_RUNS || TREND_RUNS },
    ignoreJobs: process.env.IGNORE_JOBS ?? "",
    readJobLog: (id) => jobLog(repoName, id, workflowToken),
    failedTests: (id) => failedTestFiles(repoName, id, workflowToken),
    download: downloadArtifacts(repoName, workflowToken),
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const argv = process.argv.slice(2);
  const a = {};
  for (let i = 0; i < argv.length; i += 2) a[argv[i].replace(/^--/, "")] = argv[i + 1];
  try {
    await main(a);
  } catch (e) {
    console.error(String(e.stderr || e.message || e));
    process.exit(1);
  }
}
