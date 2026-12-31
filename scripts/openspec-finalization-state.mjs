#!/usr/bin/env node
// What the openspec-finalization action runs on a pull request event.
// Environment: GITHUB_EVENT_PATH, GITHUB_REPOSITORY, GITHUB_API_URL, GH_TOKEN, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY.
import { appendFile, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createArchiveReader, readFinalization } from "./openspec-archive-github.mjs";
import { archiveFailure, parseImplementation, SHA } from "./openspec-archive-policy.mjs";
import { deliveryRepairAction, safeStatusText } from "./delivery-status.mjs";

/**
 * Whether the OpenSpec change a pull request description links is finalized at `head`, by the Delivery check's rule:
 * the Automation block names the change, and the head's tree, never the description, says whether it is finalized.
 */
export async function finalizationState({ reader, body, head }) {
  if (!SHA.test(head ?? "")) throw archiveFailure("event-identity");
  let link;
  try { link = parseImplementation(body ?? ""); }
  catch (error) { throw archiveFailure("malformed-implementation-metadata", codeOf(error)); }
  if (!link) return { linked: false, change: "", finalized: false, head };
  if (link.version !== 3) throw archiveFailure("delivery-version", `version ${link.version} is no longer delivered`);
  const { implementation } = await readFinalization(reader, link, head);
  return { linked: true, change: implementation.change, finalized: Boolean(implementation.archive), head };
}

const codeOf = error => typeof error?.archiveCode === "string" ? error.archiveCode : "metadata-invalid";

async function pullRequestEvent(path) {
  let event;
  try { event = JSON.parse(await readFile(path, "utf8")); }
  catch { throw archiveFailure("pull-request-event"); }
  if (event?.pull_request === null || typeof event?.pull_request !== "object") throw archiveFailure("pull-request-event");
  return event.pull_request;
}

export function describeState(state) {
  const head = `\`${state.head}\``;
  if (!state.linked) return `The pull request description links no OpenSpec change; nothing waits for finalization at ${head}.`;
  if (state.finalized) return `The linked change \`${state.change}\` is finalized at ${head}: that tree holds its dated archive folder.`;
  return `The linked change \`${state.change}\` is not finalized at ${head}: that tree holds no dated archive folder for it. `
    + "The delivery bot finalizes a ready pull request and pushes the finalized head, which gets its own run.";
}

/** Writes `linked`, `change` and `finalized` for a pull request event, or fails with a printable refusal code. */
export async function main(environment = process.env, { fetchImpl = fetch, log = console.log } = {}) {
  let state;
  try {
    const pull = await pullRequestEvent(environment.GITHUB_EVENT_PATH ?? "");
    const reader = createArchiveReader({ repository: environment.GITHUB_REPOSITORY ?? "", token: environment.GH_TOKEN, fetchImpl,
      apiUrl: environment.GITHUB_API_URL || "https://api.github.com" });
    state = await finalizationState({ reader, body: pull.body, head: pull.head?.sha });
  } catch (error) {
    if (typeof error?.archiveCode !== "string") throw error;
    return await reportFailure(error.archiveCode, error.archiveDetail, environment, log);
  }
  if (environment.GITHUB_OUTPUT) {
    await appendFile(environment.GITHUB_OUTPUT, `linked=${state.linked}\nchange=${state.change}\nfinalized=${state.finalized}\n`);
  }
  if (environment.GITHUB_STEP_SUMMARY) await appendFile(environment.GITHUB_STEP_SUMMARY, `## OpenSpec finalization\n\n${describeState(state)}\n`);
  log(JSON.stringify(state));
  return { outcome: "pass", ...state };
}

const OWN_REPAIRS = new Map([
  ["pull-request-event", "Run this action only on an event whose payload names a pull request, such as pull_request."],
]);

async function reportFailure(code, detail, environment, log) {
  const named = `${safeStatusText(code)}${detail ? ` (${safeStatusText(detail)})` : ""}`;
  const message = `${named}: ${OWN_REPAIRS.get(code) ?? deliveryRepairAction(code)}`;
  if (environment.GITHUB_STEP_SUMMARY) await appendFile(environment.GITHUB_STEP_SUMMARY, `## OpenSpec finalization\n\nRefused: ${message}\n`);
  log(`::error title=OpenSpec finalization::${message.replaceAll("%", "%25")}`);
  return { outcome: "fail", reason: code, ...(detail ? { detail } : {}) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then(result => { process.exitCode = result.outcome === "pass" ? 0 : 1; }).catch(error => {
    process.exitCode = 1;
    console.log(`::error title=OpenSpec finalization::internal-error: ${safeStatusText(error?.message)}`);
  });
}
