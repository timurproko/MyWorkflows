#!/usr/bin/env node
// The one aggregate check a repository requires: it passes only when the plan says what ran and the jobs agree.
//   node ci-required.mjs --plan '<plan json>' --needs '<toJSON(needs)>' [--ignore plan]
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readError } from "./ci-artifacts.mjs";
import { captureRetryEvidence, retryEvidenceLines } from "./ci-retry-evidence.mjs";
import { verifyRetry, retryClient } from "./ci-retry.mjs";

/** Returns { ok, problems }. `needs` is the `needs` context: { job: { result } }. */
export function requiredVerdict({ plan, needs, ignore = ["plan"] }) {
  const problems = [];
  let parsed;
  try { parsed = typeof plan === "string" ? JSON.parse(plan) : plan; } catch { parsed = null; }
  if (!parsed || typeof parsed !== "object" || !parsed.jobs || typeof parsed.jobs !== "object") {
    return { ok: false, problems: ["the plan is missing or unreadable"] };
  }
  // A hold run skips every job, so without this the aggregate check would pass a pull request that is waiting for finalization.
  if (parsed.mode === "hold") return { ok: false, problems: ["the plan is on hold: the pull request waits for its OpenSpec change to be finalized"] };
  if (parsed.mode === "retry" && !Object.values(parsed.jobs).some((job) => job.state === "run")) {
    return { ok: false, problems: ["a retry must run at least one test job"] };
  }
  let results;
  try { results = typeof needs === "string" ? JSON.parse(needs) : needs; } catch { results = null; }
  if (!results || typeof results !== "object") return { ok: false, problems: ["the jobs' results are missing"] };
  for (const id of ignore) {
    if (results[id]?.result !== "success") problems.push(`${id}: ${results[id]?.result ?? "absent"}, expected success`);
  }
  for (const [id, job] of Object.entries(parsed.jobs)) {
    const result = results[id]?.result;
    if (result === undefined) problems.push(`${id}: planned but not among the required jobs`);
    else if (job.state === "run" && result !== "success") problems.push(`${id}: planned to run, result ${result}`);
    else if (job.state !== "run" && result !== "skipped") problems.push(`${id}: not planned, result ${result}`);
  }
  for (const id of Object.keys(results)) {
    if (!(id in parsed.jobs) && !ignore.includes(id)) problems.push(`${id}: not in the plan`);
  }
  return { ok: !problems.length, problems };
}

export function finishRequired({ plan, needs, ignore, receipt }, client) {
  const verdict = requiredVerdict({ plan, needs, ignore });
  if (!verdict.ok) return verdict;
  const { mode, jobs, wholeJobs } = typeof plan === "string" ? JSON.parse(plan) : plan;
  if (receipt && mode !== "retry" || !receipt && mode === "retry") {
    return { ok: false, problems: ["the retry plan and checkout receipt must travel together"] };
  }
  if (!receipt) return verdict;
  // A whole job reruns whole; every other job of a retry runs failed files.
  const whole = Array.isArray(wholeJobs) ? wholeJobs : [];
  const files = Object.entries(jobs).some(([id, job]) => job.state === "run" && !whole.some((w) => w.job === id));
  try {
    const retry = verifyRetry(client, typeof receipt === "string" ? JSON.parse(receipt) : receipt, { files, whole });
    return { ...verdict, retry };
  } catch (error) {
    return { ok: false, problems: [String(error.stderr || error.message || error).trim()] };
  }
}

/**
 * The document the flaky-test triage reads: the tests the first attempt failed, in a retry that then passed, with the
 * repository, run and pull request. Null when nothing named a test or file, so no artifact is uploaded.
 */
export function flakyDocument({ plan, receipt, env }) {
  const { flaked } = typeof plan === "string" ? JSON.parse(plan) : plan;
  const tests = (flaked ?? []).flatMap(({ job, group, files, tests: named }) => {
    const covered = new Set(named.map((t) => t.file));
    // A report written before reports named tests still records the file that flaked.
    return [...named.map(({ file, name }) => ({ job, group, file, name })),
      ...files.filter((file) => !covered.has(file)).map((file) => ({ job, group, file, name: null }))];
  });
  if (!tests.length) return null;
  const { number, head } = typeof receipt === "string" ? JSON.parse(receipt) : receipt;
  const server = env.GITHUB_SERVER_URL ?? "https://github.com";
  return { version: 1, repository: env.GITHUB_REPOSITORY, runId: Number(env.GITHUB_RUN_ID), attempt: Number(env.GITHUB_RUN_ATTEMPT),
    pullRequest: number, head, runUrl: `${server}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`, tests };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const argv = process.argv.slice(2);
  const arg = (name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
  const ignore = (arg("ignore") ?? "plan").split(/[\s,]+/).filter(Boolean);
  const plan = arg("plan") ?? "";
  const needs = arg("needs") ?? "";
  const client = retryClient(process.env);
  const { ok, problems, retry } = finishRequired({ plan, needs, ignore, receipt: process.env.CI_RETRY_RECEIPT }, client);
  if (!ok) {
    try {
      const evidence = captureRetryEvidence(client, plan, needs, ignore);
      if (evidence) for (const line of retryEvidenceLines(evidence)) console.log(line);
    } catch (error) {
      console.log(`First-attempt retry evidence could not be preserved: ${readError(error)}`);
    }
  }
  const text = ok ? (retry ? `CI required: ${retry}`
    : "CI required: every planned job succeeded and every unplanned job was skipped.") : `CI required failed:\n- ${problems.join("\n- ")}`;
  // A diagnostic can contain plan values; its continuation lines must never look like evidence records.
  console.log(text.replace(/\r/g, "\\r").replace(/\n/g, "\n  "));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  process.exitCode = ok ? 0 : 1;
  if (ok && retry && process.env.CI_FLAKY_OUT) {
    const document = flakyDocument({ plan, receipt: process.env.CI_RETRY_RECEIPT, env: process.env });
    if (document) {
      mkdirSync(dirname(process.env.CI_FLAKY_OUT), { recursive: true });
      writeFileSync(process.env.CI_FLAKY_OUT, `${JSON.stringify(document, null, 2)}\n`);
    }
  }
}
