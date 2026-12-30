#!/usr/bin/env node
import { appendFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { inspectAgentAttribution } from "./agent-attribution.mjs";
import { inspectCommitAddresses } from "./commit-addresses.mjs";
import { inspectRepositoryInstructions } from "./repository-instructions.mjs";
import { inspectLiveMarkers } from "./live-marker-check.mjs";
import { inspectUnassociatedPull } from "./openspec-association-policy.mjs";
import { createArchiveReader, githubRoute, readFinalization, validateVersion3Candidate } from "./openspec-archive-github.mjs";
import { parseImplementation, SHA } from "./openspec-archive-policy.mjs";
import { deliveryRepairAction, safeStatusText } from "./delivery-status.mjs";
import { inspectSmallBatchBody, isSmallBatchPull, validateSmallBatchScope } from "./small-batch.mjs";
import { createRulesMergeReader, rulesAutoMergeFailure } from "./repository-rules.mjs";

/**
 * The delivery gate a repository requires next to its own tests. It answers one question for the
 * exact pull-request head: is this a deliverable candidate? Repository CI then only runs tests.
 *
 * `pass` means deliverable, `fail` means a blocker the author must act on, and `wait` means trusted
 * automation still has to finalize this head; `wait` fails the check except a marker-free draft (which cannot merge).
 * `superseded` retires only an obsolete event with a notice; it certifies neither the old nor replacement head.
 */
export async function checkDelivery({ reader, number, expectedHead, autoMergeEnabledEvent = false,
  inspectUnassociated = inspectUnassociatedPull, readRecord = readFinalization, validateFinalized = validateVersion3Candidate,
  inspectAttribution = inspectAgentAttribution, inspectAddresses = inspectCommitAddresses, inspectInstructions = inspectRepositoryInstructions,
  inspectMarkers = inspectLiveMarkers }) {
  if (!Number.isSafeInteger(number) || number < 1 || !SHA.test(expectedHead ?? "")) return fail("event-identity");
  const pull = await reader.get(`${reader.prefix}/pulls/${number}`);
  // Invariant: a decision certifies only the head this event named; a newer push receives its own run.
  if (pull?.number !== number) return fail("event-drift");
  if (pull.head?.sha !== expectedHead) return superseded(pull, reader, number, expectedHead) ?? fail("event-drift");
  let result, rulesTouched = false;
  const armedAtStart = Boolean(pull.auto_merge);
  const onRulesTouched = () => {
    rulesTouched = true;
    // The trusted arming event is evidence even if the REST read has not caught up yet.
    if (autoMergeEnabledEvent) throw rulesAutoMergeFailure();
  };
  try { result = await inspect(pull); }
  catch (error) {
    if (typeof error?.archiveCode !== "string") throw error;
    result = error.archiveCode === "repository-rules-merge-pending" ? wait(error.archiveCode, error.archiveDetail)
      : fail(error.archiveCode, error.archiveDetail);
  }
  // Every decision (including a refusal) belongs to one coherent head/body/target snapshot.
  const current = await reader.get(`${reader.prefix}/pulls/${number}`);
  if (current?.number !== number) return fail("event-drift");
  if (current.head?.sha !== expectedHead) return superseded(current, reader, number, expectedHead) ?? fail("event-drift");
  if (current.node_id !== pull.node_id || current.head?.ref !== pull.head?.ref
    || current.head?.repo?.full_name !== pull.head?.repo?.full_name
    || current.base?.repo?.full_name !== pull.base?.repo?.full_name) return fail("event-drift");
  if (rulesTouched && (armedAtStart || current.auto_merge || autoMergeEnabledEvent)) {
    const error = rulesAutoMergeFailure();
    return fail(error.archiveCode, error.archiveDetail);
  }
  if (current.body !== pull.body || current.draft !== pull.draft || current.state !== pull.state
    || current.base?.sha !== pull.base?.sha || current.base?.ref !== pull.base?.ref) return wait("snapshot-changed");
  return result;

  async function inspect(pull) {
    if (pull.state !== "open") {
      // A late arming event still reports the policy violation if GitHub already closed the same PR head.
      if (pull.state === "closed" && autoMergeEnabledEvent) {
        const rules = await inspectInstructions(reader, pull, { rulesOnly: true, onRulesTouched });
        if (rules) return fail("repository-instructions", rules);
      }
      return pass("closed");
    }
    // Local live authority is never publishable, including in an unfinished draft.
    const markers = await inspectMarkers(reader, pull);
    if (markers) return fail("live-marker-committed", markers);
    if (pull.draft) {
      // Validate proposed repo rules even on drafts, without activating anything from the topic head.
      const rules = await inspectInstructions(reader, pull, { rulesOnly: true, onRulesTouched });
      if (rules) return fail("repository-instructions", rules);
      return await inspectBatch(pull) ?? wait("draft");
    }
    // Invariant: attribution is refused before anything else can pass, because a merge makes it permanent.
    const attribution = await inspectAttribution(reader, pull);
    if (attribution) return fail("agent-attribution", attribution);
    // A clone without the pre-push hook is caught here; a squash merge would copy a branch author's address into a
    // Co-authored-by trailer on the default branch.
    const addresses = await inspectAddresses(reader, pull);
    if (addresses) return fail("commit-address", addresses);
    const instructions = await inspectInstructions(reader, pull, { onRulesTouched });
    if (instructions) return fail("repository-instructions", instructions);
    const batch = await inspectBatch(pull);
    if (batch) return batch;

    let implementation;
    try {
      implementation = parseImplementation(pull.body ?? "");
    } catch (error) {
      return fail("malformed-implementation-metadata", codeOf(error));
    }
    if (!implementation) {
      const association = await inspectUnassociated(reader, pull);
      return association.blocked ? fail(association.reason, association.changes?.join(",")) : pass("unlinked");
    }
    if (implementation.version !== 3) return fail("delivery-version", `version ${implementation.version} is no longer delivered`);
    // The validator must not independently fetch a replacement PR/body while certifying this event's head.
    const pinnedReader = { ...reader, get: path => path === `${reader.prefix}/pulls/${number}` ? Promise.resolve(pull) : reader.get(path) };
    // Invariant: the exact head's tree, not the description, says whether the change is finalized.
    if (!(await readRecord(pinnedReader, implementation, expectedHead)).implementation.archive) return wait("awaiting-finalization");
    try {
      await validateFinalized(pinnedReader, number);
    } catch (error) {
      if (typeof error?.archiveCode !== "string") throw error;
      return fail(error.archiveCode, error.archiveDetail);
    }
    return pass("finalized");
  }

  async function inspectBatch(pull) {
    if (!await isSmallBatchPull(reader, pull)) return null;
    const result = inspectSmallBatchBody(pull.body ?? "", { final: !pull.draft });
    if (!result.ok) return fail(result.reason.slice("draft-".length));
    await validateSmallBatchScope(reader, pull, inspectUnassociated);
    if (result.batch === "accumulating") return wait("batch-accumulating");
    return pull.draft ? wait("draft") : pass("unlinked");
  }
}

function superseded(pull, reader, number, expectedHead) {
  // A different head is not a deliverable pass. Only a trustworthy same-repository PR read may retire this event.
  if (pull?.number !== number || !SHA.test(pull.head?.sha ?? "") || pull.head.sha === expectedHead
    || pull.head?.repo?.full_name !== reader.repository || pull.base?.repo?.full_name !== reader.repository
    || !["open", "closed"].includes(pull.state) || typeof pull.draft !== "boolean") return null;
  return { outcome: "superseded", reason: "head-replaced", expectedHead, replacementHead: pull.head.sha };
}

export const deliveryCheckExitCode = result => result.outcome === "pass" || result.outcome === "wait" && ["draft", "batch-accumulating"].includes(result.reason)
  || result.outcome === "superseded"
  && result.reason === "head-replaced" && SHA.test(result.expectedHead ?? "") && SHA.test(result.replacementHead ?? "")
  && result.expectedHead !== result.replacementHead ? 0 : 1;

const pass = reason => ({ outcome: "pass", reason });
const wait = (reason, detail) => ({ outcome: "wait", reason, ...(detail ? { detail } : {}) });
const fail = (reason, detail) => ({ outcome: "fail", reason, ...(detail ? { detail } : {}) });
const codeOf = error => typeof error?.archiveCode === "string" ? error.archiveCode : "metadata-invalid";

const EXPLANATION = {
  draft: "The pull request is still a draft. Only live markers and changed repository policy were checked; this is not deliverability certification. It becomes ready once every Implementation item is ticked.",
  "batch-accumulating": "The draft batch is accumulating small changes. This waiting result does not certify deliverability; the bot can promote after the maintainer requests a seal and Acceptance is added.",
  "awaiting-finalization": "This head still holds the active change. The delivery bot finalizes ready pull requests and pushes the finalized head, which receives its own check.",
  unlinked: "The pull request links no OpenSpec change and adds no active change, so nothing needs finalizing.",
  finalized: "The linked change is archived and its specifications are synchronized at this exact head.",
  closed: "The pull request is no longer open.",
  "head-replaced": "This event's head is no longer the PR tip. Its result certifies neither head; the replacement receives its own required check.",
  "snapshot-changed": "The PR body, draft state or target changed during validation; a coherent snapshot must be rechecked.",
  "live-marker-committed": "A reserved .delivery-live marker was committed. Live authorization belongs only in ignored primary-checkout state, never in a pull request or its introduced history.",
  "repository-rules-merge-pending": "A stable prospective merge could not be verified within the retry window. No policy or head was certified.",
  "repository-instructions": "Keep AGENTS.md identical to the shared template and CLAUDE.md as only @AGENTS.md. Use .delivery/repo.json for declared policies and cataloged project skills, not new or extended native instruction files.",
  "agent-attribution": "A commit, the title or the body names an AI agent as author or co-author. Rewrite those commits under the maintainer identity without the trailer (git rebase, then git push --force-with-lease), so the squash merge cannot copy the agent into the contributors.",
  "commit-address": "A commit authored since the commit address rule began names someone by an address that is not a GitHub no-reply address, as author, committer or in a trailer such as Co-authored-by or Signed-off-by. The named commits and fields say where; the address itself is never shown.",
  "archive-deadline": "The check stopped at its own time limit, before the job limit, because its GitHub reads had not finished. It certifies nothing. The progress lines in the step log show how many reads it made and of which kind: rerun the failed job, and if it stops again, they name the slow reads.",
};

/**
 * The check's own time. The job's five-minute limit also covers checkout, Node setup and the tooling install
 * (4 to 15 s on hosted runners), and a pinned OpenSpec command started just before the deadline may run 30 s more.
 * Ending reads at 3.5 minutes leaves room for all of it, so the check reports a verdict before the runner cancels it.
 */
export const CHECK_BUDGET_MS = 210_000;

/** Counts the check's GitHub reads and logs a progress line once `every` ms have passed since the last one. */
export function readProgress({ log, every = 15_000, now = Date.now }) {
  const started = now();
  const routes = new Map();
  let reads = 0, logged = started;
  const summary = () => {
    const busiest = [...routes].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([route, count]) => `${count} ${route}`).join(", ");
    return `${Math.round((now() - started) / 1000)} s, ${reads} GitHub reads${busiest ? ` (${busiest})` : ""}`;
  };
  return {
    summary,
    onRead(path) {
      reads += 1;
      const route = githubRoute(path).replace(/^\/repos\/:id\/:id\//, "");
      routes.set(route, (routes.get(route) ?? 0) + 1);
      if (now() - logged >= every) {
        logged = now();
        log(`Delivery check progress: ${summary()}`);
      }
    },
  };
}

/**
 * GitHub's prospective merge and the bot's finalization push can lag the event. Re-read bounded, transient evidence
 * without turning a wait into a pass. Missing merge evidence at the retry limit remains a red required check.
 */
export async function settleDelivery(check, { attempts = 9, delayMs = 10_000, sleep = ms => new Promise(done => setTimeout(done, ms)),
  deadline = Infinity, now = Date.now, log = () => {} } = {}) {
  let result = await check();
  for (let attempt = 1; attempt < attempts && (result.outcome === "wait" && ["awaiting-finalization", "snapshot-changed", "repository-rules-merge-pending"].includes(result.reason)
    || result.outcome === "fail" && result.reason === "delivery-target-stale"); attempt += 1) {
    // A retry that starts past the deadline can only stop there, and its verdict would hide this one's reason.
    if (now() + delayMs >= deadline) {
      log(`Delivery check: no time left for attempt ${attempt + 1} of ${attempts}; keeping ${result.outcome} ${result.reason}`);
      break;
    }
    log(`Delivery check: ${result.outcome} ${result.reason}; attempt ${attempt + 1} of ${attempts} in ${delayMs / 1000} s`);
    await sleep(delayMs);
    result = await check();
  }
  return result;
}

/** One Markdown paragraph for the job summary. */
export function describeResult(result) {
  const detail = result.detail ? ` (${safeStatusText(result.detail)})` : "";
  const explanation = EXPLANATION[result.reason] ? `\n\n${EXPLANATION[result.reason]}` : "";
  const repair = deliveryCheckExitCode(result) ? `\n\nRepair: ${deliveryRepairAction(result.reason)}` : "";
  return `Delivery check: **${safeStatusText(result.outcome)}**; reason: \`${safeStatusText(result.reason)}\`${detail}.${explanation}${repair}`;
}

export async function main(environment = process.env, { reader: providedReader, fetchImpl = fetch, check = checkDelivery, settle = {},
  log = console.log, budgetMs = CHECK_BUDGET_MS, progressEvery } = {}) {
  const repository = environment.GITHUB_REPOSITORY ?? "";
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) throw new Error("GITHUB_REPOSITORY is required");
  const deadline = Date.now() + budgetMs;
  const progress = readProgress({ log, every: progressEvery });
  const token = environment.GITHUB_TOKEN ?? environment.GH_TOKEN;
  const reader = providedReader ?? { ...createArchiveReader({ repository, token, fetchImpl, deadline, onRead: progress.onRead }),
    readMergedRules: createRulesMergeReader({ repository, token, deadline }) };
  log(`Delivery check for pull request ${safeStatusText(environment.DELIVERY_PR_NUMBER)} at ${safeStatusText(environment.DELIVERY_EXPECTED_HEAD)}; `
    + `GitHub reads stop after ${Math.round(budgetMs / 1000)} s`);
  let result;
  try {
    result = await settleDelivery(() => check({ reader, number: Number(environment.DELIVERY_PR_NUMBER),
      expectedHead: environment.DELIVERY_EXPECTED_HEAD,
      autoMergeEnabledEvent: environment.GITHUB_EVENT_NAME === "pull_request_target" && environment.DELIVERY_PR_ACTION === "auto_merge_enabled" }),
    { deadline, log, ...settle });
  } catch (error) {
    // A refusal thrown outside the inspection, such as the final re-read hitting the deadline, is still a verdict.
    if (typeof error?.archiveCode !== "string") throw error;
    result = fail(error.archiveCode, error.archiveDetail);
  }
  if (result.outcome === "fail" && result.reason === "archive-deadline") result = fail(result.reason, `Stopped after ${progress.summary()}`);
  log(`Delivery check finished after ${progress.summary()}`);
  return await reportCheckResult(result, environment, log);
}

export async function reportCheckResult(result, environment = process.env, log = console.log) {
  if (environment.GITHUB_STEP_SUMMARY) await appendFile(environment.GITHUB_STEP_SUMMARY, `## Delivery\n\n${describeResult(result)}\n`);
  log(JSON.stringify(result));
  if (deliveryCheckExitCode(result)) {
    const message = `${safeStatusText(result.reason)}: ${deliveryRepairAction(result.reason)}${result.detail ? ` ${safeStatusText(result.detail)}` : ""}`;
    log(`::error title=Delivery::${message.replaceAll("%", "%25")}`);
  } else if (result.outcome === "superseded") {
    log(`::notice title=Delivery superseded::Head ${result.expectedHead} was replaced by ${result.replacementHead}; no deliverable certification from this event.`);
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then(result => { process.exitCode = deliveryCheckExitCode(result); }).catch(async error => {
    process.exitCode = 1;
    await reportCheckResult(fail(typeof error?.archiveCode === "string" ? error.archiveCode : "internal-error", error?.archiveDetail), process.env, console.error);
  });
}
