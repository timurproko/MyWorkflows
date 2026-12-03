import { SHA } from "./ready-label-policy.mjs";

/** Exclude only this executing advisory job, not all jobs with an advisory name.
 * Runtime run/attempt/job identity, reusable-workflow provenance, the Actions job's
 * exact check URL, suite, head and GitHub Actions App must all agree.
 */
export async function evaluatorCheckId({ repository, number, runs, get, runtime }) {
  const { runId, attempt, job } = runtime ?? {};
  if (!Number.isSafeInteger(runId) || runId < 1 || !Number.isSafeInteger(attempt) || attempt < 1) return null;
  const names = {
    readiness: { workflow: "delivery.yml", suffix: " / Recompute merge readiness (advisory)" },
    "review-label-reconciliation": { workflow: "review-labels.yml", suffix: ` / Reconcile managed review labels (advisory) (${number})` },
  };
  const identity = names[job];
  if (!identity) return null;
  const run = await get(`/actions/runs/${runId}`);
  if (run.id !== runId || run.run_attempt !== attempt || run.repository?.full_name !== repository
    || !run.referenced_workflows?.some(ref => ref.path?.startsWith(`timurproko/MyWorkflows/.github/workflows/${identity.workflow}@`) && SHA.test(ref.sha ?? ""))) return null;
  const jobs = [];
  for (let page = 1; page <= 30; page++) {
    const result = await get(`/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100&page=${page}`);
    if (!Array.isArray(result?.jobs) || result.jobs.length > 100) return null;
    jobs.push(...result.jobs);
    if (result.jobs.length < 100) {
      if (Number.isSafeInteger(result.total_count) && result.total_count > jobs.length) return null;
      break;
    }
    if (page === 30) return null;
  }
  const matches = jobs.filter(value => value.run_id === runId && value.run_attempt === attempt && value.status === "in_progress"
    && value.name?.endsWith(identity.suffix));
  if (matches.length !== 1) return null;
  const current = matches[0];
  const prefix = `https://api.github.com/repos/${repository}/check-runs/`;
  if (!current.check_run_url?.startsWith(prefix)) return null;
  const id = Number(current.check_run_url.slice(prefix.length));
  const check = runs.find(value => value.id === id);
  if (!Number.isSafeInteger(id) || id < 1 || !check || check.status !== "in_progress" || check.name !== current.name
    || check.head_sha !== current.head_sha || check.app?.id !== 15368 || check.app?.slug !== "github-actions"
    || !Number.isSafeInteger(run.check_suite_id) || check.check_suite?.id !== run.check_suite_id) return null;
  return id;
}
