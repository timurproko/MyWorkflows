import { labelApi, loadBaseLabels, validateRepository } from "./repository-labels.mjs";
import { READY_RECORD, SHA, roleNames, validOrder } from "./ready-label-policy.mjs";

export const PUSH_RECORD = "<!-- delivery-push-v1\n";

export function evidenceRecords(comments, { repository, number, botLogin, marker = READY_RECORD }) {
  return comments.flatMap(comment => {
    if (comment.user?.type !== "Bot" || comment.user.login !== botLogin || !comment.body?.startsWith(marker) || !comment.body.endsWith("\n-->")) return [];
    try {
      const record = JSON.parse(comment.body.slice(marker.length, -4));
      return record.version === 1 && record.repository === repository && record.number === number
        && record.kind === (marker === PUSH_RECORD ? "push" : "label") && SHA.test(record.head ?? "") && validOrder(record) ? [record] : [];
    } catch { return []; }
  });
}

/** Persist source facts BEFORE a wake-up may be superseded. No stage-label writes.
 * Callers serialize captures per PR. A retry rereads the source key, not today's head.
 */
export async function captureReadyEvidence({ repository, number, event, botLogin, api = labelApi, readApi = api, manifest, sourceId }) {
  validateRepository(repository);
  if (!Number.isSafeInteger(number) || number < 1 || !/^[a-zA-Z0-9-]+\[bot\]$/.test(botLogin ?? "")) throw new Error("invalid capture identity");
  manifest ??= await loadBaseLabels();
  const approval = event?.action === "labeled" && event.sender?.login !== botLogin && roleNames(manifest, "review-approved").includes(event.label?.name);
  const push = event?.action === "synchronize";
  if (!approval && !push) return { disposition: "no-capture" };
  const pull = event.pull_request;
  if (event.repository?.full_name !== repository || pull?.number !== number || pull.base?.repo?.full_name !== repository
    || !SHA.test(pull.head?.sha ?? "")) throw new Error("unproven evidence webhook");
  const prefix = `repos/${repository}`;
  async function pages(resource) {
    const items = [];
    for (let page = 1; page <= 30; page++) {
      const batch = await readApi("GET", `${prefix}/issues/${number}/${resource}?per_page=100&page=${page}`);
      if (!Array.isArray(batch) || batch.length > 100) throw new Error("invalid capture pagination");
      items.push(...batch);
      if (batch.length < 100) return items;
    }
    throw new Error("capture pagination limit");
  }
  let record, marker;
  if (approval) {
    const matches = (await pages("events")).filter(value => value.event === "labeled" && value.label?.name === event.label.name
      && value.actor?.login === event.sender?.login && value.created_at === pull.updated_at);
    if (matches.length !== 1 || !validOrder(matches[0]) || !/^[a-zA-Z0-9-]+(?:\[bot\])?$/.test(event.sender?.login ?? "")) throw new Error("unproven approval webhook");
    const permission = await readApi("GET", `${prefix}/collaborators/${encodeURIComponent(event.sender.login)}/permission`);
    if (!["admin", "maintain", "write"].includes(permission.permission)) throw new Error("unproven approval webhook");
    marker = READY_RECORD;
    record = { version: 1, repository, number, kind: "label", id: matches[0].id, at: matches[0].created_at, actor: event.sender.login, head: pull.head.sha };
  } else {
    // The trusted synchronize payload, not a mutable current PR, binds push time.
    if (!Number.isSafeInteger(sourceId) || sourceId < 1 || !Number.isFinite(Date.parse(pull.updated_at))) throw new Error("unproven push webhook");
    marker = PUSH_RECORD;
    record = { version: 1, repository, number, kind: "push", id: sourceId, at: pull.updated_at, head: pull.head.sha };
  }
  const records = evidenceRecords(await pages("comments"), { repository, number, botLogin, marker });
  const existing = records.find(value => value.id === record.id);
  if (existing && JSON.stringify(existing) !== JSON.stringify(record)) throw new Error("immutable evidence key changed");
  if (!existing) {
    await api("POST", `${prefix}/issues/${number}/comments`, { body: `${marker}${JSON.stringify(record)}\n-->` }, {
      beforeRetry: async () => {
        const found = evidenceRecords(await pages("comments"), { repository, number, botLogin, marker }).find(value => value.id === record.id);
        if (found && JSON.stringify(found) !== JSON.stringify(record)) throw new Error("immutable evidence key changed");
        return found ? { done: true } : true;
      },
    });
  }
  return { disposition: "captured", kind: record.kind, head: record.head };
}
