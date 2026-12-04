import { appendFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { labelApi, validateRepository } from "./repository-labels.mjs";

const events = new Set(["pull_request_target", "pull_request_review", "workflow_run", "check_run", "check_suite", "status"]);
const paths = new Set([".github/workflows/review-labels.yml", ".github/workflows/self-review-labels.yml", ".github/workflows/delivery.yml", ".github/workflows/self-delivery.yml"]);
const pending = new Set(["queued", "waiting", "pending"]);
const suffixes = (number, run) => [` / Reconcile managed review labels (advisory) (${number})`,
  ...(run.pull_requests?.some(pull => pull.number === number) ? [" / Recompute merge readiness (advisory)", " / Clear the closed pull request's managed review labels"] : [])];
const reference = run => run.referenced_workflows?.some(ref => /^timurproko\/MyWorkflows\/\.github\/workflows\/(?:review-labels|delivery)\.yml@/.test(ref.path ?? "") && /^[a-f0-9]{40}$/.test(ref.sha ?? ""));

/** Logical single-pending coalescing, with SUCCESS rather than cancelled checks.
 * Keep the shared FIFO as a write mutex, but retire obsolete wake-ups before
 * setup/npm/token minting. Only a proven newer nonterminal same-PR writer can
 * take responsibility; terminal/failed/unknown runs never suppress the last wake.
 * Immutable capture has already finished. No event's desired stage is replayed.
 */
export async function coalesceReadyLabels({ repository, number, runId, api = labelApi }) {
  validateRepository(repository);
  if (![number, runId].every(value => Number.isSafeInteger(value) && value > 0)) throw new Error("invalid coalescing identity");
  // Bounded discovery is an optimization, not authority to assume absent work.
  // Older callers without Actions read safely take the normal evaluation path.
  let inspected = 0;
  for (let page = 1; page <= 3; page++) {
    const result = await api("GET", `repos/${repository}/actions/runs?per_page=100&page=${page}`);
    if (!Array.isArray(result?.workflow_runs) || result.workflow_runs.length > 100) throw new Error("invalid coalescing listing");
    const candidates = result.workflow_runs.filter(run => Number.isSafeInteger(run.id) && run.id > runId && !run.conclusion
      && ["in_progress", ...pending].includes(run.status) && run.repository?.full_name === repository
      && events.has(run.event) && paths.has(run.path?.split("@")[0]) && reference(run)).sort((a, b) => b.id - a.id);
    for (const run of candidates) {
      if (++inspected > 12) return { disposition: "evaluate" };
      if (!Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1) continue;
      for (let jobPage = 1; jobPage <= 3; jobPage++) {
        const value = await api("GET", `repos/${repository}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100&page=${jobPage}`);
        if (!Array.isArray(value?.jobs) || value.jobs.length > 100) throw new Error("invalid coalescing jobs");
        if (value.jobs.some(job => job.run_id === run.id && job.run_attempt === run.run_attempt && pending.has(job.status)
          && suffixes(number, run).some(suffix => job.name?.endsWith(suffix)))) {
          return { disposition: "superseded", by: run.id };
        }
        if (value.jobs.length < 100) break;
      }
    }
    if (result.workflow_runs.length < 100) break;
  }
  return { disposition: "evaluate" };
}

export async function coalescingMain(environment = process.env, { api = labelApi, report = console.log } = {}) {
  let result;
  try {
    if (environment.DELIVERY_LABELS_ENABLED?.toLowerCase() === "false") result = { disposition: "disabled" };
    else {
      if (environment.GITHUB_ACTIONS !== "true") throw new Error("trusted coalescing required");
      result = await coalesceReadyLabels({ repository: environment.GITHUB_REPOSITORY, number: Number(environment.READINESS_PR_NUMBER), runId: Number(environment.GITHUB_RUN_ID), api });
    }
  } catch (error) {
    // Fail open only for this read-only optimization, never certification.
    report(`::notice::Coalescing unavailable${error.status ? ` (HTTP ${error.status})` : ""}; evaluating current state instead.`);
    result = { disposition: "evaluate" };
  }
  report(`Managed readiness wake-up: ${result.disposition}${result.by ? ` by run ${result.by}` : ""}.`);
  if (environment.GITHUB_OUTPUT) await appendFile(environment.GITHUB_OUTPUT, `evaluate=${result.disposition === "evaluate"}\n`);
  return result;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await coalescingMain();
