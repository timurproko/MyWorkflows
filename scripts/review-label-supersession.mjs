import { appendFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createLabelApi, formatApiError } from "./label-api.mjs";

const JOB = "Reconcile managed review labels (advisory)";
// Unfinished workflow-run states; a pending job in a concurrency queue keeps its run unfinished.
const OPEN_RUNS = ["queued", "in_progress", "waiting", "pending", "requested"];
const MAX_RUNS = 50;

/**
 * The reconciliation group admits one running job per PR, so while this job runs every other unfinished
 * reconciliation job for the same PR is queued behind it and will read fresh state later. Return one of them.
 */
export function supersedingJob(jobs, { runId, pr }) {
  const suffix = `${JOB} (${pr})`;
  return jobs.find(job => String(job?.run_id) !== String(runId) && job?.status !== "completed"
    && typeof job?.name === "string" && (job.name === suffix || job.name.endsWith(` / ${suffix}`))) ?? null;
}

/** Read-only: never writes, never retries; any failure returns null so the caller evaluates normally. */
export async function findSupersedingJob({ api, repository, runId, pr, report = console.log }) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? "") || !/^\d+$/.test(String(runId ?? "")) || !/^\d+$/.test(String(pr ?? ""))) return null;
  try {
    const own = await api("GET", `repos/${repository}/actions/runs/${runId}`);
    if (!Number.isInteger(own?.workflow_id)) return null;
    const runs = new Map();
    for (const status of OPEN_RUNS) {
      const page = await api("GET", `repos/${repository}/actions/workflows/${own.workflow_id}/runs?status=${status}&per_page=100`);
      for (const run of page?.workflow_runs ?? []) if (String(run.id) !== String(runId)) runs.set(run.id, run);
    }
    for (const run of [...runs.values()].slice(0, MAX_RUNS)) {
      const page = await api("GET", `repos/${repository}/actions/runs/${run.id}/jobs?per_page=100`);
      const job = supersedingJob((page?.jobs ?? []).map(job => ({ ...job, run_id: job.run_id ?? run.id })), { runId, pr });
      if (job) return job;
    }
    return null;
  } catch (error) {
    report(`::notice::Could not read queued review-label reconciliations; evaluating normally${formatApiError(error) ? `: ${formatApiError(error)}` : ""}.`);
    return null;
  }
}

export async function yieldToQueuedReconciliation(environment = process.env, { api, report = console.log } = {}) {
  const pr = environment.READINESS_PR_NUMBER;
  const job = environment.DELIVERY_LABELS_ENABLED === "false" || !environment.GH_TOKEN && !api ? null
    : await findSupersedingJob({ repository: environment.GITHUB_REPOSITORY, runId: environment.GITHUB_RUN_ID, pr, report,
      api: api ?? createLabelApi({ token: environment.GH_TOKEN, credentialRole: "readiness-evidence", maxRetries: 0, report }) });
  if (job) report(`::notice::Superseded: a newer review-label reconciliation for PR #${pr} is queued (run ${job.run_id}) and will read current state.`);
  if (environment.GITHUB_OUTPUT) await appendFile(environment.GITHUB_OUTPUT, `superseded=${job ? "true" : "false"}\n`);
  return Boolean(job);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  // Advisory: a failure here only means a full evaluation follows.
  yieldToQueuedReconciliation().catch(() => console.log("::notice::Supersession check failed; evaluating normally."));
}
