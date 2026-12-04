import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { captureReadyEvidence } from "./ready-label-capture.mjs";
import { labelApi, createLabelApi } from "./repository-labels.mjs";
import { formatApiError } from "./label-api.mjs";

export async function captureMain(environment = process.env, { api = labelApi, event, report = console.log } = {}) {
  if (environment.DELIVERY_LABELS_ENABLED?.toLowerCase() === "false") return { disposition: "disabled" };
  if (environment.GITHUB_ACTIONS !== "true" || environment.GITHUB_EVENT_NAME !== "pull_request_target"
    || !environment.LABELS_APP_TOKEN || environment.GH_TOKEN !== environment.LABELS_APP_TOKEN) throw new Error("trusted App capture required");
  event ??= JSON.parse(await readFile(environment.GITHUB_EVENT_PATH, "utf8"));
  const defaultApi = api === labelApi;
  if (defaultApi && !environment.READINESS_READ_TOKEN) throw new Error("capture requires its separate evidence credential");
  const readApi = defaultApi ? createLabelApi({ token: environment.READINESS_READ_TOKEN, credentialRole: "readiness-evidence", report }) : api;
  if (defaultApi) api = createLabelApi({ token: environment.GH_TOKEN, credentialRole: "delivery-app", report });
  const result = await captureReadyEvidence({ repository: environment.GITHUB_REPOSITORY, number: Number(environment.READINESS_PR_NUMBER),
    event, botLogin: `${environment.LABELS_APP_SLUG}[bot]`, sourceId: Number(environment.GITHUB_RUN_ID), api, readApi });
  report(`Managed readiness source evidence: ${result.disposition}.`);
  return result;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { await captureMain(); }
  catch (error) { console.error(`::warning::Readiness evidence capture failed${error.status ? ` (HTTP ${error.status})` : ""}${formatApiError(error) ? `; ${formatApiError(error)}` : ""}; source evidence was not discarded as superseded.`); process.exitCode = 1; }
}
