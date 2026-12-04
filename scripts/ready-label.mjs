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
import { READY_RECORD, SHA, coveredApproval, later, requiredChecksResult, allHeadChecksResult, roleNames, selectApproval, reviewBlockers, validOrder } from "./ready-label-policy.mjs";

export async function deliverable(reader, pull) {
  const progress = parseImplementationProgress(pull.body ?? "");
  if (progress.format !== "checklist" || !progress.complete) return false;
  if (!parseImplementation(pull.body ?? "")) {
    const body = inspectPlainBody(pull.body ?? "");
    if (!body.ok || !body.complete) return false;
  }
  return (await checkDelivery({ reader, number: pull.number, expectedHead: pull.head.sha })).outcome === "pass";
}

/** A bounded, advisory head/approval/check snapshot. No promotion or check writes. */
export async function reconcileReadyLabel({ repository, number, event, api = labelApi, manifest,
  botLogin, appSlug, enabled, runtime, readApi = api, validateDelivery = deliverable, protection = readinessProtection,
  cleanMerge = commit => proveCleanMerge({ repository, commit, token: process.env.READINESS_READ_TOKEN ?? process.env.GH_TOKEN }) }) {
  if (enabled?.toLowerCase() === "false") return { disposition: "disabled" };
  validateRepository(repository);
  if (!Number.isSafeInteger(number) || number < 1 || !/^[a-zA-Z0-9-]+\[bot\]$/.test(botLogin ?? "")) throw new Error("invalid readiness identity");
  manifest ??= await loadBaseLabels();
  if (!manifest.labels["merge-ready"]) return { disposition: "legacy-palette" };
  const prefix = `repos/${repository}`, issue = `/issues/${number}`;
  const readGet = async path => {
    try { return await readApi("GET", path); }
    catch (error) {
      if (error.status !== 403) throw error;
      // A refused evidence read is not failed product CI. Keep its exact trusted
      // route, never the API body/credential-bearing subprocess error.
      throw Object.assign(new Error(`readiness evidence unavailable: GET ${path} (HTTP 403); no Ready certification`),
        { code: "READINESS_READ_UNAVAILABLE", status: 403 });
    }
  };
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
  async function remove(name) {
    try { await api("DELETE", `${prefix}${issue}/labels/${encodeURIComponent(name)}`); }
    catch (error) {
      if (error.status !== 404) throw error;
      await currentPull();
      if ((await assignments()).includes(name)) throw error;
    }
  }
  async function dropReady(reader = get) {
    for (const name of (await assignments(reader)).filter(name => roleNames(manifest, "merge-ready").includes(name))) await remove(name);
  }
  const permissions = new Map();
  async function authorized(actor) {
    if (permissions.has(actor)) return permissions.get(actor);
    if (!/^[a-zA-Z0-9-]+(?:\[bot\])?$/.test(actor ?? "")) return false;
    const value = await get(`/collaborators/${encodeURIComponent(actor)}/permission`);
    const ok = ["admin", "maintain", "write"].includes(value.permission);
    permissions.set(actor, ok); return ok;
  }
  async function evidence(pull, capture = false) {
    const events = await pages(`${issue}/events`);
    const reviews = await pages(`/pulls/${number}/reviews`);
    const records = (await pages(`${issue}/comments`)).flatMap(comment => {
      if (comment.user?.type !== "Bot" || comment.user.login !== botLogin || !comment.body?.startsWith(READY_RECORD) || !comment.body.endsWith("\n-->")) return [];
      try {
        const record = JSON.parse(comment.body.slice(READY_RECORD.length, -4));
        return record.version === 1 && record.repository === repository && record.number === number && record.kind === "label"
          && SHA.test(record.head ?? "") && validOrder(record) ? [record] : [];
      } catch { return []; }
    });
    if (capture && event?.action === "labeled" && event.sender?.login !== botLogin
      && roleNames(manifest, "review-approved").includes(event.label?.name)) {
      // A labeled webhook has no issue-event id. Demand an unambiguous exact
      // actor/name/timestamp match; never guess from commit or job start times.
      const matches = events.filter(value => value.event === "labeled" && value.label?.name === event.label.name
        && value.actor?.login === event.sender?.login && value.created_at === event.pull_request?.updated_at);
      const head = event.pull_request?.head?.sha;
      if (event.repository?.full_name !== repository || event.pull_request?.number !== number
        || event.pull_request?.base?.repo?.full_name !== repository || !SHA.test(head ?? "")
        || matches.length !== 1 || !validOrder(matches[0]) || !await authorized(event.sender.login)) throw new Error("unproven approval webhook");
      const record = { version: 1, repository, number, kind: "label", id: matches[0].id,
        at: matches[0].created_at, actor: event.sender.login, head };
      if (!records.some(value => value.id === record.id)) {
        // Immutable per-source records make delayed/replayed jobs harmless.
        await api("POST", `${prefix}${issue}/comments`, { body: `${READY_RECORD}${JSON.stringify(record)}\n-->` });
        records.push(record);
      }
    }
    const allowedRecords = [];
    for (const record of records) if (await authorized(record.actor)) allowedRecords.push(record);
    const allowedReviews = [];
    for (const review of reviews) if (review.state !== "PENDING" && await authorized(review.user?.login)) allowedReviews.push(review);
    // Prior-lifecycle evidence must not resurrect on reopen, even at the same SHA.
    const reopened = events.filter(value => value.event === "reopened");
    const approval = selectApproval({ records: allowedRecords, reviews: allowedReviews, events, manifest, botLogin });
    const { changesRequested } = reviewBlockers({ events, reviews: allowedReviews, manifest, botLogin });
    return { events, recordedIds: records.map(record => record.id), changesRequested, approval: approval && !reopened.some(value => !validOrder(value) || Date.parse(value.created_at) >= Date.parse(approval.at)) ? approval : null };
  }
  async function snapshot(capture = false) {
    const pull = await currentPull();
    if (pull.state === "closed" || pull.merged === true) return { pull, stage: null, reason: "closed" };
    const assigned = await assignments(), proof = await evidence(pull, capture);
    const latestStage = proof.events.filter(value => value.event === "labeled" && validOrder(value) && value.actor?.login !== botLogin
      && [...roleNames(manifest, "under-review"), ...roleNames(manifest, "review-changes-needed"), ...roleNames(manifest, "review-approved")].includes(value.label?.name)).sort(later).at(-1);
    // Retire only review history proven older than this current-head push.
    // A delayed synchronize must not erase a later review at the same/newer head.
    const pushedAfterReview = event?.action === "synchronize" && event.pull_request?.head?.sha === pull.head.sha
      && Number.isFinite(Date.parse(event.pull_request.updated_at))
      && latestStage && Date.parse(latestStage.created_at) < Date.parse(event.pull_request.updated_at);
    if (!pushedAfterReview && assigned.some(name => roleNames(manifest, "under-review").includes(name))
      && latestStage && roleNames(manifest, "under-review").includes(latestStage.label.name)
      && (!proof.approval || later(latestStage, proof.approval) >= 0)) {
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
    if (pull.mergeable === false) return approvalOnly("merge conflict");
    const rules = await protection({ repository, get: path => readApi("GET", path.replace(/^\//, "")), readApi });
    if (rules.status === "unknown" || rules.unknown?.length) return approvalOnly(`protection unknown: ${rules.unknown?.join("; ") || "discovery incomplete"}`);
    if (rules.branch !== pull.base.ref) return approvalOnly(`non-default target ${JSON.stringify(pull.base.ref)}; default is ${JSON.stringify(rules.branch)}`);
    const requirements = [...rules.requiredChecks];
    if (event?.workflow_run) {
      const id = event.workflow_run.id;
      if (!Number.isSafeInteger(id) || id < 1) throw new Error("invalid workflow-run identity");
      const run = await get(`/actions/runs/${id}`);
      if (run.head_sha !== pull.head.sha || !["completed", "queued", "in_progress", "waiting", "pending", "requested"].includes(run.status)) {
        return approvalOnly("workflow head or status changed");
      }
      // A requested rerun can precede registration of its new check attempts.
      // Re-read the run, so a delayed pending webhook cannot block completed CI.
      if (run.status !== "completed") return approvalOnly(`event workflow run ${id} pending (${run.status})`);
    }
    const runs = await pages(`/commits/${pull.head.sha}/check-runs?filter=all`, "check_runs");
    const statuses = await pages(`/commits/${pull.head.sha}/statuses`);
    if (runs.some(run => run.head_sha !== pull.head.sha)) return approvalOnly("check evidence head differs from current head");
    const ci = requirements.length ? requiredChecksResult(requirements, runs, statuses)
      : allHeadChecksResult(runs, statuses, await evaluatorCheckId({ repository, number, runs, get, runtime }),
        await successfulCiCheckId({ repository, head: pull.head.sha, runs, get, runtime }));
    if (!ci.green) return approvalOnly(ci.blockers.join("; "));
    const reader = archiveReaderFromGet(repository, path => readGet(path.replace(/^\//, "")));
    if (!await validateDelivery(reader, pull)) return approvalOnly("incomplete delivery");
    return { pull, stage: "merge-ready", reason: requirements.length ? "complete delivery and required CI green" : "complete delivery, latest head checks/statuses satisfied and verified non-evaluator CI successful", proof };
  }
  // Ignore timestamps and label arrays changed by our own writes, not head/body/review facts.
  const fingerprint = value => JSON.stringify({ stage: value.stage, reason: value.reason,
    approval: value.proof?.approval, changesRequested: value.proof?.changesRequested, pull: value.pull && {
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
    const desired = await snapshot(true);
    if (desired.deferred) { await dropReady(); return { disposition: "awaiting-approval-capture", reason: desired.reason }; }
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
    for (const assigned of (await assignments()).filter(value => managedReviewNames(manifest).includes(value) && value !== name)) await remove(assigned);
    const final = await snapshot();
    // Assignment removals are not evidence changes (own Approved cleanup is ignored).
    if (fingerprint(final) !== fingerprint(confirmed)) { await dropReady(); return { disposition: "changed-before-label" }; }
    if (!(await assignments()).includes(name)) await api("POST", `${prefix}${issue}/labels`, { labels: [name] });
    const after = await snapshot();
    if (after.stage !== final.stage || final.stage === "merge-ready" && fingerprint(after) !== fingerprint(final)) {
      await dropReady(); return { disposition: "changed-after-label" };
    }
    return { disposition: desired.stage, reason: desired.reason, head: desired.pull.head.sha };
  } catch (error) {
    if (error.code === "READINESS_READ_UNAVAILABLE") {
      // Cleanup-only assignment reads with the writer are not certification
      // evidence. Never retry a forbidden evidence read using write credentials.
      await dropReady(path => api("GET", `${prefix}${path}`));
      return { disposition: "readiness-unavailable", reason: error.message };
    }
    await dropReady();
    throw error;
  }
}
