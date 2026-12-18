import { labelApi, loadBaseLabels, validateRepository } from "./repository-labels.mjs";
import { cleanupClosedReviewLabels, managedReviewNames } from "./review-label-cleanup.mjs";
import { archiveReaderFromGet } from "./openspec-archive-github.mjs";
import { checkDelivery } from "./delivery-check.mjs";
import { inspectPlainBody } from "./plain-delivery.mjs";
import { parseImplementation } from "./openspec-archive-policy.mjs";
import { parseImplementationProgress } from "./openspec-acceptance-checklist.mjs";
import { readinessProtection } from "./ready-label-protection.mjs";
export { readinessProtection } from "./ready-label-protection.mjs";
import { proveCleanMerge } from "./ready-label-git.mjs";
import { evaluatorCheckId } from "./ready-label-self-check.mjs";
import { successfulCiCheckId } from "./ready-label-ci-check.mjs";
import { SHA, coveredApproval, later, allHeadChecksResult, roleNames, selectApproval, reviewBlockers, validOrder, hasUnreconciledReviewAssignment } from "./ready-label-policy.mjs";
import { captureReadyEvidence, evidenceRecords, PUSH_RECORD } from "./ready-label-capture.mjs";
import { setTimeout as sleep } from "node:timers/promises";
import { githubMergeReadiness } from "./ready-label-merge-state.mjs";
import { formatApiError } from "./label-api.mjs";
import { cleanupUnavailableReady } from "./ready-label-cleanup.mjs";

export async function deliverable(reader, pull) {
  let progress;
  try { progress = parseImplementationProgress(pull.body ?? ""); }
  catch (error) {
    // A body without an Implementation checklist (such as a story description) is incomplete delivery, not a crash.
    if (error?.archiveCode) return false;
    throw error;
  }
  if (progress.format !== "checklist" || !progress.complete) return false;
  if (!parseImplementation(pull.body ?? "")) {
    const body = inspectPlainBody(pull.body ?? "");
    if (!body.ok || !body.complete) return false;
  }
  return (await checkDelivery({ reader, number: pull.number, expectedHead: pull.head.sha })).outcome === "pass";
}

/** Retry changed snapshots, never a stale desired label. The final wake-up cannot
 * silently disappear merely because a concurrent write changed its first read. */
export async function reconcileReadyLabel(options) {
  const attempts = 3;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const result = await reconcileOnce(options);
    const changed = ["changed-before-label", "changed-after-label"].includes(result.disposition);
    if (!result.retryable && !(changed && options.retryChanged)) return result;
    if (attempt + 1 === attempts) {
      if (result.retryable) return { ...result, retryable: false, mergeStateUnknown: true, reason: `${result.reason}; UNKNOWN retry budget exhausted` };
      throw new Error("readiness snapshot retry budget exhausted; Ready was not certified");
    }
    await (options.sleep ?? sleep)((result.retryable ? 1000 : 250) * 2 ** attempt);
  }
}

/** A bounded, advisory head/approval/check snapshot. No promotion or check writes. */
async function reconcileOnce({ repository, number, event, api = labelApi, manifest,
  botLogin, appSlug, enabled, runtime, captureEvidence = true, liveState = false, readApi = api, validateDelivery = deliverable, protection = readinessProtection,
  cleanMerge = commit => proveCleanMerge({ repository, commit, token: process.env.READINESS_READ_TOKEN ?? process.env.GH_TOKEN }) }) {
  if (enabled?.toLowerCase() === "false") return { disposition: "disabled" };
  validateRepository(repository);
  if (!Number.isSafeInteger(number) || number < 1 || !/^[a-zA-Z0-9-]+\[bot\]$/.test(botLogin ?? "")) throw new Error("invalid readiness identity");
  manifest ??= await loadBaseLabels();
  if (!manifest.labels["merge-ready"]) return { disposition: "legacy-palette" };
  const prefix = `repos/${repository}`, issue = `/issues/${number}`;
  const readEvidence = async (method, path, body) => {
    try { return await (body === undefined ? readApi(method, path) : readApi(method, path, body)); }
    catch (error) {
      if (error.status !== 403) throw error;
      // A refused evidence read is not failed product CI. Keep its exact trusted
      // route, never the API body/credential-bearing subprocess error.
      const request = formatApiError(error) || `${method} ${path} (HTTP 403)`;
      throw Object.assign(new Error(`readiness evidence unavailable: ${request}; no Ready certification`),
        { code: "READINESS_READ_UNAVAILABLE", status: 403, request: error.request });
    }
  };
  const readGet = path => readEvidence("GET", path);
  const get = path => readGet(`${prefix}${path}`);
  async function pages(path, field, reader = get) {
    const items = [];
    for (let page = 1; page <= 30; page++) {
      const value = await reader(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
      const batch = field ? value?.[field] : value;
      if (!Array.isArray(batch) || batch.length > 100) throw new Error("invalid readiness pagination");
      items.push(...batch);
      if (batch.length < 100) {
        if (field && Number.isSafeInteger(value.total_count) && value.total_count > items.length) throw new Error("incomplete readiness listing");
        return items;
      }
    }
    throw new Error("readiness pagination limit");
  }
  function identity(pull) {
    if (pull.number !== number || pull.base?.repo?.full_name !== repository || !SHA.test(pull.head?.sha ?? "")
      || !["open", "closed"].includes(pull.state)) throw new Error("readiness PR identity changed");
    return pull;
  }
  const currentPull = async () => identity(await get(`/pulls/${number}`));
  const assignments = async (reader = get) => {
    const values = await pages(`${issue}/labels`, undefined, reader);
    if (values.some(label => typeof label.name !== "string")) throw new Error("invalid readiness labels");
    return values.map(label => label.name);
  };
  async function remove(name, beforeRetry) {
    try { await api("DELETE", `${prefix}${issue}/labels/${encodeURIComponent(name)}`, undefined, { beforeRetry }); }
    catch (error) {
      if (error.status !== 404) throw error;
      await currentPull();
      if ((await assignments()).includes(name)) throw error;
    }
  }
  const dropReady = (reader = readEvidence) => cleanupUnavailableReady({ repository, number, api, readApi: reader, manifest });
  const permissions = new Map();
  async function authorized(actor) {
    if (permissions.has(actor)) return permissions.get(actor);
    if (!/^[a-zA-Z0-9-]+(?:\[bot\])?$/.test(actor ?? "")) return false;
    const value = await get(`/collaborators/${encodeURIComponent(actor)}/permission`);
    const ok = ["admin", "maintain", "write"].includes(value.permission);
    permissions.set(actor, ok); return ok;
  }
  async function evidence() {
    const events = await pages(`${issue}/events`);
    const reviews = await pages(`/pulls/${number}/reviews`);
    const comments = await pages(`${issue}/comments`);
    const records = evidenceRecords(comments, { repository, number, botLogin });
    const pushes = evidenceRecords(comments, { repository, number, botLogin, marker: PUSH_RECORD });
    const allowedRecords = [];
    for (const record of records) if (await authorized(record.actor)) allowedRecords.push(record);
    const allowedReviews = [];
    for (const review of reviews) if (review.state !== "PENDING" && await authorized(review.user?.login)) allowedReviews.push(review);
    // Prior-lifecycle evidence must not resurrect on reopen, even at the same SHA.
    const reopened = events.filter(value => value.event === "reopened");
    const approval = selectApproval({ records: allowedRecords, reviews: allowedReviews, events, manifest, botLogin });
    const { changesRequested } = reviewBlockers({ events, reviews: allowedReviews, manifest, botLogin });
    const nativeVerdict = allowedReviews.filter(review => ["APPROVED", "CHANGES_REQUESTED"].includes(review.state)
      && SHA.test(review.commit_id ?? "") && validOrder(review)).sort(later).at(-1);
    return { events, pushes, recordedIds: records.map(record => record.id), changesRequested, nativeVerdict, approval: approval && !reopened.some(value => !validOrder(value) || Date.parse(value.created_at) >= Date.parse(approval.at)) ? approval : null };
  }
  async function snapshot() {
    const pull = await currentPull();
    if (pull.state === "closed" || pull.merged === true) return { pull, stage: null, reason: "closed" };
    const assigned = await assignments(), proof = await evidence();
    if (hasUnreconciledReviewAssignment({ assigned, events: proof.events, manifest })) {
      return { pull, stage: null, deferred: "label-history", reason: "awaiting consistent current Review/Build assignment history; no resolving verdict inferred", proof };
    }
    const latestStage = proof.events.filter(value => value.event === "labeled" && validOrder(value) && value.actor?.login !== botLogin
      && [...roleNames(manifest, "under-review"), ...roleNames(manifest, "review-changes-needed"), ...roleNames(manifest, "review-approved")].includes(value.label?.name)).sort(later).at(-1);
    // Push evidence invalidates an uncaptured approval, not an active review.
    // A still-assigned Review requires a verdict or explicit abandonment; green
    // CI and new work cannot silently complete somebody's in-progress review.
    const pushes = [...proof.pushes, ...(!liveState && event?.action === "synchronize" ? [{ head: event.pull_request?.head?.sha, at: event.pull_request?.updated_at }] : [])];
    const pushedAfterReview = latestStage && pushes.some(push => push.head === pull.head.sha
      && Number.isFinite(Date.parse(push.at)) && Date.parse(latestStage.created_at) < Date.parse(push.at));
    if (assigned.some(name => roleNames(manifest, "under-review").includes(name))
      && (!latestStage || roleNames(manifest, "under-review").includes(latestStage.label.name)
        && (!proof.nativeVerdict || Date.parse(latestStage.created_at) >= Date.parse(proof.nativeVerdict.submitted_at))
        && (!proof.approval || (proof.approval.kind === "review"
          ? Date.parse(latestStage.created_at) >= Date.parse(proof.approval.at)
          : later(latestStage, proof.approval) >= 0)))) {
      return { pull, stage: "under-review", reason: "review in progress", proof };
    }
    if (proof.changesRequested) return { pull, stage: "review-changes-needed", reason: "outstanding changes requested", proof };
    const covered = proof.approval && await coveredApproval({ pull, approvedHead: proof.approval.head, get, pages, appSlug, proveCleanMerge: cleanMerge });
    // A competing queued event cannot bind a fresh label to a head. Preserve the
    // external assignment, without certifying it, until its immutable webhook is
    // captured. Track that source event independently of an older selected
    // approval, which can remain recorded after an uncovered human push.
    // An actual later push still invalidates it; never backfill history.
    const pendingCapture = !pushedAfterReview && latestStage
      && roleNames(manifest, "review-approved").includes(latestStage.label.name)
      && assigned.some(name => roleNames(manifest, "review-approved").includes(name))
      && !proof.recordedIds.includes(latestStage.id)
      && !proof.events.some(value => value.event === "reopened" && Date.parse(value.created_at) >= Date.parse(latestStage.created_at))
      && await authorized(latestStage.actor?.login);
    const approvalOnly = reason => pendingCapture && !covered
      ? { pull, stage: null, deferred: true, reason: "awaiting immutable approval webhook capture; no head inferred", proof }
      : { pull, stage: covered ? "review-approved" : "review-changes-needed",
        reason: `${reason}${proof.approval && !covered ? "; approval does not cover current head (unproven delivery descendant)" : ""}`, proof };
    if (pull.draft) return approvalOnly("draft pull request");
    if (pull.head?.repo?.full_name !== repository) return approvalOnly("fork head");
    const rules = await protection({ repository, get: path => readApi("GET", path.replace(/^\//, "")), readApi });
    if (rules.status === "unknown" || rules.unknown?.length) return approvalOnly(`protection unknown: ${rules.unknown?.join("; ") || "discovery incomplete"}`);
    if (rules.branch !== pull.base.ref) return approvalOnly(`non-default target ${JSON.stringify(pull.base.ref)}; default is ${JSON.stringify(rules.branch)}`);
    const requirements = [...rules.requiredChecks];
    let readinessReason;
    if (requirements.length) {
      const ci = await githubMergeReadiness({ repository, number, head: pull.head.sha, base: pull.base.ref, readApi: readEvidence, get });
      if (!ci.green) return { ...approvalOnly(ci.reason), ...(ci.retryable ? { retryable: true } : {}) };
      readinessReason = ci.reason;
    } else {
      // GitHub CLEAN is a weak signal with positively zero required contexts.
      // Retain #59 exactly here, never use it as a competing protected policy.
      if (pull.mergeable === false) return approvalOnly("merge conflict");
      const runs = await pages(`/commits/${pull.head.sha}/check-runs?filter=all`, "check_runs");
      const statuses = await pages(`/commits/${pull.head.sha}/statuses`);
      if (runs.some(run => run.head_sha !== pull.head.sha)) return approvalOnly("check evidence head differs from current head");
      const ci = allHeadChecksResult(runs, statuses, await evaluatorCheckId({ repository, number, runs, get, runtime }),
        await successfulCiCheckId({ repository, head: pull.head.sha, runs, get, runtime }));
      if (!ci.green) return approvalOnly(ci.blockers.join("; "));
      readinessReason = "latest head checks/statuses satisfied and verified non-evaluator CI successful";
    }
    const reader = archiveReaderFromGet(repository, path => readGet(path.replace(/^\//, "")));
    if (!await validateDelivery(reader, pull)) return approvalOnly("incomplete delivery");
    return { pull, stage: "merge-ready", reason: `complete delivery; ${readinessReason}`, proof };
  }
  // Ignore timestamps and label arrays changed by our own writes, not head/body/review facts.
  const fingerprint = value => JSON.stringify({ stage: value.stage, reason: value.reason,
    approval: value.proof?.approval, changesRequested: value.proof?.changesRequested, nativeVerdict: value.proof?.nativeVerdict, pull: value.pull && {
      number: value.pull.number, node_id: value.pull.node_id, state: value.pull.state, merged: value.pull.merged,
      draft: value.pull.draft, body: value.pull.body, head: value.pull.head, base: value.pull.base, mergeable: value.pull.mergeable,
    } });
  try {
    const pull = await currentPull();
    if (pull.state === "closed" || pull.merged === true) return cleanupClosedReviewLabels({ repository, number, api, manifest, apply: true });
    if (["synchronize", "converted_to_draft", "dismissed"].includes(event?.action)
      || event?.workflow_run && event.action !== "completed"
      || event?.check_run && event.check_run.status !== "completed"
      || event?.state && event.state !== "success") await dropReady();
    if (captureEvidence && event?.action === "labeled") await captureReadyEvidence({ repository, number, event, botLogin, api, readApi, manifest });
    const desired = await snapshot();
    if (desired.deferred) {
      await dropReady();
      return { disposition: desired.deferred === "label-history" ? "awaiting-label-history" : "awaiting-approval-capture", reason: desired.reason };
    }
    if (!desired.stage) return cleanupClosedReviewLabels({ repository, number, api, manifest, apply: true });
    // Bound a final coherent read, including all review/check/body facts. No sleep/poll.
    const confirmed = await snapshot();
    if (fingerprint(desired) !== fingerprint(confirmed)) { await dropReady(); return { disposition: "changed-before-label" }; }
    const wanted = manifest.labels[desired.stage], name = wanted.name;
    // Adding an unknown issue label can implicitly create a definition on GitHub.
    // Definition migration belongs to base sync, never to the assignment writer.
    const definition = await get(`/labels/${encodeURIComponent(name)}`);
    if (definition?.name !== name || definition.color?.toLowerCase() !== wanted.color.toLowerCase()) {
      throw new Error("managed definition awaits base-label synchronization");
    }
    // A replacement must exist before any old stage is removed. Own App writes
    // do not change review evidence; temporary overlap is safer than no stage.
    if (!(await assignments()).includes(name)) await api("POST", `${prefix}${issue}/labels`, { labels: [name] }, {
      beforeRetry: async () => fingerprint(await snapshot()) === fingerprint(confirmed),
    });
    const final = await snapshot();
    if (fingerprint(final) !== fingerprint(confirmed)) { await dropReady(); return { disposition: "changed-after-label" }; }
    for (const assigned of (await assignments()).filter(value => managedReviewNames(manifest).includes(value) && value !== name)) {
      if (!(await assignments()).includes(name) || fingerprint(await snapshot()) !== fingerprint(final)) {
        await dropReady(); return { disposition: "changed-before-label" };
      }
      await remove(assigned, async () => (await assignments()).includes(name) && fingerprint(await snapshot()) === fingerprint(final));
    }
    const after = await snapshot();
    if (after.stage !== final.stage || final.stage === "merge-ready" && fingerprint(after) !== fingerprint(final)) {
      await dropReady(); return { disposition: "changed-after-label" };
    }
    return { disposition: desired.stage, reason: desired.reason, head: desired.pull.head.sha, ...(desired.retryable ? { retryable: true } : {}) };
  } catch (error) {
    if (error.code === "READINESS_READ_UNAVAILABLE") {
      // Cleanup-only assignment reads with the writer are not certification
      // evidence. Never retry a forbidden evidence read using write credentials.
      await dropReady(api);
      return { disposition: "readiness-unavailable", reason: error.message };
    }
    await dropReady();
    throw error;
  }
}
