#!/usr/bin/env node
// Runner recovery: requests a new attempt of a completed workflow run only when every failed or cancelled job (apart
// from ignored downstream gates) is one GitHub never gave a hosted runner. Anything else, or any evidence it cannot
// read, leaves the run alone so the caller's triage sees the failure.
//
//   RECOVERY_RUN_ID, RECOVERY_RERUN (all | failed), RECOVERY_MAX_ATTEMPT (default 3), RECOVERY_IGNORE_JOBS (one
//   pattern per line), GH_READ_TOKEN (Actions read; Checks read on a private repository), GH_RERUN_TOKEN (Actions
//   write), GITHUB_REPOSITORY, GITHUB_OUTPUT  node runner-recovery.mjs
//   Writes requested (true | false), attempt and reason to GITHUB_OUTPUT.
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// GitHub's own failure annotation on a job that no hosted runner ever picked up; such a job is cancelled with no steps.
export const ALLOCATION_ANNOTATION = /^The job was not acquired by Runner of type hosted even after multiple attempts\.?$/u;
const FAILED = new Set(["failure", "cancelled", "timed_out", "action_required", "startup_failure", "stale"]);
const PASSED = new Set(["success", "skipped", "neutral"]);
const LEVELS = new Set(["notice", "warning", "failure"]);
// GitHub reruns a run at most 50 times.
const MAX_ATTEMPT_LIMIT = 50;
export const BACKOFF_STEP_MS = 30_000;

export class GitHubError extends Error {
  constructor(status, message) {
    super(status ? `HTTP ${status}${message ? `: ${message}` : ""}` : message);
    this.status = status;
  }
}

/** Patterns, one per line, where `*` matches any text; blank lines are dropped. */
export function jobPatterns(text = "") {
  const escape = (part) => part.replace(/[.+?^${}()|[\]\\]/gu, "\\$&");
  return String(text).split(/\r?\n/u).map((line) => line.trim()).filter(Boolean)
    .map((line) => new RegExp(`^${line.split("*").map(escape).join(".*")}$`, "u"));
}

/** A pattern matches a job's whole name or, for a job of a called workflow (`<caller job> / <job>`), the part after the last ` / `. */
export function isIgnoredJob(name, patterns) {
  const cut = name.lastIndexOf(" / ");
  const own = cut === -1 ? null : name.slice(cut + 3);
  return patterns.some((pattern) => pattern.test(name) || (own !== null && pattern.test(own)));
}

/** Validates the caller's inputs; throws on a configuration error. */
export function recoveryOptions({ runId, rerun = "all", maxAttempt = "3", ignoreJobs = "" }) {
  const id = String(runId ?? "").trim();
  if (!/^[1-9]\d*$/u.test(id) || !Number.isSafeInteger(Number(id))) throw new Error(`run_id must be a workflow run id, not "${id}"`);
  const mode = String(rerun ?? "").trim() || "all";
  if (mode !== "all" && mode !== "failed") throw new Error(`rerun must be all or failed, not "${mode}"`);
  const ceiling = String(maxAttempt ?? "").trim() || "3";
  if (!/^\d+$/u.test(ceiling) || Number(ceiling) < 1 || Number(ceiling) > MAX_ATTEMPT_LIMIT) {
    throw new Error(`max_attempt must be a whole number from 1 to ${MAX_ATTEMPT_LIMIT}, not "${ceiling}"`);
  }
  return { runId: Number(id), rerun: mode, maxAttempt: Number(ceiling), ignore: jobPatterns(ignoreJobs) };
}

/** The wait before requesting attempt `next`: 30 s before attempt two, 60 s before attempt three. */
export const backoffMs = (next) => BACKOFF_STEP_MS * (next - 1);

const names = (jobs) => {
  const list = jobs.map((job) => job.name);
  return list.length > 3 ? `${list.slice(0, 3).join(", ")} and ${list.length - 3} more` : list.join(", ");
};
const ENDED = { failure: "failed", cancelled: "was cancelled", timed_out: "timed out" };
const parseJson = (text) => {
  try { return JSON.parse(text); } catch { return null; }
};
const firstLine = (text) => {
  const line = String(text).split(/\r?\n/u)[0].trim();
  return line.length > 120 ? `${line.slice(0, 117)}...` : line;
};

async function readAllJobs(github, run) {
  const jobs = [];
  for (let page = 1; page <= 20; page++) {
    const listing = await github.read(`actions/runs/${run.id}/jobs?filter=latest&per_page=100&page=${page}`);
    if (!Array.isArray(listing?.jobs) || !Number.isSafeInteger(listing.total_count)) throw new GitHubError(0, "the job list is not in GitHub's shape");
    jobs.push(...listing.jobs);
    if (jobs.length >= listing.total_count || listing.jobs.length === 0) {
      if (jobs.length !== listing.total_count) throw new GitHubError(0, `GitHub listed ${jobs.length} of ${listing.total_count} jobs`);
      return jobs;
    }
  }
  throw new GitHubError(0, "the job list has more than 20 pages");
}

async function readAnnotations(github, job) {
  const annotations = [];
  for (let page = 1; page <= 10; page++) {
    const list = await github.read(`check-runs/${job.id}/annotations?per_page=100&page=${page}`);
    if (!Array.isArray(list) || list.some((a) => !a || !LEVELS.has(a.annotation_level) || typeof a.message !== "string")) {
      throw new GitHubError(0, "the annotations are not in GitHub's shape");
    }
    annotations.push(...list);
    if (list.length < 100) return annotations;
  }
  throw new GitHubError(0, "more than 1000 annotations");
}

/**
 * Whether every failed or cancelled job that is not ignored never got a hosted runner: completed, an explicit empty
 * steps list, and only GitHub's allocation annotation at failure level. Returns { unallocated } or { blocker }.
 */
export async function assessJobs({ github, run, jobs, ignore }) {
  for (const job of jobs) {
    if (!Number.isSafeInteger(job?.id) || job.id < 1 || typeof job.name !== "string") {
      return { blocker: `GitHub listed a job of run ${run.id} without an id or name, so nothing was rerun.` };
    }
    if (job.status !== "completed" || !(FAILED.has(job.conclusion) || PASSED.has(job.conclusion))) {
      return { blocker: `${job.name} is ${job.status ?? "in no state"} with conclusion ${job.conclusion ?? "none"}, which is not a known finished job, so nothing was rerun.` };
    }
  }
  const failed = jobs.filter((job) => FAILED.has(job.conclusion));
  const considered = failed.filter((job) => !isIgnoredJob(job.name, ignore));
  if (!considered.length) {
    return { blocker: failed.length
      ? `Only ignored jobs failed (${names(failed)}), so nothing was rerun.`
      : `No job of run ${run.id} failed or was cancelled, so nothing was rerun.` };
  }
  for (const job of considered) {
    // An absent steps field says nothing; only GitHub's explicit empty list shows the job never started.
    if (!Array.isArray(job.steps)) return { blocker: `GitHub did not list the steps of ${job.name}, so nothing was rerun.` };
    if (job.steps.length) {
      return { blocker: `${job.name} ${ENDED[job.conclusion] ?? `ended ${job.conclusion}`} after running steps, so it is not a runner allocation failure and nothing was rerun.` };
    }
  }
  for (const job of considered) {
    let annotations;
    try { annotations = await readAnnotations(github, job); }
    catch (error) { return { blocker: `The annotations of ${job.name} could not be read (${error.message}), so nothing was rerun.` }; }
    const failures = annotations.filter((a) => a.annotation_level === "failure");
    if (!failures.length) return { blocker: `${job.name} ran no steps but carries no failure annotation from GitHub, so nothing was rerun.` };
    const other = failures.find((a) => !ALLOCATION_ANNOTATION.test(a.message.trim()));
    if (other) return { blocker: `${job.name} ran no steps but GitHub reported "${firstLine(other.message)}", so nothing was rerun.` };
  }
  return { unallocated: considered };
}

function validRun(run, runId) {
  return run && run.id === runId && Number.isSafeInteger(run.run_attempt) && run.run_attempt >= 1 && typeof run.status === "string";
}

/**
 * Decides and, when every failure is a runner allocation failure below the attempt ceiling, requests the next attempt.
 * `github` is { read(path), rerun(path) } relative to the repository; `wait(ms)` sleeps.
 * Returns { requested, attempt, reason, warning }: `requested` is also true when another attempt had already started,
 * because that attempt's completion triggers the caller's triage again.
 */
export async function recoverRun({ github, runId, rerun, maxAttempt, ignore, wait }) {
  const skip = (reason, warning = false) => ({ requested: false, attempt: "", reason, warning });
  const observe = (attempt, running) => ({
    requested: true, attempt, warning: false,
    reason: `Attempt ${attempt} of run ${runId} ${running ? "is still running" : "has already started"}, so nothing was requested and that attempt decides what happens next.`,
  });
  let run;
  try { run = await github.read(`actions/runs/${runId}`); }
  catch (error) { return skip(`Run ${runId} could not be read (${error.message}), so nothing was rerun.`, true); }
  if (!validRun(run, runId)) return skip(`GitHub's reading of run ${runId} is not in the expected shape, so nothing was rerun.`, true);
  if (run.status !== "completed") return observe(run.run_attempt, true);
  if (!["failure", "cancelled", "timed_out"].includes(run.conclusion)) {
    return skip(`Run ${runId} concluded ${run.conclusion ?? "without a conclusion"} at attempt ${run.run_attempt}, so there is nothing to rerun.`);
  }

  let jobs;
  try { jobs = await readAllJobs(github, run); }
  catch (error) { return skip(`The jobs of run ${runId} could not be read (${error.message}), so nothing was rerun.`, true); }
  const newer = jobs.find((job) => Number.isSafeInteger(job?.run_attempt) && job.run_attempt > run.run_attempt);
  if (newer) return observe(newer.run_attempt, false);

  const { unallocated, blocker } = await assessJobs({ github, run, jobs, ignore });
  if (blocker) return skip(blocker);
  const next = run.run_attempt + 1;
  if (next > maxAttempt) {
    return skip(`GitHub never gave a hosted runner to ${names(unallocated)}, but attempt ${run.run_attempt} of run ${runId} is the last of ${maxAttempt}, so nothing was rerun.`);
  }

  const delay = backoffMs(next);
  await wait(delay);
  // Someone, or another triage, may have started the next attempt during the wait; a second request would start a third.
  let fresh;
  try { fresh = await github.read(`actions/runs/${runId}`); }
  catch (error) { return skip(`Run ${runId} could not be read again before the rerun (${error.message}), so nothing was rerun.`, true); }
  if (!validRun(fresh, runId)) return skip(`GitHub's second reading of run ${runId} is not in the expected shape, so nothing was rerun.`, true);
  if (fresh.run_attempt !== run.run_attempt || fresh.status !== "completed") return observe(fresh.run_attempt, fresh.status !== "completed");

  const path = rerun === "all" ? `actions/runs/${runId}/rerun` : `actions/runs/${runId}/rerun-failed-jobs`;
  try {
    await github.rerun(path);
  } catch (error) {
    // A request that timed out may still have been accepted.
    const after = await github.read(`actions/runs/${runId}`).catch(() => null);
    if (validRun(after, runId) && after.run_attempt > run.run_attempt) return observe(after.run_attempt, after.status !== "completed");
    const hint = error.status === 403 || error.status === 404 ? "; the token needs Actions write" : "";
    return skip(`GitHub did not accept the rerun of run ${runId} (${error.message}), so nothing was rerun${hint}.`, true);
  }
  return {
    requested: true, attempt: next, warning: false,
    reason: `Requested attempt ${next} of run ${runId} (${rerun === "all" ? "all jobs" : "failed jobs"}) after ${delay / 1000} s because GitHub never gave a hosted runner to ${names(unallocated)}.`,
  };
}

/** REST client for one repository: reads with the read token, the rerun request with the rerun token. */
export function githubClient({ repository, apiUrl = "https://api.github.com", readToken, rerunToken, request = fetch }) {
  if (!/^[\w.-]+\/[\w.-]+$/u.test(repository ?? "")) throw new Error("GITHUB_REPOSITORY must be owner/name");
  if (!readToken || !rerunToken) throw new Error("GH_READ_TOKEN and GH_RERUN_TOKEN are required");
  const base = String(apiUrl).replace(/\/+$/u, "");
  const call = async (method, path, token) => {
    let response;
    try {
      response = await request(`${base}/repos/${repository}/${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      throw new GitHubError(0, `request failed: ${error.message}`);
    }
    const text = await response.text();
    if (!response.ok) {
      throw new GitHubError(response.status, firstLine(parseJson(text)?.message ?? ""));
    }
    return text ? JSON.parse(text) : null;
  };
  return { read: (path) => call("GET", path, readToken), rerun: (path) => call("POST", path, rerunToken) };
}

async function main(env) {
  const options = recoveryOptions({
    runId: env.RECOVERY_RUN_ID, rerun: env.RECOVERY_RERUN, maxAttempt: env.RECOVERY_MAX_ATTEMPT, ignoreJobs: env.RECOVERY_IGNORE_JOBS,
  });
  const github = githubClient({
    repository: env.GITHUB_REPOSITORY, apiUrl: env.GITHUB_API_URL, readToken: env.GH_READ_TOKEN, rerunToken: env.GH_RERUN_TOKEN,
  });
  const wait = (ms) => {
    if (ms) console.log(`Waiting ${ms / 1000} s before the rerun request.`);
    return new Promise((resolve) => setTimeout(resolve, ms));
  };
  const result = await recoverRun({ github, ...options, wait });
  const reason = result.reason.replace(/[\r\n]+/gu, " ");
  console.log(`${result.warning ? "::warning::" : result.requested ? "::notice::" : ""}${reason}`);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `requested=${result.requested}\nattempt=${result.attempt}\nreason=${reason}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    await main(process.env);
  } catch (error) {
    console.error(`::error::${String(error.message || error)}`);
    process.exit(1);
  }
}
