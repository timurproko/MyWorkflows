import { labelApi, validateRepository } from "./repository-labels.mjs";
import { SHA } from "./ready-label-policy.mjs";

export const READY_EVENTS = ["pull_request_target", "pull_request_review", "check_run", "check_suite", "status", "workflow_run"];
export const READY_PR_ACTIONS = ["labeled", "unlabeled", "synchronize", "edited", "converted_to_draft", "ready_for_review", "reopened", "closed", "opened"];

/** Read-only discovery. Never trust a check event's possibly empty PR association array. */
export async function readinessCandidates({ repository, eventName, event, api = labelApi, enabled, includeChangedHeads = false }) {
  if (enabled?.toLowerCase() === "false") return [];
  validateRepository(repository);
  if (!READY_EVENTS.includes(eventName) || event.repository?.full_name !== repository) throw new Error("untrusted readiness event");
  // Legacy expanded callers remain accepted, but these transitions add no new
  // decision input beyond check_run/status and workflow in_progress/completed.
  if (eventName === "check_suite" || eventName === "workflow_run" && event.action === "requested") return [];
  if (["pull_request_target", "pull_request_review"].includes(eventName)) {
    if (eventName === "pull_request_target" && !READY_PR_ACTIONS.includes(event.action)
      || eventName === "pull_request_review" && !["submitted", "dismissed"].includes(event.action)) return [];
    const pull = event.pull_request;
    if (!Number.isSafeInteger(pull?.number) || pull.number < 1 || pull.base?.repo?.full_name !== repository
      || !SHA.test(pull.head?.sha ?? "")) throw new Error("invalid readiness event PR");
    return [pull.number];
  }
  let sha;
  if (eventName === "workflow_run") {
    const run = event.workflow_run;
    // Explicit caller workflow names exclude our own completions at subscription
    // time. Defence in depth for a caller that accidentally subscribes too broadly.
    if (/\/(?:self-)?review-labels\.ya?ml(?:@|$)/.test(run?.path ?? "")) return [];
    if (!["in_progress", "completed"].includes(event.action) || run?.head_repository?.full_name !== repository) return [];
    sha = run.head_sha;
  } else if (eventName === "status") sha = event.sha;
  else sha = event[eventName]?.head_sha;
  if (!SHA.test(sha ?? "")) throw new Error("invalid readiness check head");
  const numbers = new Set();
  for (let page = 1; page <= 30; page++) {
    const pulls = await api("GET", `repos/${repository}/commits/${sha}/pulls?per_page=100&page=${page}`);
    if (!Array.isArray(pulls) || pulls.length > 100) throw new Error("invalid check PR listing");
    for (const pull of pulls) {
      if (!Number.isSafeInteger(pull.number) || !SHA.test(pull.head?.sha ?? "") || pull.base?.repo?.full_name !== repository) throw new Error("invalid check PR identity");
      if ((includeChangedHeads || pull.state === "open" && pull.head.sha === sha) && pull.head.repo?.full_name === repository) numbers.add(pull.number);
    }
    if (pulls.length < 100) {
      if (numbers.size > 256) throw new Error("readiness matrix limit");
      return [...numbers].sort((a, b) => a - b);
    }
  }
  throw new Error("check PR pagination limit");
}
