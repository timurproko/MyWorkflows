#!/usr/bin/env node
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import {
  assertImplementationOnlyProgress, parseImplementationAcceptanceScenarios, parseImplementationProgress,
} from "./openspec-acceptance-checklist.mjs";
import { archiveFailure, parseImplementation } from "./openspec-archive-policy.mjs";
import { inspectPlainBody } from "./plain-delivery.mjs";
import { checkLocalOpenSpec, checkPullOpenSpec } from "./openspec-preflight.mjs";
import { checkLocalLiveMarkers, checkPullLiveMarkers } from "./live-marker-check.mjs";
import { archiveReaderFromGet } from "./openspec-archive-github.mjs";
import { readAcceptedRepositoryRules, readRulesGit } from "./repository-rules.mjs";
import { inspectSmallBatchBody, isSmallBatchBranch, isSmallBatchPull, requireBatchAncestry } from "./small-batch.mjs";
import { deliveryText } from "./story-description.mjs";

async function checkLocalPublication(body, context) {
  await checkLocalLiveMarkers();
  await checkLocalOpenSpec(body, context);
}
async function checkPullPublication(body, number, context) {
  await checkPullLiveMarkers(number);
  await checkPullOpenSpec(body, number, context);
}

/** Check every Implementation item so `--final` validates the body the author is about to complete. */
function withImplementationChecked(body) {
  let inImplementation = false;
  return deliveryText(body).split("\n").map(line => {
    if (/^##\s/.test(line.replace(/\r$/, ""))) inImplementation = line.replace(/\r$/, "") === "## Implementation";
    return inImplementation ? line.replace(/^- \[ \] /, "- [x] ") : line;
  }).join("\n");
}

/**
 * Apply the trusted promotion body validators to one delivery body. Reasons match the finalization run's `draft-<code>`
 * so a local failure names exactly what would keep the pull request draft. `final` treats every Implementation item as
 * checked, because the check runs before the author ticks the last one.
 */
export function inspectDeliveryBody(body, { final = false, batch = false } = {}) {
  if (batch) return inspectSmallBatchBody(body, { final });
  let complete = false;
  try {
    const implementation = parseImplementation(body);
    if (!implementation) return inspectPlainBody(body, { final });
    if (implementation.version !== 3) throw archiveFailure(`legacy-version-${implementation.version}`);
    const progress = parseImplementationProgress(body);
    if (progress.format !== "checklist") throw archiveFailure("implementation-progress-legacy-draft");
    complete = progress.complete;
    assertImplementationOnlyProgress(progress.items);
    if (complete || final) parseImplementationAcceptanceScenarios(final ? withImplementationChecked(body) : body, 3);
    return { ok: true, complete };
  } catch (error) {
    if (typeof error?.archiveCode !== "string") throw error;
    return { ok: false, complete, reason: `draft-${error.archiveCode}` };
  }
}

export async function main(args = process.argv.slice(2), { readPullBody = defaultReadPullBody,
  checkLocal = checkLocalPublication, checkPull = checkPullPublication, localContext = defaultLocalContext } = {}) {
  const { values } = parseArgs({ args, options: { "body-file": { type: "string" }, pr: { type: "string" }, final: { type: "boolean" } } });
  if (Boolean(values["body-file"]) === Boolean(values.pr)) throw new Error("pass exactly one of --body-file <path> or --pr <number>");
  if (values.pr && !/^[1-9]\d*$/.test(values.pr)) throw new Error("--pr must be a pull request number");
  const final = Boolean(values.final);
  let result = { ok: false, complete: false };
  try {
    const input = values.pr ? await readPullBody(values.pr) : await readFile(values["body-file"], "utf8");
    const body = typeof input === "string" ? input : input.body;
    const context = values.pr ? typeof input === "string" ? {} : input : await localContext();
    result = inspectDeliveryBody(body, { final, batch: context.batch });
    if (!result.ok) return result;
    if (values.pr) await checkPull(body, values.pr, context);
    else await checkLocal(body, context);
    if (context.recheck) await context.recheck({ final });
    return result;
  } catch (error) {
    if (typeof error?.archiveCode !== "string") throw error;
    return { ...result, ok: false, reason: `draft-${error.archiveCode}`, ...(error.archiveDetail ? { detail: error.archiveDetail } : {}) };
  }
}

async function defaultLocalContext() {
  const cwd = process.cwd();
  const branch = (await readRulesGit(cwd, ["branch", "--show-current"])).toString().trimEnd();
  if (!isSmallBatchBranch(branch)) return {};
  const { policy, source } = await readAcceptedRepositoryRules({ cwd });
  if (policy.smallChanges !== "batch" || source.branch === branch) return {};
  const head = (await readRulesGit(cwd, ["rev-parse", "HEAD"])).toString().trimEnd();
  return { batch: true, batchTarget: source.head, recheck: async ({ final }) => {
    if (final) {
      try { await readRulesGit(cwd, ["merge-base", "--is-ancestor", source.head, head]); }
      catch { throw archiveFailure("delivery-target-stale"); }
    }
    const current = (await readRulesGit(cwd, ["rev-parse", "HEAD"])).toString().trimEnd();
    const currentBranch = (await readRulesGit(cwd, ["branch", "--show-current"])).toString().trimEnd();
    const { source: fresh } = await readAcceptedRepositoryRules({ cwd });
    if (current !== head || currentBranch !== branch || fresh.head !== source.head || fresh.branch !== source.branch) throw archiveFailure("event-drift");
  } };
}

const run = promisify(execFile);
async function ghJson(args) {
  const { stdout } = await run("gh", args, { maxBuffer: 8 * 1024 * 1024, timeout: 30_000 });
  return JSON.parse(stdout);
}
async function defaultReadPullBody(number) {
  const { body, headRefName } = await ghJson(["pr", "view", number, "--json", "body,headRefName"]);
  if (!isSmallBatchBranch(headRefName)) return body ?? "";
  const { nameWithOwner, defaultBranchRef } = await ghJson(["repo", "view", "--json", "nameWithOwner,defaultBranchRef"]);
  const branch = defaultBranchRef?.name;
  if (!branch) throw archiveFailure("batch-identity");
  const reader = archiveReaderFromGet(nameWithOwner, path => ghJson(["api", path.replace(/^\//, "")]));
  const route = `${reader.prefix}/pulls/${number}`;
  const pull = await reader.get(route);
  if (pull.number !== Number(number) || pull.head?.ref !== headRefName || (pull.body ?? "") !== (body ?? "")) throw archiveFailure("event-drift");
  if (!await isSmallBatchPull(reader, pull, branch)) return body ?? "";
  return { body: body ?? "", batch: true, recheck: async ({ final }) => {
    if (final && pull.draft) await requireBatchAncestry(reader, pull, branch);
    const current = await reader.get(route);
    if (current.number !== pull.number || current.node_id !== pull.node_id || current.head?.sha !== pull.head.sha
      || current.head?.ref !== pull.head.ref || current.head?.repo?.full_name !== pull.head.repo.full_name
      || current.base?.sha !== pull.base.sha || current.base?.ref !== pull.base.ref || current.base?.repo?.full_name !== pull.base.repo.full_name
      || current.state !== pull.state || current.draft !== pull.draft || current.body !== pull.body) throw archiveFailure("event-drift");
  } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then(result => {
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
  }).catch(error => {
    console.error(`delivery body check failed: ${error.message}`);
    process.exitCode = 2;
  });
}
