import { appendFile, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readinessCandidates } from "./ready-label-events.mjs";
import { loadBaseLabels, labelNames, createLabelApi } from "./repository-labels.mjs";
import { roleNames } from "./ready-label-policy.mjs";
import { formatApiError } from "./label-api.mjs";

/** Capture records evidence a review label can later be judged against, so it runs only when one is asked for.
 * A push with no Review/Build/Approved label assigned needs no record: any such label added afterwards has a later
 * event time than the push, and the evaluator compares only a label event against pushes that came after it.
 */
export async function captureWanted(event) {
  const manifest = await loadBaseLabels();
  if (event.action === "labeled") return roleNames(manifest, "review-approved").includes(event.label?.name);
  if (event.action !== "synchronize") return false;
  const review = ["under-review", "review-changes-needed", "review-approved"].flatMap(role => roleNames(manifest, role));
  return (event.pull_request?.labels ?? []).some(label => review.includes(label?.name));
}

export async function discoverReadyLabels(environment = process.env) {
  if (environment.GITHUB_ACTIONS !== "true") throw new Error("trusted readiness discovery required");
  const event = JSON.parse(await readFile(environment.GITHUB_EVENT_PATH, "utf8"));
  const numbers = await readinessCandidates({ repository: environment.GITHUB_REPOSITORY,
    eventName: environment.GITHUB_EVENT_NAME, event, enabled: environment.DELIVERY_LABELS_ENABLED,
    api: createLabelApi({ token: environment.GH_TOKEN, credentialRole: "readiness-evidence" }) });
  const capture = numbers.length > 0 && environment.GITHUB_EVENT_NAME === "pull_request_target" && await captureWanted(event);
  if (environment.GITHUB_OUTPUT) await appendFile(environment.GITHUB_OUTPUT, `numbers=${JSON.stringify(numbers)}\ncapture=${capture}\n`);
  return numbers;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  discoverReadyLabels().catch(error => {
    console.error(`::warning::Readiness discovery failed${formatApiError(error) ? `; ${formatApiError(error)}` : ""}; check event identity and read access. Required checks are unchanged.`);
    process.exitCode = 1;
  });
}
