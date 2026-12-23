#!/usr/bin/env node
// Gathers the facts a CI plan needs from the checkout and GitHub, runs the planner and writes the step outputs.
//   node ci-plan.mjs [--config .delivery/ci.json]
// Environment: GH_TOKEN, GITHUB_EVENT_NAME, GITHUB_EVENT_PATH, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_WORKFLOW_REF,
// GITHUB_OUTPUT, GITHUB_STEP_SUMMARY. The checkout must have full history.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeConfig, planCi, planSummary, TESTED_MODES, unarchivedChanges } from "./ci-plan-core.mjs";

const sh = (cmd, args, options = {}) => execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 256 << 20, stdio: ["ignore", "pipe", "pipe"], ...options });
const lines = (text) => text.split(/\r?\n/).filter(Boolean);
const api = (path) => JSON.parse(sh("gh", ["api", path]));

function tryOr(fallback, fn) {
  try { return fn(); } catch { return fallback; }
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

function download(repo, runId, pattern) {
  const dir = mkdtempSync(join(tmpdir(), "ci-plan-"));
  sh("gh", ["run", "download", String(runId), "-R", repo, "-p", pattern, "-D", dir]);
  return dir;
}

// The newest green night on the default branch that still has its footprint map.
function nightlyFootprints(repo, workflow, branch) {
  const runs = tryOr([], () => api(`repos/${repo}/actions/workflows/${workflow}/runs?event=schedule&branch=${branch}&status=success&per_page=10`).workflow_runs);
  for (const run of runs) {
    const map = tryOr(null, () => readJsonFiles(download(repo, run.id, "ci-footprints"), "ci-footprints.json")[0]);
    if (map?.tests) return map;
  }
  return null;
}

function previousFailedRun({ repo, workflow, number, currentRunId }) {
  const runs = api(`repos/${repo}/actions/workflows/${workflow}/runs?event=pull_request&status=completed&per_page=50`).workflow_runs
    .filter((r) => r.id !== currentRunId && r.conclusion !== "cancelled" && r.pull_requests?.some((p) => p.number === number));
  const previous = runs.sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  if (!previous || previous.conclusion !== "failure") return null;
  const jobs = api(`repos/${repo}/actions/runs/${previous.id}/jobs?filter=latest&per_page=100`).jobs;
  // Each group's report says which job and group wrote it; a failed group that wrote none stays visible to the planner.
  const reports = tryOr([], () => readJsonFiles(download(repo, previous.id, "failed-tests*"), "failed-tests.json"));
  return {
    failed: true,
    runId: previous.id,
    headSha: previous.head_sha,
    jobs: jobs.map((j) => ({ name: j.name, conclusion: j.conclusion })),
    reports: reports.map((d) => ({ job: d.job, group: d.group, files: d.files ?? [] })),
  };
}

// A merge whose pull request head already passed a reached or full run on an identical tree needs no second run.
function testedTree({ repo, workflow, sha }) {
  const pr = api(`repos/${repo}/commits/${sha}/pulls`).find((p) => p.merge_commit_sha === sha && p.merged_at);
  if (!pr) return false;
  const tree = (commit) => api(`repos/${repo}/commits/${commit}`).commit.tree.sha;
  if (tree(pr.head.sha) !== tree(sha)) return false;
  const runs = api(`repos/${repo}/actions/workflows/${workflow}/runs?event=pull_request&head_sha=${pr.head.sha}&status=success&per_page=10`).workflow_runs;
  return runs.some((r) => tryOr(false, () => TESTED_MODES.includes(readJsonFiles(download(repo, r.id, "ci-plan"), "ci-plan.json")[0]?.mode)));
}

export function gather({ env, config, cwd }) {
  const repo = env.GITHUB_REPOSITORY;
  const eventName = env.GITHUB_EVENT_NAME;
  const event = env.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")) : {};
  const workflow = basename((env.GITHUB_WORKFLOW_REF ?? "").split("@")[0]);
  const repoFiles = lines(sh("git", ["ls-files"], { cwd }));
  const git = (...args) => lines(sh("git", args, { cwd }));
  const branch = event.repository?.default_branch ?? "main";
  const ctx = { eventName, repoFiles, changed: null, footprints: null, previous: null, draft: false, openspecUnarchived: false, push: null };

  const needsMap = eventName === "pull_request" || eventName === "push";
  if (eventName === "pull_request") {
    const pr = event.pull_request;
    ctx.draft = pr.draft === true;
    ctx.changed = git("diff", "--name-only", "--no-renames", `${pr.base.sha}...${pr.head.sha}`);
    // Only this pull request's own change holds it: a stray unarchived change on the default branch must not.
    ctx.openspecUnarchived = unarchivedChanges(ctx.changed, config.openspecDir, (p) => existsSync(join(cwd, p))).length > 0;
    if (!ctx.draft && !ctx.openspecUnarchived) {
      // A failed lookup plans the whole pull request as reached, which tests more, never less.
      ctx.previous = tryOr(null, () => previousFailedRun({ repo, workflow, number: pr.number, currentRunId: Number(env.GITHUB_RUN_ID) }));
      if (ctx.previous) {
        // An unreachable previous head (force push) leaves the fix diff unknown, so the pull request's own diff stands in.
        ctx.previous.changedSince = tryOr(null, () => git("diff", "--name-only", "--no-renames", `${ctx.previous.headSha}..${pr.head.sha}`));
      }
    }
  } else if (eventName === "push") {
    const { before, after } = event;
    ctx.changed = /^0+$/.test(before ?? "0") ? null : tryOr(null, () => git("diff", "--name-only", "--no-renames", `${before}..${after}`));
    ctx.push = { testedTree: tryOr(false, () => testedTree({ repo, workflow, sha: after })) };
  }
  if (needsMap) ctx.footprints = nightlyFootprints(repo, workflow, branch);
  return ctx;
}

function main() {
  const argv = process.argv.slice(2);
  const configPath = argv[argv.indexOf("--config") + 1] || ".delivery/ci.json";
  const raw = JSON.parse(readFileSync(configPath, "utf8"));
  const ctx = gather({ env: process.env, config: normalizeConfig(raw), cwd: process.cwd() });
  const plan = planCi(raw, ctx);
  const summary = planSummary(plan);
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
      "",
    ].join("\n"));
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try { main(); } catch (error) { console.error(String(error.stderr || error.message || error)); process.exit(1); }
}
