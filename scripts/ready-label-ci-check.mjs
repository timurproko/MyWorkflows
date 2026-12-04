import { SHA, latestHeadChecks } from "./ready-label-policy.mjs";

const positiveId = value => Number.isSafeInteger(value) && value > 0;
const workflowPath = /^\.github\/workflows\/[a-zA-Z0-9_.-]+\.ya?ml(?:@[^\s]+)?$/;
const evaluatorPath = /(?:^|\/)\.github\/workflows\/(?:self-)?(?:delivery|review-labels)\.ya?ml(?:@|$)/;

/** A successful check alone cannot prove CI: readiness jobs can succeed too.
 * Prove one latest GitHub Actions success outside the executing run and shared
 * evaluator graphs. Read failures/unknown provenance never supply a witness.
 * Nothing here excludes a check from the fallback's all-checks decision.
 */
export async function successfulCiCheckId({ repository, head, runs, get, runtime }) {
  if (!SHA.test(head ?? "")) return null;
  const checks = (latestHeadChecks(runs) ?? []).filter(check => check.status === "completed" && check.conclusion === "success"
    && check.head_sha === head && check.app?.id === 15368 && check.app?.slug === "github-actions");
  const producers = new Map();
  for (const check of checks) {
    const url = check.details_url ?? check.html_url;
    const prefix = `https://github.com/${repository}/actions/runs/`;
    if (typeof url !== "string" || !url.startsWith(prefix)) continue;
    const match = /^(\d+)\/job\/(\d+)$/.exec(url.slice(prefix.length));
    if (!match) continue;
    const runId = Number(match[1]), jobId = Number(match[2]);
    if (!positiveId(runId) || !positiveId(jobId) || runId === runtime?.runId) continue;
    if (!producers.has(runId)) producers.set(runId, []);
    producers.get(runId).push({ check, jobId });
  }
  // Bound producer reads even for unusually large check graphs. Exhaustion is
  // unknown, not a reason to waive the real-success requirement.
  let unavailable;
  for (const [runId, candidates] of [...producers].slice(0, 30)) {
    try {
      const run = await get(`/actions/runs/${runId}`);
      if (run.id !== runId || !positiveId(run.run_attempt) || run.repository?.full_name !== repository || run.head_sha !== head
        || !positiveId(run.check_suite_id) || !workflowPath.test(run.path ?? "") || evaluatorPath.test(run.path)
        || !Array.isArray(run.referenced_workflows)
        || run.referenced_workflows.some(ref => typeof ref.path !== "string" || !SHA.test(ref.sha ?? "")
          || !/^[^\s]+\/\.github\/workflows\/[^\s@]+\.ya?ml@[^\s]+$/.test(ref.path) || evaluatorPath.test(ref.path))) continue;
      const jobs = [];
      let complete = false;
      for (let page = 1; page <= 30; page++) {
        const result = await get(`/actions/runs/${runId}/attempts/${run.run_attempt}/jobs?per_page=100&page=${page}`);
        if (!Array.isArray(result?.jobs) || result.jobs.length > 100) break;
        jobs.push(...result.jobs);
        if (result.jobs.length < 100) {
          complete = positiveId(result.total_count) && result.total_count === jobs.length;
          break;
        }
      }
      if (!complete) continue;
      for (const { check, jobId } of candidates) {
        const matches = jobs.filter(job => job.id === jobId);
        if (matches.length !== 1) continue;
        const job = matches[0];
        if (job.run_id === runId && job.run_attempt === run.run_attempt && job.head_sha === head
          && job.name === check.name && job.status === "completed" && job.conclusion === "success"
          && job.check_run_url === `https://api.github.com/repos/${repository}/check-runs/${check.id}`
          && check.check_suite?.id === run.check_suite_id) return check.id;
      }
    } catch (error) {
      // A different producer can still prove CI. If none does, preserve the
      // classified denial (including its exact trusted request) for the caller.
      if (error.code === "READINESS_READ_UNAVAILABLE") unavailable ??= error;
    }
  }
  if (unavailable) throw unavailable;
  return null;
}
