#!/usr/bin/env node
// Nightly gate: a workflow that asks GitHub for several scheduled tries a night runs its night's work in exactly one of
// them. A night begins at `at` in `timezone`; the first try created in it claims it, and every other try of that night
// ends green with nothing run. A try that GitHub creates after the night's window still claims the night while no try
// has, so a night without a run in the window still gets one. With `after`, a try also waits until that workflow's run
// of the same night has completed, so a publication starts after the regression it follows.
//
//   GATE_AT (HH:MM), GATE_TIMEZONE (IANA name), GATE_AFTER (workflow file, optional), GH_TOKEN (Actions read),
//   GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_EVENT_NAME, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY
//   node nightly-gate.mjs                  writes run (true | false), night and reason
//   node nightly-gate.mjs --passed-over <run id>
//                                          writes passed_over (true | false) and reason for a completed run: true for a
//                                          green try that left the night's work to another, which nightly triage skips
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { githubClient } from "./runner-recovery.mjs";

// The names GitHub lists in a run's jobs. A called workflow's job is listed as `<caller job> / Nightly gate`.
export const GATE_JOB = "Nightly gate";
export const DECIDE_STEP = "Decide whether this try is the night's run";
export const CLAIM_STEP = "Claim the night's run";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Validates the caller's inputs; throws on a configuration error. */
export function gateOptions({ at, timeZone, after = "" }) {
  const time = String(at ?? "").trim() || "02:00";
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/u.exec(time);
  if (!match) throw new Error(`at must be a local time such as 02:00, not "${time}"`);
  const zone = String(timeZone ?? "").trim();
  try {
    if (!zone) throw new RangeError("empty");
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
  } catch {
    throw new Error(`timezone must be an IANA time zone such as Europe/Warsaw, not "${zone}"`);
  }
  const workflow = String(after ?? "").trim();
  if (workflow && !/^[\w.-]+\.ya?ml$/u.test(workflow)) throw new Error(`after must be a workflow file name such as full-regression.yml, not "${workflow}"`);
  return { at: time, hour: Number(match[1]), minute: Number(match[2]), timeZone: zone, after: workflow };
}

function wallClock(ms, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(ms)).map((p) => [p.type, Number(p.value)]));
  return { year: parts.year, month: parts.month, day: parts.day, ms: Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) };
}

// The instant the clocks in `timeZone` read `hour:minute` on a date. On the day the clocks go back that time happens
// twice and the first counts; on the day they skip it, the night begins when they jump past it.
function localInstant({ year, month, day }, hour, minute, timeZone) {
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  const offsetAt = (ms) => wallClock(ms, timeZone).ms - ms;
  const before = offsetAt(wall - DAY_MS);
  const matches = [before, offsetAt(wall + DAY_MS)].map((offset) => wall - offset).filter((ms) => wallClock(ms, timeZone).ms === wall);
  return matches.length ? Math.min(...matches) : wall - before;
}

function startBefore(ms, { hour, minute, timeZone }) {
  const today = wallClock(ms, timeZone);
  const start = localInstant(today, hour, minute, timeZone);
  if (start <= ms) return start;
  const yesterday = new Date(Date.UTC(today.year, today.month - 1, today.day - 1));
  return localInstant({ year: yesterday.getUTCFullYear(), month: yesterday.getUTCMonth() + 1, day: yesterday.getUTCDate() }, hour, minute, timeZone);
}

const iso = (ms) => new Date(ms).toISOString().replace(/\.000Z$/u, "Z");

/**
 * The night `createdAt` belongs to: `start` is the latest instant at or before it when the local clock read `at`, and
 * `end` the next such instant, as ISO times. A night lasts 23, 24 or 25 hours.
 */
export function nightOf(createdAt, options) {
  const created = Date.parse(createdAt);
  if (!Number.isFinite(created)) throw new Error(`"${createdAt}" is not a time`);
  const start = startBefore(created, options);
  // 36 hours after a start is the next local day's afternoon whatever the clocks did, so the start before it is the next.
  return { start: iso(start), end: iso(startBefore(start + 36 * 60 * 60 * 1000, options)) };
}

const steps = (job) => (Array.isArray(job?.steps) ? job.steps : []);
const isGateJob = (job) => typeof job?.name === "string" && (job.name === GATE_JOB || job.name.endsWith(` / ${GATE_JOB}`));
const claims = (job) => isGateJob(job) && steps(job).some((s) => s.name === CLAIM_STEP && s.conclusion === "success");

/**
 * Whether a run's jobs did a night's work: its gate claimed the night in some attempt, or it has jobs and no gate at
 * all, as a scheduled run from before a repository adopted the gate.
 */
export function didNightWork(jobs) {
  return jobs.some(claims) || (jobs.length > 0 && !jobs.some(isGateJob));
}

/** Whether a run's jobs are those of a try whose gate decided and left the night's work to another run. */
export function heldBack(jobs) {
  const decided = jobs.some((job) => isGateJob(job) && steps(job).some((s) => s.name === DECIDE_STEP && s.conclusion === "success"));
  return decided && !jobs.some(claims);
}

/**
 * Whether nightly triage passes over a completed run: a green try the gate held back. A held-back try that failed
 * anyway is not passed over, because something else in it failed.
 */
export function passedOver(run, jobs) {
  return run.conclusion === "success" && heldBack(jobs);
}

async function runJobs(github, runId, filter) {
  const jobs = [];
  for (let page = 1; page <= 10; page++) {
    const listing = await github.read(`actions/runs/${runId}/jobs?filter=${filter}&per_page=100&page=${page}`);
    if (!Array.isArray(listing?.jobs)) throw new Error(`the jobs of run ${runId} are not in GitHub's shape`);
    jobs.push(...listing.jobs);
    if (listing.jobs.length < 100 || jobs.length >= (listing.total_count ?? 0)) return jobs;
  }
  throw new Error(`run ${runId} has more than 1000 jobs`);
}

// A rerun keeps its run's creation time, so a run from an earlier night can be deciding now: later nights' runs are
// left out of the listing as well as earlier ones. GitHub's range includes both ends.
async function scheduledRunsOf(github, workflow, night) {
  const range = `${night.start}..${iso(Date.parse(night.end) - 1000)}`;
  const listing = await github.read(`actions/workflows/${workflow}/runs?event=schedule&created=${encodeURIComponent(range)}&per_page=100`);
  if (!Array.isArray(listing?.workflow_runs)) throw new Error(`the scheduled runs of ${workflow} are not in GitHub's shape`);
  return listing.workflow_runs;
}

/**
 * Decides whether this run does the night's work. `github.read(path)` reads the repository's REST API. Only a scheduled
 * run is a try; any other event runs. Returns { run, night, reason }.
 */
export async function decide({ github, runId, attempt, event, options }) {
  if (event !== "schedule") return { run: true, night: "", reason: `A ${event} run is not a nightly try, so it runs.` };
  const own = await github.read(`actions/runs/${runId}`);
  if (own?.id !== runId || typeof own.created_at !== "string") throw new Error(`GitHub's reading of run ${runId} is not in the expected shape`);
  const night = nightOf(own.created_at, options);
  const since = `the night that began ${night.start} (${options.at} ${options.timeZone})`;

  // A rerun of the run that claimed the night runs again: runner recovery and a person's rerun both mean that.
  const ownJobs = await runJobs(github, own.id, "all");
  if (ownJobs.some((job) => Number(job.run_attempt) < attempt && claims(job))) {
    return { run: true, night: night.start, reason: `An earlier attempt of run ${own.id} claimed ${since}, so this attempt runs it again.` };
  }
  for (const other of await scheduledRunsOf(github, own.workflow_id, night)) {
    if (other.id === own.id) continue;
    if (didNightWork(await runJobs(github, other.id, "all"))) {
      return { run: false, night: night.start, reason: `Run ${other.id} already does the work of ${since}, so this try ends here.` };
    }
  }
  if (options.after) {
    let running = null;
    for (const previous of await scheduledRunsOf(github, options.after, night)) {
      if (!didNightWork(await runJobs(github, previous.id, "all"))) continue;
      if (previous.status === "completed") {
        return { run: true, night: night.start, reason: `No run has claimed ${since} and run ${previous.id} of ${options.after} has completed, so this try runs it.` };
      }
      running = previous;
    }
    return {
      run: false, night: night.start,
      reason: running
        ? `Run ${running.id} of ${options.after} has not completed yet, so a later try runs the work of ${since}.`
        : `${options.after} has not run for ${since} yet, so a later try runs its work.`,
    };
  }
  return { run: true, night: night.start, reason: `No run has claimed ${since}, so this try runs it.` };
}

/** Reads a completed run for nightly triage. Returns { passedOver, reason }. */
export async function triageCheck({ github, runId }) {
  const run = await github.read(`actions/runs/${runId}`);
  if (run?.id !== runId) throw new Error(`GitHub's reading of run ${runId} is not in the expected shape`);
  const skip = passedOver(run, await runJobs(github, runId, "latest"));
  return {
    passedOver: skip,
    reason: skip
      ? `Run ${runId} is a nightly try whose gate left the night's work to another run, so nothing is triaged.`
      : `Run ${runId} is not a held-back nightly try, so it is triaged.`,
  };
}

const line = (text) => String(text).replace(/[\r\n]+/gu, " ");

async function main(argv, env) {
  const github = githubClient({ repository: env.GITHUB_REPOSITORY, apiUrl: env.GITHUB_API_URL, token: env.GH_TOKEN });
  if (argv[0] === "--passed-over") {
    const runId = Number(argv[1]);
    if (!Number.isSafeInteger(runId) || runId < 1) throw new Error(`--passed-over needs a workflow run id, not "${argv[1] ?? ""}"`);
    const result = await triageCheck({ github, runId });
    console.log(line(result.reason));
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `passed_over=${result.passedOver}\nreason=${line(result.reason)}\n`);
    return;
  }
  const options = gateOptions({ at: env.GATE_AT, timeZone: env.GATE_TIMEZONE, after: env.GATE_AFTER });
  const result = await decide({
    github, runId: Number(env.GITHUB_RUN_ID), attempt: Number(env.GITHUB_RUN_ATTEMPT || 1), event: env.GITHUB_EVENT_NAME, options,
  });
  console.log(`::notice title=Nightly gate::${line(result.reason)}`);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `run=${result.run}\nnight=${result.night}\nreason=${line(result.reason)}\n`);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `Nightly gate: ${line(result.reason)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    await main(process.argv.slice(2), process.env);
  } catch (error) {
    console.error(`::error::${String(error.message || error)}`);
    process.exit(1);
  }
}
