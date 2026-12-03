import { labelApi, loadBaseLabels, validateRepository } from "./repository-labels.mjs";
import { cleanupClosedReviewLabels, managedReviewNames } from "./review-label-cleanup.mjs";
import { archiveReaderFromGet } from "./openspec-archive-github.mjs";
import { checkDelivery } from "./delivery-check.mjs";
import { inspectPlainBody } from "./plain-delivery.mjs";
import { parseImplementation } from "./openspec-archive-policy.mjs";
import { parseImplementationProgress } from "./openspec-acceptance-checklist.mjs";
import { fastMergeReport } from "./delivery-diagnostics.mjs";
import { proveCleanMerge } from "./ready-label-git.mjs";
import { READY_RECORD, SHA, coveredApproval, later, requiredChecksGreen, roleNames, selectApproval, nativeReviewState, labelReviewState, validOrder } from "./ready-label-policy.mjs";

export async function deliverable(reader, pull) {
  const progress = parseImplementationProgress(pull.body ?? "");
  if (progress.format !== "checklist" || !progress.complete) return false;
  if (!parseImplementation(pull.body ?? "")) {
    const body = inspectPlainBody(pull.body ?? "");
    if (!body.ok || !body.complete) return false;
  }
  return (await checkDelivery({ reader, number: pull.number, expectedHead: pull.head.sha })).outcome === "pass";
}

export async function readinessProtection({ repository, get, readApi }) {
  const result = await fastMergeReport({ repository, get });
  // REST 404 can hide classic protection from a restricted token. Confirm its
  // presence/absence through the read-only Ref schema; never equate denied with none.
  if (result.branch && !result.classic) {
    const [owner, name] = repository.split("/");
    const response = await readApi("POST", "graphql", { query: `query($owner:String!,$name:String!,$ref:String!){repository(owner:$owner,name:$name){ref(qualifiedName:$ref){branchProtectionRule{requiredStatusCheckContexts requiredStatusChecks{context app{databaseId}}}}}}`,
      variables: { owner, name, ref: `refs/heads/${result.branch}` } });
    const ref = response?.data?.repository?.ref;
    if (response?.errors?.length || !ref || !Object.hasOwn(ref, "branchProtectionRule")) throw new Error("classic protection is unknown");
    const rule = ref.branchProtectionRule;
    if (rule) {
      if (!Array.isArray(rule.requiredStatusCheckContexts) || !Array.isArray(rule.requiredStatusChecks)) throw new Error("invalid classic protection");
      for (const context of rule.requiredStatusCheckContexts) {
        if (typeof context !== "string") throw new Error("invalid classic check");
        const pin = rule.requiredStatusChecks.find(check => check.context === context)?.app?.databaseId;
        result.requiredChecks.push({ context, ...(pin != null ? { integration_id: pin } : {}) });
      }
    }
  }
  return result;
}

/** A bounded, advisory head/approval/check snapshot. No promotion or check writes. */
export async function reconcileReadyLabel({ repository, number, event, api = labelApi, manifest,
  botLogin, appSlug, enabled, readApi = api, validateDelivery = deliverable, protection = readinessProtection,
  cleanMerge = commit => proveCleanMerge({ repository, commit, token: process.env.READINESS_READ_TOKEN ?? process.env.GH_TOKEN }) }) {
  if (enabled?.toLowerCase() === "false") return { disposition: "disabled" };
  validateRepository(repository);
  if (!Number.isSafeInteger(number) || number < 1 || !/^[a-zA-Z0-9-]+\[bot\]$/.test(botLogin ?? "")) throw new Error("invalid readiness identity");
  manifest ??= await loadBaseLabels();
  if (!manifest.labels["merge-ready"]) return { disposition: "legacy-palette" };
  const prefix = `repos/${repository}`, issue = `/issues/${number}`;
  const get = path => readApi("GET", `${prefix}${path}`);
  async function pages(path, field) {
    const items = [];
    for (let page = 1; page <= 30; page++) {
      const value = await get(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
      const batch = field ? value?.[field] : value;
      if (!Array.isArray(batch) || batch.length > 100) throw new Error("invalid readiness pagination");
      items.push(...batch);
      if (batch.length < 100) return items;
    }
    throw new Error("readiness pagination limit");
  }
  function identity(pull) {
    if (pull.number !== number || pull.base?.repo?.full_name !== repository || !SHA.test(pull.head?.sha ?? "")
      || !["open", "closed"].includes(pull.state)) throw new Error("readiness PR identity changed");
    return pull;
  }
  const currentPull = async () => identity(await get(`/pulls/${number}`));
  const assignments = async () => {
    const values = await pages(`${issue}/labels`);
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
  async function dropReady() {
    for (const name of (await assignments()).filter(name => roleNames(manifest, "merge-ready").includes(name))) await remove(name);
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
    const labelState = labelReviewState({ events, manifest, botLogin });
    const changesRequested = (labelState.changesRequested && !approval)
      || nativeReviewState(allowedReviews).some(review => review.state === "CHANGES_REQUESTED");
    return { events, changesRequested, approval: approval && !reopened.some(value => !validOrder(value) || Date.parse(value.created_at) >= Date.parse(approval.at)) ? approval : null };
  }
  async function snapshot(capture = false) {
    const pull = await currentPull();
    if (pull.state === "closed" || pull.merged === true) return { pull, stage: null, reason: "closed" };
    const assigned = await assignments(), proof = await evidence(pull, capture);
    if (proof.changesRequested) return { pull, stage: "review-changes-needed", reason: "outstanding changes requested", proof };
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
    const covered = proof.approval && await coveredApproval({ pull, approvedHead: proof.approval.head, get, pages, appSlug, proveCleanMerge: cleanMerge });
    const approvalOnly = reason => ({ pull, stage: covered ? "review-approved" : "review-changes-needed", reason, proof });
    if (pull.draft || pull.head?.repo?.full_name !== repository || pull.mergeable === false) return approvalOnly("draft, fork or conflict");
    const rules = await protection({ repository, get: path => readApi("GET", path.replace(/^\//, "")), readApi });
    if (rules.status === "unknown" || rules.unknown?.length || rules.branch !== pull.base.ref) return approvalOnly("required checks unknown or non-default target");
    const requirements = [...rules.requiredChecks];
    for (const context of rules.expectedChecks) if (!requirements.some(check => check.context === context)) requirements.push({ context });
    if (event?.workflow_run) {
      const id = event.workflow_run.id;
      if (!Number.isSafeInteger(id) || id < 1) throw new Error("invalid workflow-run identity");
      const run = await get(`/actions/runs/${id}`);
      if (run.head_sha !== pull.head.sha || !["completed", "queued", "in_progress", "waiting", "pending", "requested"].includes(run.status)) {
        return approvalOnly("workflow head or status changed");
      }
      // A requested rerun can precede registration of its new check attempts.
      // Re-read the run, so a delayed pending webhook cannot block completed CI.
      if (run.status !== "completed") return approvalOnly("required workflow not completed");
    }
    const runs = await pages(`/commits/${pull.head.sha}/check-runs?filter=all`, "check_runs");
    const statuses = await pages(`/commits/${pull.head.sha}/statuses`);
    if (runs.some(run => run.head_sha !== pull.head.sha) || !requiredChecksGreen(requirements, runs, statuses)) return approvalOnly("required CI not green");
    const reader = archiveReaderFromGet(repository, path => readApi("GET", path.replace(/^\//, "")));
    if (!await validateDelivery(reader, pull)) return approvalOnly("incomplete delivery");
    return { pull, stage: "merge-ready", reason: "complete delivery and required CI green", proof };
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
    let desired;
    try { desired = await snapshot(true); }
    catch (error) { await dropReady(); throw error; }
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
    await dropReady();
    throw error;
  }
}
