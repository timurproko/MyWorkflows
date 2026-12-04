import { appendFile, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { captureReadyEvidence, CaptureEvidenceUnavailable } from "./ready-label-capture.mjs";
import { labelApi, createLabelApi } from "./repository-labels.mjs";
import { formatApiError } from "./label-api.mjs";

export async function captureMain(environment = process.env, { api = labelApi, event, report = console.log } = {}) {
  if (environment.DELIVERY_LABELS_ENABLED?.toLowerCase() === "false") return { disposition: "disabled" };
  if (environment.GITHUB_ACTIONS !== "true" || environment.GITHUB_EVENT_NAME !== "pull_request_target"
    || !environment.LABELS_APP_TOKEN || environment.GH_TOKEN !== environment.LABELS_APP_TOKEN) throw new Error("trusted App capture required");
  if (!event) {
    try { event = JSON.parse(await readFile(environment.GITHUB_EVENT_PATH, "utf8")); }
    catch { throw new Error("capture event file unreadable or invalid JSON"); }
  }
  const defaultApi = api === labelApi;
  if (defaultApi && !environment.READINESS_READ_TOKEN) throw new Error("capture requires its separate evidence credential");
  const readApi = defaultApi ? createLabelApi({ token: environment.READINESS_READ_TOKEN, credentialRole: "readiness-evidence", report }) : api;
  if (defaultApi) api = createLabelApi({ token: environment.GH_TOKEN, credentialRole: "delivery-app", report });
  const result = await captureReadyEvidence({ repository: environment.GITHUB_REPOSITORY, number: Number(environment.READINESS_PR_NUMBER),
    event, botLogin: `${environment.LABELS_APP_SLUG}[bot]`, sourceId: Number(environment.GITHUB_RUN_ID), api, readApi });
  report(`Managed readiness source evidence: ${result.disposition}.`);
  return result;
}
export async function captureCommand(environment = process.env, { report = console.log,
  output = async value => { if (environment.GITHUB_OUTPUT) await appendFile(environment.GITHUB_OUTPUT, value); }, ...options } = {}) {
  try {
    const result = await captureMain(environment, { ...options, report });
    // Only successful source capture permits normal readiness evaluation.
    await output("ok=true\n");
    return result;
  } catch (error) {
    if (!(error instanceof CaptureEvidenceUnavailable)) throw error;
    report(`::notice::Readiness evidence capture unavailable; ${error.message}; source evidence was not discarded as superseded.`);
    // Route only cleanup through the existing serialized writer. Never emit ok:
    // unavailable source facts cannot authorize normal readiness evaluation.
    await output("cleanup=true\n");
    return { disposition: "capture-unavailable", reason: error.message };
  }
}

export function captureFailureNotice(error) {
  const known = new Set(["trusted App capture required", "capture requires its separate evidence credential", "invalid capture identity",
    "capture event file unreadable or invalid JSON", "App evidence write failed"]);
  const cause = formatApiError(error) || (known.has(error?.message) ? error.message : "unexpected capture failure (untrusted diagnostic withheld)");
  return `::warning::Readiness evidence capture failed; ${cause}; source evidence was not discarded as superseded.`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { await captureCommand(); }
  catch (error) { console.error(captureFailureNotice(error)); process.exitCode = 1; }
}
