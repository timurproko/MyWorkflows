import { appendFile, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { labelApi, createLabelApi, syncLabels, validateRepository } from "./repository-labels.mjs";
import { cleanupReviewLabel } from "./review-label-cleanup.mjs";
import { reconcileReviewLabels } from "./review-label-reconciliation.mjs";
import { sweepReviewLabels } from "./review-label-sweep.mjs";
import { reconcileReadyLabel } from "./ready-label.mjs";
import { readinessCandidates, READY_EVENTS } from "./ready-label-events.mjs";
import { formatApiError } from "./label-api.mjs";
import { cleanupUnavailableReady, ReadyCleanupError } from "./ready-label-cleanup.mjs";

// JSON plus Markdown/HTML escaping keeps arbitrary UI names inert in logs and summaries.
const data = value => JSON.stringify(value).replace(/[<>&`*_[\]#!|]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);

export async function runLabelAutomation({ environment = process.env, api = labelApi, report = console.log, event, manifest } = {}) {
  const operation = environment.LABELS_OPERATION ?? "sync";
  const prEvent = ["pull_request", "pull_request_target"].includes(environment.GITHUB_EVENT_NAME);
  if (environment.GITHUB_ACTIONS !== "true" || !["pull_request_target", "workflow_dispatch", "workflow_run"].includes(environment.GITHUB_EVENT_NAME)
    && !(operation === "reconcile" && prEvent) && !(operation === "ready" && READY_EVENTS.includes(environment.GITHUB_EVENT_NAME))) {
    throw new Error("label automation requires a trusted delivery event");
  }
  if (!["sync", "cleanup", "reconcile", "sweep", "ready"].includes(operation) || (operation === "cleanup" && environment.GITHUB_EVENT_NAME !== "pull_request_target")
    || (operation === "reconcile" && !prEvent)
    || (operation === "sweep" && environment.GITHUB_EVENT_NAME !== "workflow_dispatch")) {
    throw new Error("invalid internal label operation for this event");
  }
  const dryRun = environment.GITHUB_EVENT_NAME === "workflow_dispatch" && (
    operation === "sync" && environment.LABELS_DRY_RUN === "true"
    || operation === "sweep" && environment.LABELS_SWEEP_APPLY !== "true");
  // Match Actions' case-insensitive string comparison; do not trim whitespace.
  if (environment.DELIVERY_LABELS_ENABLED?.toLowerCase() === "false" && !dryRun) {
    report("Delivery labels are disabled by explicit DELIVERY_LABELS_ENABLED=false opt-out. Nothing was changed.");
    return { disposition: "disabled" };
  }
  const repository = validateRepository(environment.GITHUB_REPOSITORY);
  if (!dryRun && (!environment.LABELS_APP_TOKEN || environment.GH_TOKEN !== environment.LABELS_APP_TOKEN)) {
    throw new Error("label writes require the separate delivery App token with Pull requests write");
  }
  const defaultApi = api === labelApi;
  if (defaultApi) api = createLabelApi({ token: environment.GH_TOKEN, credentialRole: dryRun ? "readiness-evidence" : "delivery-app", report });
  if (operation === "ready") {
    if (environment.READINESS_CLEANUP_ONLY === "true") {
      const number = Number(environment.READINESS_PR_NUMBER);
      await cleanupUnavailableReady({ repository, number, api, manifest });
      report(`::notice::Readiness source capture unavailable for PR #${number}; guarded stale-Ready cleanup completed; no approval head inferred or Ready certified.`);
      return { disposition: "readiness-unavailable" };
    }
    event ??= JSON.parse(await readFile(environment.GITHUB_EVENT_PATH, "utf8"));
    const botLogin = `${environment.LABELS_APP_SLUG}[bot]`;
    if (["labeled", "unlabeled"].includes(event.action) && event.sender?.login === botLogin && event.pull_request?.state === "open") {
      report("Managed readiness: own label write; no new review evidence.");
      return { disposition: "own-write" };
    }
    if (defaultApi && !environment.READINESS_READ_TOKEN) throw new Error("readiness certification requires its separate evidence credential");
    const readApi = defaultApi ? createLabelApi({ token: environment.READINESS_READ_TOKEN, credentialRole: "readiness-evidence", report }) : api;
    const liveState = environment.READINESS_LIVE_STATE === "true";
    const candidates = await readinessCandidates({ repository, eventName: environment.GITHUB_EVENT_NAME, event, api: readApi, includeChangedHeads: liveState });
    const number = Number(environment.READINESS_PR_NUMBER);
    if (!candidates.includes(number)) throw new Error("readiness PR is not associated with this trusted event head");
    // Do not let preliminary exclusivity erase a veto whose add is still
    // missing from history before readiness gets the chance to defer it.
    if (event.action === "labeled") await reconcileReviewLabels({ repository, event, api, manifest });
    const result = await reconcileReadyLabel({ repository, number, event, api, readApi, manifest,
      botLogin, appSlug: environment.LABELS_APP_SLUG, enabled: environment.DELIVERY_LABELS_ENABLED,
      liveState, captureEvidence: !liveState, retryChanged: true,
      runtime: { runId: Number(environment.GITHUB_RUN_ID), attempt: Number(environment.GITHUB_RUN_ATTEMPT), job: environment.GITHUB_JOB } });
    // Context names and API-derived reasons are untrusted data, never new log lines/commands.
    const reason = result.reason && JSON.stringify(result.reason).slice(1, -1).slice(0, 1800);
    report(`Managed readiness PR #${number}: ${result.disposition}${reason ? ` (${reason})` : ""}.`);
    if (result.disposition === "readiness-unavailable" || result.mergeStateUnknown || result.reason?.startsWith("protection unknown")) {
      report(`::notice::Readiness could not be decided for PR #${number}; Ready was not certified. ${reason?.replace(/%/g, "%25") ?? "Evidence unavailable"}. Product CI and delivery gates are independent.`);
    }
    return result;
  }
  if (operation === "sweep") {
    const result = await sweepReviewLabels({ repository, api, manifest, apply: !dryRun, environment });
    report(`Managed review-label closed-PR sweep (${dryRun ? "report only" : "apply"}): ${result.pulls.length} pull requests inspected.`);
    for (const pull of result.pulls) {
      report(`PR #${pull.number}: ${pull.disposition}${pull.names ? ` ${data(pull.names)}` : ""}.`);
    }
    return result;
  }
  if (operation === "reconcile") {
    event ??= JSON.parse(await readFile(environment.GITHUB_EVENT_PATH, "utf8"));
    const result = await reconcileReviewLabels({ repository, event, api, manifest, enabled: environment.DELIVERY_LABELS_ENABLED });
    report(`Managed review-label open-PR reconciliation: ${result.disposition}.`);
    return result;
  }
  if (operation === "cleanup") {
    event ??= JSON.parse(await readFile(environment.GITHUB_EVENT_PATH, "utf8"));
    const result = await cleanupReviewLabel({ repository, event, api, manifest });
    report(`Managed review-label closed-PR cleanup: ${result.disposition}.`);
    return result;
  }
  const result = await syncLabels({ repository, apply: !dryRun, api, manifest });
  // Names/descriptions from the API are data, not workflow commands or summary markup.
  report(`Base labels ${dryRun ? "report" : "sync"}: ${result.labels.filter(label => label.action === "create").length} create, ${result.labels.filter(label => label.action === "update").length} update, ${result.labels.filter(label => label.action === "rename").length} rename, ${result.preserved.length} unmanaged labels preserved. No labels deleted.`);
  for (const label of result.labels.filter(label => label.action === "rename")) {
    report(`Managed label ${label.key}: ${dryRun ? "planned rename" : "renamed"} ${data(label.previousName)} to ${data(label.name)}.`);
  }
  for (const conflict of result.conflicts ?? []) report(`Managed label ${conflict.key}: retained current and previous definitions ${data(conflict)}; no automatic deletion.`);
  for (const label of result.labels.filter(label => label.action === "reference-drift")) report(`Managed label ${label.key}: reference drift; reconcile UI changes before applying this definition.`);
  return result;
}

export async function automationMain(options = {}) {
  const environment = options.environment ?? process.env;
  const report = options.report ?? (message => console.log(message));
  const messages = [];
  try {
    await runLabelAutomation({ ...options, environment, report: message => { messages.push(message); report(message); } });
    return 0;
  } catch (error) {
    const detail = formatApiError(error) || (error instanceof ReadyCleanupError ? error.message : "");
    const message = `Delivery label automation failed${error.status ? ` (HTTP ${error.status})` : ""}${detail ? `; ${detail}` : ""}${error.archiveCode ? ` [${error.archiveCode}]` : ""}; check trusted inputs, App secrets, repository Pull requests write access and caller Actions/checks/statuses/protection read access. Promotion/finalization are independent. No fallback credential was used for writes.`;
    messages.push(message);
    report(`::warning::${message}`);
    return 1;
  } finally {
    if (environment.GITHUB_STEP_SUMMARY) await appendFile(environment.GITHUB_STEP_SUMMARY, `## Delivery labels\n${messages.map(message => `- ${message}`).join("\n")}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await automationMain();
}
