import { labelNames } from "./repository-labels.mjs";
import { proveDeliveryRestore } from "./ready-label-restore.mjs";

export const SHA = /^[a-f0-9]{40}$/;
export const READY_RECORD = "<!-- delivery-review-v1\n";
export const roleNames = (manifest, key) => manifest.labels[key] ? labelNames(manifest.labels[key]) : [];
export const order = value => [Date.parse(value.at ?? value.created_at ?? value.submitted_at), value.id];
export const later = (a, b) => order(a)[0] - order(b)[0] || order(a)[1] - order(b)[1];
export const validOrder = value => Number.isSafeInteger(value.id) && value.id > 0 && Number.isFinite(order(value)[0]);

/** One decision supplies both certification and diagnostics; no display rollup is evidence. */
export function requiredChecksResult(requirements, runs, statuses) {
  const blockers = [];
  for (const { context, integration_id } of requirements) {
    const pinned = integration_id != null && integration_id !== -1;
    const label = `required context ${JSON.stringify(context)}${pinned ? ` (App ${integration_id})` : ""}`;
    const candidates = [
      ...runs.filter(run => run.name === context && (!pinned || run.app?.id === integration_id))
        .map(run => ({ source: `check:${run.app?.id ?? "unknown"}`, id: run.id, at: run.started_at ?? run.created_at,
          ok: run.status === "completed" && run.conclusion === "success",
          reason: run.status !== "completed" ? `pending (${run.status})` : `non-success (${run.conclusion ?? "unknown"})` })),
      // Legacy statuses cannot prove an integration pin.
      ...(!pinned ? statuses.filter(status => status.context === context)
        .map(status => ({ source: "status", id: status.id, at: status.created_at, ok: status.state === "success",
          reason: status.state === "pending" ? "pending (status)" : `non-success (${status.state})` })) : []),
    ];
    if (!candidates.length) {
      blockers.push(`${label}: missing${pinned && runs.some(run => run.name === context) ? " (wrong App)" : ""}`);
    } else if (candidates.some(item => !validOrder(item))) blockers.push(`${label}: invalid attempt identity/order`);
    else for (const source of [...new Set(candidates.map(item => item.source))].sort()) {
      const latest = candidates.filter(item => item.source === source).sort(later).at(-1);
      if (!latest.ok) blockers.push(`${label}: ${latest.reason} [${source}]`);
    }
  }
  if (!requirements.length) blockers.push("no required contexts");
  return { green: blockers.length === 0, blockers };
}
export function requiredChecksGreen(requirements, runs, statuses) {
  return requiredChecksResult(requirements, runs, statuses).green;
}

/** Shared fallback attempt selection; null means the evidence is not orderable. */
export function latestHeadChecks(runs) {
  const latest = new Map();
  for (const run of runs) {
    if (typeof run.name !== "string" || !run.name || !Number.isSafeInteger(run.app?.id) || !validOrder({ ...run, at: run.started_at ?? run.created_at })) {
      return null;
    }
    const key = JSON.stringify([run.name, run.app.id]);
    const candidate = { ...run, at: run.started_at ?? run.created_at };
    if (!latest.has(key) || later(candidate, latest.get(key)) > 0) latest.set(key, candidate);
  }
  return [...latest.values()];
}

/** Only proven-zero-context fallback accepts completed skips. A verified real CI
 * success must still be a latest attempt, beyond the narrowly excluded self job.
 */
export function allHeadChecksResult(runs, statuses, selfCheckId = null, successfulCiCheckId = null) {
  const latest = latestHeadChecks(runs);
  if (!latest) return { green: false, blockers: ["head check identity or attempt order unknown"] };
  if (statuses.some(status => typeof status.context !== "string" || !status.context || !validOrder(status))) {
    return { green: false, blockers: ["head status identity or attempt order unknown"] };
  }
  const checks = latest.filter(run => run.id !== selfCheckId);
  if (!checks.length && !statuses.length) return { green: false, blockers: ["no head check/status evidence beyond the evaluator itself"] };
  const blockers = checks.slice().sort((a, b) => a.name.localeCompare(b.name) || a.app.id - b.app.id).flatMap(run => {
    const reason = run.status !== "completed" ? `pending (${run.status})`
      : !["success", "skipped"].includes(run.conclusion) ? `non-success (${run.conclusion ?? "unknown"})` : null;
    return reason ? [`head check ${JSON.stringify(run.name)}: ${reason} [check:${run.app.id}]`] : [];
  });
  const contexts = [...new Set(statuses.map(status => status.context))].sort();
  if (contexts.length) blockers.push(...requiredChecksResult(contexts.map(context => ({ context })), [], statuses).blockers);
  if (!checks.some(run => run.id === successfulCiCheckId && run.status === "completed" && run.conclusion === "success")) {
    blockers.push("no verified successful non-evaluator CI workflow check on the latest head attempts");
  }
  return { green: blockers.length === 0, blockers };
}

/** Retain the approved first-parent lineage; never exempt human tests/docs. */
export async function coveredApproval({ pull, approvedHead, get, pages, appSlug, proveCleanMerge = async () => false }) {
  const head = pull.head?.sha;
  if (!SHA.test(approvedHead ?? "") || !SHA.test(head ?? "")) return false;
  if (head === approvedHead) return true;
  if (!/^[a-zA-Z0-9-]+$/.test(appSlug ?? "")) return false;
  let association;
  try { association = JSON.parse(/```openspec-implementation\s*\n([\s\S]*?)\n```/.exec(pull.body ?? "")?.[1] ?? "null"); } catch { return false; }
  const change = association?.change;
  let prefixes = [];
  if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(change ?? "")) {
    prefixes = [`openspec/changes/${change}/`];
    if (new RegExp(`^openspec/changes/archive/\\d{4}-\\d{2}-\\d{2}-${change}/$`).test(association.archive ?? "")) prefixes.push(association.archive);
    // Capabilities must come from the approved snapshot, not attacker-supplied new paths.
    const tree = await get(`/git/trees/${approvedHead}?recursive=1`);
    if (tree.truncated || !Array.isArray(tree.tree)) return false;
    // A restore temporarily removes archive metadata from the PR body. Recover
    // only this change's archive roots from the approved immutable snapshot.
    const archived = new RegExp(`^(openspec/changes/archive/\\d{4}-\\d{2}-\\d{2}-${change}/)`);
    for (const entry of tree.tree) {
      const root = archived.exec(entry.path ?? "")?.[1];
      if (root && !prefixes.includes(root)) prefixes.push(root);
    }
    prefixes.push(...tree.tree.flatMap(entry => {
      const root = prefixes.find(prefix => entry.path?.startsWith(`${prefix}specs/`) && entry.path.endsWith("/spec.md"));
      return root ? [`openspec/specs/${entry.path.slice(`${root}specs/`.length, -"spec.md".length)}`] : [];
    }));
  }
  let cursor = head;
  for (let count = 0; count < 100; count++) {
    if (cursor === approvedHead) return true;
    const commit = await get(`/commits/${cursor}`);
    if (commit.sha !== cursor || commit.author?.login !== `${appSlug}[bot]` || commit.committer?.login !== `${appSlug}[bot]`
      || !Array.isArray(commit.parents) || commit.parents.some(parent => !SHA.test(parent.sha ?? ""))) return false;
    if (commit.parents.length === 1 && prefixes.length
      && new RegExp(`^docs\\(openspec\\): (?:finalize|refinalize) ${change}$`).test(commit.commit?.message?.split("\n")[0] ?? "")) {
      const parts = await pages(`/commits/${cursor}`, "files");
      if (!parts.length || parts.some(file => ![file.filename, ...(file.previous_filename ? [file.previous_filename] : [])]
        .every(path => prefixes.some(prefix => path.startsWith(prefix))))) return false;
    } else if (commit.parents.length === 1 && prefixes.length
      && commit.commit?.message?.split("\n")[0] === `docs(openspec): restore ${change} for re-finalization`) {
      if (!await proveDeliveryRestore({ commit, change, specPaths: prefixes.filter(path => path.startsWith("openspec/specs/")).map(path => `${path}spec.md`),
        baseSha: pull.base.sha, get, files: await pages(`/commits/${cursor}`, "files") })) return false;
    } else if (commit.parents.length === 2) {
      const base = commit.parents[1].sha;
      const ancestry = await get(`/compare/${base}...${pull.base.sha}`);
      if (!["ahead", "identical"].includes(ancestry.status) || ancestry.merge_base_commit?.sha !== base
        || !await proveCleanMerge(commit)) return false;
    } else return false;
    cursor = commit.parents[0].sha;
  }
  return false;
}

/** Comment-only submissions cannot erase a decisive verdict, or resolve a request. */
export function nativeReviewState(reviews) {
  const latest = new Map();
  for (const review of reviews) {
    if (["PENDING", "COMMENTED"].includes(review.state)) continue;
    if (!["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(review.state)
      || !validOrder(review) || typeof review.user?.login !== "string") throw new Error("invalid native review");
    const prior = latest.get(review.user.login);
    if (!prior || later(review, prior) > 0) latest.set(review.user.login, review);
  }
  return [...latest.values()];
}

/** Resolve findings chronologically, independently of current approval coverage.
 * Native requests require the same reviewer's decisive resolution (native or Crew).
 * Any authorized native approval can resolve Crew's review -> Build verdict.
 * A later work push/Build/removal can revoke coverage, but cannot undo resolution.
 */
export function reviewBlockers({ events, reviews, manifest, botLogin }) {
  nativeReviewState(reviews); // Validate decisive native evidence before folding it.
  const timeline = [
    ...events.filter(validOrder).map(value => ({ ...value, source: "label" })),
    ...reviews.filter(value => !["PENDING", "COMMENTED"].includes(value.state)).map(value => ({ ...value, source: "review" })),
  ].sort(later);
  const nativeRequests = new Map();
  let previous, previousAt, labelRequest, nativeApprovalAt;
  for (const value of timeline) {
    const at = order(value)[0];
    if (value.source === "review") {
      const actor = value.user.login;
      if (value.state === "CHANGES_REQUESTED") nativeRequests.set(actor, value);
      else if (value.state === "DISMISSED" || SHA.test(value.commit_id ?? "")) nativeRequests.delete(actor); // That reviewer's decisive resolution, never a comment.
      if (value.state === "APPROVED" && SHA.test(value.commit_id ?? "")) {
        // Unlike ids from one endpoint, review and issue-event ids cannot order
        // equal-second evidence safely: an ambiguous resolution fails closed.
        if (labelRequest && at > order(labelRequest)[0]) labelRequest = undefined;
        nativeApprovalAt = at;
      }
      continue;
    }
    if (value.event === "reopened") {
      previous = previousAt = labelRequest = nativeApprovalAt = undefined;
      continue;
    }
    if (value.event !== "labeled" || value.actor?.login === botLogin) continue;
    const role = ["under-review", "review-approved", "review-changes-needed"].find(key => roleNames(manifest, key).includes(value.label?.name));
    if (!role) continue;
    if (role === "review-approved") {
      labelRequest = undefined;
      const request = nativeRequests.get(value.actor?.login);
      if (request && at > order(request)[0]) nativeRequests.delete(value.actor.login);
    } else if (role === "review-changes-needed" && previous === "under-review"
      && !(nativeApprovalAt > previousAt && nativeApprovalAt < at)) labelRequest = value;
    previous = role; previousAt = at;
  }
  return { changesRequested: Boolean(labelRequest) || nativeRequests.size > 0 };
}

/** Pure approval selection. Bot-generated stage churn must not mint a new approval. */
export function selectApproval({ records, reviews, events, manifest, botLogin }) {
  const candidates = records.filter(record => record.kind === "label" && validOrder(record)
    && events.some(event => event.id === record.id && event.event === "labeled" && validOrder(event)
      && event.actor?.login === record.actor && roleNames(manifest, "review-approved").includes(event.label?.name)
      && event.created_at === record.at));
  const latest = nativeReviewState(reviews);
  candidates.push(...latest.filter(review => review.state === "APPROVED").map(review => ({
    kind: "review", id: review.id, at: review.submitted_at, actor: review.user.login, head: review.commit_id,
  })));
  if (reviewBlockers({ events, reviews, manifest, botLogin }).changesRequested) return null;
  const invalidations = events.filter(event => {
    if (event.event === "review_dismissed") return true;
    if (event.event === "labeled") return event.actor?.login !== botLogin
      && [...roleNames(manifest, "under-review"), ...roleNames(manifest, "review-changes-needed")].includes(event.label?.name);
    return event.event === "unlabeled" && event.actor?.login !== botLogin && roleNames(manifest, "review-approved").includes(event.label?.name);
  });
  invalidations.push(...latest.filter(review => ["CHANGES_REQUESTED", "DISMISSED"].includes(review.state)));
  if (invalidations.some(value => !validOrder(value))) throw new Error("invalid review invalidation");
  return candidates.filter(candidate => SHA.test(candidate.head ?? "") && !invalidations.some(value => candidate.kind === "review"
      ? order(value)[0] >= order(candidate)[0] : later(value, candidate) >= 0)).sort(later).at(-1) ?? null;
}
