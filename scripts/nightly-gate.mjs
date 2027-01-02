#!/usr/bin/env node
// Nightly gate: a workflow that asks GitHub for several scheduled tries a night runs its night's work in exactly one of
// them. A night begins at `at` in `timezone`; the first try created in it claims it, and every other try of that night
// ends green with nothing run. A try that GitHub creates after the night's window still claims the night while no try
// has, so a night without a run in the window still gets one. With `after`, a try also waits until that workflow's run
// of the same night has completed. With `after_success`, either its completion event or a scheduled try can claim
// the night, but only after a successful regression, and the gate returns the commit it tested.
//
//   node nightly-gate.mjs                  writes run (true | false), night, reason and tested_sha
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
export function gateOptions({ at, timeZone, after = "", afterSuccess = false }) {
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
  if (afterSuccess && !workflow) throw new Error("after_success requires after to name the upstream workflow file");
  return { at: time, hour: Number(match[1]), minute: Number(match[2]), timeZone: zone, after: workflow, afterSuccess };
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
export const claims = (job) => isGateJob(job) && steps(job).some((s) => s.name === CLAIM_STEP && s.conclusion === "success");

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
async function* runsOf(github, workflow, night, event) {
  const range = `${night.start}..${iso(Date.parse(night.end) - 1000)}`;
  const path = `actions/workflows/${workflow}/runs?event=${event}&created=${encodeURIComponent(range)}&per_page=100`;
  for (let page = 1; page <= 10; page++) {
    const listing = await github.read(`${path}&page=${page}`);
    if (!Array.isArray(listing?.workflow_runs)) throw new Error(`the ${event} runs of ${workflow} are not in GitHub's shape`);
    yield* listing.workflow_runs;
    if (listing.workflow_runs.length < 100 || page * 100 >= listing.total_count) return;
  }
  throw new Error(`workflow ${workflow} has more than 1000 ${event} runs in the night of ${night.start}`);
}

async function decideAfterSuccess({
  github, own, event, options, night, since, parentAction, parentRunId, parentAttempt, defaultBranch, repositoryId,
}) {
  const hold = (reason) => ({ run: false, night: night.start, reason });
  if (!defaultBranch || !Number.isSafeInteger(repositoryId) || repositoryId < 1) {
    throw new Error("after_success needs the repository id and default branch");
  }
  const eligible = async (parent) => {
    if (parent?.path !== `.github/workflows/${options.after}` || parent.event !== "schedule"
      || parent.status !== "completed" || parent.conclusion !== "success" || parent.head_branch !== defaultBranch
      || parent.head_repository?.id !== repositoryId || !/^[0-9a-f]{40}$/u.test(parent.head_sha)
      || nightOf(parent.created_at, options).start !== night.start) return false;
    // A rerun of failed jobs can reuse jobs from earlier attempts. A green gate alone isn't a regression.
    const jobs = await runJobs(github, parent.id, "all");
    return didNightWork(jobs) && jobs.some((job) => !isGateJob(job) && job.conclusion === "success");
  };

  let parent;
  if (event === "workflow_run") {
    if (parentAction !== "completed") return hold(`A workflow_run ${parentAction} event does not complete ${options.after}.`);
    if (!Number.isSafeInteger(parentRunId) || parentRunId < 1 || !Number.isSafeInteger(parentAttempt) || parentAttempt < 1) {
      throw new Error("after_success needs the completed workflow_run's id and attempt");
    }
    const completed = await github.read(`actions/runs/${parentRunId}`);
    if (completed?.id === parentRunId && completed.run_attempt === parentAttempt && await eligible(completed)) parent = completed;
  } else {
    for await (const candidate of runsOf(github, options.after, night, "schedule")) {
      if (await eligible(candidate)) {
        parent = candidate;
        break;
      }
    }
  }
  if (!parent) return hold(`No eligible successful run of ${options.after} was found for ${since}, so this try ends here.`);

  for (const trigger of ["schedule", "workflow_run"]) {
    for await (const contender of runsOf(github, own.workflow_id, night, trigger)) {
      if ((await runJobs(github, contender.id, "all")).some(claims)) {
        return hold(`Run ${contender.id} already does the work of ${since}, so this try ends here.`);
      }
    }
  }
  return {
    run: true, night: night.start, testedSha: parent.head_sha,
    reason: `Run ${parent.id} of ${options.after} passed and no run has claimed ${since}, so this try runs it.`,
  };
}

/**
 * Decides whether this run does the night's work. `github.read(path)` reads the repository's REST API.
 * Returns { run, night, reason, testedSha? }; only a successful dependent claim has a testedSha.
 */
export async function decide({
  github, runId, attempt, event, options, parentAction, parentRunId, parentAttempt, defaultBranch, repositoryId,
}) {
  if (event !== "schedule" && !(options.afterSuccess && event === "workflow_run")) {
    return { run: true, night: "", reason: `A ${event} run is not a nightly try, so it runs.` };
  }
  const own = await github.read(`actions/runs/${runId}`);
  if (own?.id !== runId || typeof own.created_at !== "string") throw new Error(`GitHub's reading of run ${runId} is not in the expected shape`);
  const night = nightOf(own.created_at, options);
  const since = `the night that began ${night.start} (${options.at} ${options.timeZone})`;
  if (options.afterSuccess) {
    return decideAfterSuccess({
      github, own, event, options, night, since, parentAction, parentRunId, parentAttempt, defaultBranch, repositoryId,
    });
  }

  // A rerun of the run that claimed the night runs again: runner recovery and a person's rerun both mean that.
  const ownJobs = await runJobs(github, own.id, "all");
  if (ownJobs.some((job) => Number(job.run_attempt) < attempt && claims(job))) {
    return { run: true, night: night.start, reason: `An earlier attempt of run ${own.id} claimed ${since}, so this attempt runs it again.` };
  }
  for await (const other of runsOf(github, own.workflow_id, night, "schedule")) {
    if (other.id === own.id) continue;
    if (didNightWork(await runJobs(github, other.id, "all"))) {
      return { run: false, night: night.start, reason: `Run ${other.id} already does the work of ${since}, so this try ends here.` };
    }
  }
  if (options.after) {
    let running = null;
    for await (const previous of runsOf(github, options.after, night, "schedule")) {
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
  const options = gateOptions({
    at: env.GATE_AT, timeZone: env.GATE_TIMEZONE, after: env.GATE_AFTER, afterSuccess: env.GATE_AFTER_SUCCESS === "true",
  });
  const result = await decide({
    github, runId: Number(env.GITHUB_RUN_ID), attempt: Number(env.GITHUB_RUN_ATTEMPT || 1), event: env.GITHUB_EVENT_NAME, options,
    parentAction: env.GATE_PARENT_ACTION, parentRunId: Number(env.GATE_PARENT_RUN_ID), parentAttempt: Number(env.GATE_PARENT_ATTEMPT),
    defaultBranch: env.GATE_DEFAULT_BRANCH, repositoryId: Number(env.GITHUB_REPOSITORY_ID),
  });
  console.log(`::notice title=Nightly gate::${line(result.reason)}`);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `run=${result.run}\nnight=${result.night}\nreason=${line(result.reason)}\ntested_sha=${result.testedSha ?? ""}\n`);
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
