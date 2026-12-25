#!/usr/bin/env node
// Nightly triage: after the scheduled CI run on the default branch, a failure opens one draft PR `fix/nightly-<date>`
// (label `nightly-failure`) holding an OpenSpec change scaffold with the failure summary, linked to it; while that PR is
// open, later failures and the next green run become comments on it. Never merges, marks ready or arms auto-merge.
// The summary names failing tests, 40 log lines, the merges since the last green night and a bounded git bisect of
// the failing test files.
//
//   node nightly-triage.mjs --repo <checkout> --run <run-id> --author "<name> <email>" [--config .delivery/ci.json]
//   (GH_TOKEN as the repo's GitHub App, GH_WORKFLOW_TOKEN with Actions read, Issues write and Pull requests write,
//   GITHUB_REPOSITORY; the label and comments on the draft PR use the workflow token, and its label needs Pull requests
//   write, so a caller of nightly-triage.yml must grant pull-requests: write too)
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const NIGHTLY_LABEL = "nightly-failure";
// The job that only collects the others' results: its failure says nothing of its own.
export const REQUIRED_JOB = "CI required";
export const TAIL_LINES = 40;
export const MAX_BISECT_FILES = 5;
export const BISECT_BUDGET_MS = 40 * 60 * 1000;
const MAX_FAILURES = 10;
const MAX_MERGES = 30;

export const TRIAGE_IMPLEMENTATION_ITEMS = Object.freeze([
  "Reproduce the failure from the recorded jobs, steps and logs, and identify the introducing change or environmental cause.",
  "Fix the cause without weakening assertions, budgets, timeouts or coverage.",
]);

/** What to do: 'open' (new draft PR), 'comment-failure', 'comment-green' or 'none'. */
export function planTriage({ conclusion, openPr }) {
  if (conclusion === "success") return openPr ? "comment-green" : "none";
  if (conclusion !== "failure") return "none";
  return openPr ? "comment-failure" : "open";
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

/** Names of the failing tests a log reports, from node:test spec (`✖ name (12ms)`) and TAP (`not ok 3 - name`) lines. */
export function failingTestNames(log) {
  const names = new Set();
  for (const line of clean(log)) {
    const spec = /^\s*✖\s+(.+?)(?:\s+\(\d+(?:\.\d+)?ms\))?\s*$/.exec(line);
    const tap = /^\s*not ok \d+ - (.+?)\s*$/.exec(line);
    const name = spec?.[1] ?? tap?.[1];
    if (name && !/^failing tests:?$/i.test(name)) names.add(name);
  }
  return [...names];
}

/** Markdown summary of a failed run: jobs [{ name, steps, tail, tests }], merges [line], bisect [{ file, result }]. */
export function failureSummary({ runUrl, sha, jobs, merges = [], bisect = [], lastGreenSha = null }) {
  const parts = [`Nightly CI on the default branch failed at ${sha.slice(0, 7)}: ${runUrl}`, ""];
  for (const job of jobs) {
    parts.push(`### ${job.name}`, "", `Failed step${job.steps.length === 1 ? "" : "s"}: ${job.steps.join(", ") || "unknown"}`, "");
    if (job.tests?.length) parts.push("Failing tests:", ...job.tests.slice(0, 20).map((t) => `- ${t}`), "");
    parts.push("```text", job.tail, "```", "");
  }
  if (merges.length) {
    parts.push(`### Merges since the last green night${lastGreenSha ? ` (${lastGreenSha.slice(0, 7)})` : ""}`, "", ...merges.map((m) => `- ${m}`), "");
  } else if (!lastGreenSha) {
    parts.push("### Merges since the last green night", "", "No earlier green night was found.", "");
  }
  if (bisect.length) parts.push("### Bisect", "", ...bisect.map((b) => `- \`${b.file}\`: ${b.result}`), "");
  return parts.join("\n").trimEnd();
}

function jobList(jobs) {
  const names = jobs.map((job) => `\`${job.name.replaceAll("`", "'")}\``);
  if (!names.length) return "the CI aggregate";
  return `${names.slice(0, 6).join(", ")}${names.length > 6 ? ", ..." : ""}`;
}

export function failureComment({ summary, repeated = false }) {
  const intro = repeated
    ? "Nightly triage recorded another failure while this repair is open."
    : "Nightly triage opened this repair from the failure evidence below.";
  return `${intro}\n\n${summary}`;
}

/** The OpenSpec change scaffold for a fix: { relativePath: text }. Its open tasks keep it from being finalized. */
export function scaffold({ change, date, runUrl, sha, jobs, summary }) {
  const dir = `openspec/changes/${change}`;
  return {
    [`${dir}/.openspec.yaml`]: `schema: spec-driven\ncreated: ${date}\n# A fix that changes behaviour adds spec deltas and drops this line.\nskip_specs: true\n`,
    [`${dir}/proposal.md`]: [
      "## Why", "",
      `Nightly CI failed on the default branch at \`${sha.slice(0, 7)}\` (${runUrl}). Failed: ${jobList(jobs)}. This change starts from the recorded evidence instead of the failure email.`, "",
      "## What Changes", "", ...TRIAGE_IMPLEMENTATION_ITEMS.map((i) => `- ${i}`), "",
    ].join("\n"),
    [`${dir}/design.md`]: [
      "# Design", "", "## Context", "",
      "Opened by nightly triage from the completed run. The workflow reran nothing and did not edit the default branch.", "",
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

export function prBody({ change, date, runUrl, sha, jobs }) {
  return [
    "## Proposal", "",
    `Fix the ${date} nightly CI failure on the default branch at [\`${sha.slice(0, 7)}\`](${runUrl}), where ${jobList(jobs)} failed; the detailed evidence is in the triage comment and change design.`, "",
    "## Implementation", "", ...TRIAGE_IMPLEMENTATION_ITEMS.map((item) => `- [ ] ${item}`), "",
    "## Acceptance", "",
    `- The ${date} nightly CI failure on the default branch is repaired, and its failed jobs pass on the fix head without weakened assertions, budgets, timeouts or coverage.`, "",
    "## Automation", "", "<details>", "<summary>Used by CI to link this PR to its OpenSpec change</summary>", "",
    "```openspec-implementation", JSON.stringify({ version: 3, change }), "```", "", "</details>",
  ].join("\n");
}

/**
 * Commits the change scaffold `files` ({ relativePath: text }) on `branch` and pushes it. The branch starts from the
 * newest `base` on origin, never from the failing commit: GitHub refuses the delivery App's push of a new branch whose
 * workflow files differ from the default branch's, because the App has no `workflows` permission, and the failing
 * commit's differ once the default branch has taken a workflow edit after it. `base` is fetched here, not read from the
 * checkout, because the bisect before this can run for 40 minutes while merges land. `gitAuth` runs the fetch and push.
 */
export function pushScaffold({ repo, git, gitAuth = git, base, branch, files, author, message }) {
  const m = /^(.+?)\s*<([^>]+)>$/.exec(author);
  if (!m) throw new Error('author must be "Name <email>"');
  gitAuth("fetch", "--quiet", "origin", `refs/heads/${base}`);
  // --force: the bisect's setup and test commands can leave files that would otherwise block the switch.
  git("checkout", "--quiet", "--force", "-B", branch, git("rev-parse", "FETCH_HEAD"));
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  }
  git("add", "-A", "--", ...Object.keys(files));
  git("-c", `user.name=${m[1]}`, "-c", `user.email=${m[2]}`, "commit", "--quiet", "--no-verify", "-m", message);
  gitAuth("push", "--quiet", "--force-with-lease", "origin", `HEAD:refs/heads/${branch}`);
}

/** First-parent merge lines in (good, bad], newest first. */
export function mergesBetween({ repo, good, bad, git }) {
  const run = git ?? ((...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim());
  const out = run("log", "--first-parent", `--max-count=${MAX_MERGES}`, "--format=%h %s", `${good}..${bad}`);
  return out ? out.split("\n") : [];
}

// The repository's test code runs in the bisect, so credentials never reach it.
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
      else if (e.name === "failed-tests.json") for (const f of JSON.parse(readFileSync(p, "utf8")).files ?? []) files.add(f);
    }
  };
  walk(dir);
  return [...files].sort();
}

async function main(a) {
  const repoName = process.env.GITHUB_REPOSITORY;
  for (const k of ["repo", "run", "author"]) if (!a[k]) throw new Error(`missing --${k}`);
  const { repository: api, workflow: workflowApi, actions: actionsApi } = apiClients({
    repositoryToken: process.env.GH_TOKEN,
    workflowToken: process.env.GH_WORKFLOW_TOKEN,
  });
  const git = (...g) => execFileSync("git", ["-C", a.repo, ...g], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

  // The App credential goes only to the fetch and push, as a one-command header: never into the checkout's git config,
  // where the repository's test code could read it during the bisect.
  const header = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${process.env.GH_TOKEN}`).toString("base64")}`;
  const gitAuth = (...g) => git("-c", `http.https://github.com/.extraheader=${header}`, ...g);

  const run = actionsApi(`repos/${repoName}/actions/runs/${a.run}`);
  const open = workflowApi(`repos/${repoName}/issues?state=open&labels=${NIGHTLY_LABEL}&per_page=10`).filter((i) => i.pull_request);
  const openPr = open[0] ?? null;
  const plan = planTriage({ conclusion: run.conclusion, openPr });
  console.log(`run ${run.id} (${run.event}, ${run.conclusion}) at ${run.head_sha.slice(0, 7)}: ${plan}`);
  if (plan === "none") return;
  if (plan === "comment-green") {
    workflowApi(`repos/${repoName}/issues/${openPr.number}/comments`, "POST", { body: `Nightly CI on the default branch is green again at ${run.head_sha.slice(0, 7)}: ${run.html_url}` });
    return;
  }

  const jobs = actionsApi(`repos/${repoName}/actions/runs/${run.id}/jobs?per_page=100`).jobs.filter((j) => j.conclusion === "failure" && j.name !== REQUIRED_JOB);
  const detailed = await Promise.all(jobs.map(async (j) => {
    const log = await jobLog(repoName, j.id, process.env.GH_WORKFLOW_TOKEN);
    return { name: j.name, steps: j.steps.filter((s) => s.conclusion === "failure").map((s) => s.name), tail: logTail(log), tests: failingTestNames(log) };
  }));

  const greens = actionsApi(`repos/${repoName}/actions/workflows/${run.workflow_id}/runs?event=schedule&branch=${run.head_branch}&status=success&per_page=1`).workflow_runs;
  const lastGreenSha = greens[0]?.head_sha ?? null;
  let merges = [];
  const bisect = [];
  if (lastGreenSha) {
    gitAuth("fetch", "--quiet", "origin", run.head_sha);
    merges = mergesBetween({ repo: a.repo, good: lastGreenSha, bad: run.head_sha });
    const config = fs.existsSync(path.join(a.repo, a.config ?? ".delivery/ci.json")) ? JSON.parse(readFileSync(path.join(a.repo, a.config ?? ".delivery/ci.json"), "utf8")) : {};
    const files = failedTestFiles(repoName, run.id, process.env.GH_WORKFLOW_TOKEN);
    if (config.bisect_command && files.length) {
      git("checkout", "--quiet", "--detach", run.head_sha);
      bisect.push(...bisectFiles({ repo: a.repo, good: lastGreenSha, bad: run.head_sha, files, command: config.bisect_command, setup: config.bisect_setup_command }));
    }
  }
  const summary = failureSummary({ runUrl: run.html_url, sha: run.head_sha, jobs: detailed, merges, bisect, lastGreenSha });
  if (plan === "comment-failure") {
    workflowApi(`repos/${repoName}/issues/${openPr.number}/comments`, "POST", { body: failureComment({ summary, repeated: true }) });
    return;
  }

  const date = (run.created_at ?? new Date().toISOString()).slice(0, 10);
  const change = `fix-nightly-${date}`;
  const branch = `fix/nightly-${date}`;
  const base = run.head_branch;
  pushScaffold({
    repo: a.repo, git, gitAuth, base, branch, author: a.author, message: `docs(openspec): scaffold ${change}`,
    files: scaffold({ change, date, runUrl: run.html_url, sha: run.head_sha, jobs: detailed, summary }),
  });
  const pr = api(`repos/${repoName}/pulls`, "POST", {
    title: `fix(ci): nightly failure ${date}`, head: branch, base, draft: true,
    body: prBody({ change, date, runUrl: run.html_url, sha: run.head_sha, jobs: detailed }),
  });
  workflowApi(`repos/${repoName}/issues/${pr.number}/labels`, "POST", { labels: [NIGHTLY_LABEL] });
  workflowApi(`repos/${repoName}/issues/${pr.number}/comments`, "POST", { body: failureComment({ summary }) });
  console.log(`opened draft #${pr.number}`);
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
