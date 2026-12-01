#!/usr/bin/env node
import { appendFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { inspectUnassociatedPull } from "./openspec-association-policy.mjs";
import { createArchiveReader } from "./openspec-archive-github.mjs";
import { archiveFailure } from "./openspec-archive-policy.mjs";
import { createArchivePublisher } from "./openspec-archive-publication.mjs";
import { classifyFinalizationCandidate, reconcileFinalization } from "./openspec-finalization-publication.mjs";
import { deliveryStatus, deliverySummary } from "./delivery-status.mjs";

const TRUSTED_EVENTS = ["pull_request_target", "workflow_dispatch"];

/** Print one result and return its reporting status; waiting never changes promotion eligibility. */
export function reportResult(result, log = console.log) {
  log(JSON.stringify(result, null, 2));
  const status = deliveryStatus(result);
  if (status.exitCode) log(`::error title=OpenSpec finalization::${status.message.replaceAll("%", "%25")}`);
  return status.exitCode;
}

export async function main(args = process.argv.slice(2), environment = process.env) {
  const { values } = parseArgs({ args, options: { pr: { type: "string" }, "dry-run": { type: "boolean" } } });
  if (!/^[1-9]\d*$/.test(values.pr ?? "")) throw archiveFailure("implementation-pr");
  const number = Number(values.pr);
  const dryRun = Boolean(values["dry-run"]);
  if (!dryRun && (environment.GITHUB_ACTIONS !== "true" || !TRUSTED_EVENTS.includes(environment.GITHUB_EVENT_NAME))) {
    throw archiveFailure("trusted-workflow-required");
  }
  const deadline = Date.now() + 9 * 60 * 1000;
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  // Security: the calling repository is the governed one; credentials are minted for it alone.
  const repository = environment.GITHUB_REPOSITORY;
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository ?? "")) throw archiveFailure("repository-identity");
  const reader = createArchiveReader({ repository, token: environment.GITHUB_TOKEN ?? environment.GH_TOKEN, deadline });
  let result;
  if (dryRun) {
    const pull = await reader.get(`${reader.prefix}/pulls/${number}`);
    const classified = classifyFinalizationCandidate(pull, repository);
    if (classified.skip === "unassociated") {
      const association = await inspectUnassociatedPull(reader, pull);
      if (association.blocked) throw archiveFailure(association.reason, association.changes.join(","));
    }
    result = classified.skip ? { disposition: "skipped", reason: classified.skip, head: pull.head?.sha ?? null }
      : { disposition: "would-reconcile", head: pull.head.sha, change: classified.implementation.change };
  } else {
    const publisher = await createArchivePublisher({ repository, appId: environment.DELIVERY_BOT_APP_ID,
      privateKey: environment.DELIVERY_BOT_PRIVATE_KEY, deadline });
    try {
      result = await reconcileFinalization({ reader, publisher, number, deadline,
        toolRoot: resolve(root, "node_modules/@fission-ai/openspec") });
    } finally { await publisher.close().catch(() => { /* Security: token expiry remains the final bound. */ }); }
  }
  if (environment.GITHUB_STEP_SUMMARY) {
    await appendFile(environment.GITHUB_STEP_SUMMARY, `## OpenSpec finalization${dryRun ? " audit" : ""}\n${deliverySummary(number, result)}\n`);
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then(value => { process.exitCode = reportResult(value); }).catch(async error => {
    const code = error.archiveCode ?? "internal-error";
    const detail = error.archiveDetail ? `: ${error.archiveDetail}` : "";
    console.error(`OpenSpec finalization blocked: ${code}${detail}`);
    if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `## OpenSpec finalization\n- blocked: \`${code}${detail}\`; nothing was pushed\n`);
    process.exitCode = 1;
  });
}
