import { labelApi, loadBaseLabels, validateRepository } from "./repository-labels.mjs";
import { roleNames, SHA } from "./ready-label-policy.mjs";

export class ReadyCleanupError extends Error {}

/** Cleanup only, under the normal per-PR writer queue. App reads below establish
 * assignment/removal safety, never approval coverage, protection or readiness.
 */
export async function cleanupUnavailableReady({ repository, number, api = labelApi, manifest }) {
  validateRepository(repository);
  if (!Number.isSafeInteger(number) || number < 1) throw new ReadyCleanupError("invalid stale-Ready cleanup PR number");
  manifest ??= await loadBaseLabels();
  const names = roleNames(manifest, "merge-ready"), prefix = `repos/${repository}`;
  async function snapshot() {
    const pull = await api("GET", `${prefix}/pulls/${number}`);
    if (pull?.number !== number || pull.base?.repo?.full_name !== repository || !SHA.test(pull.head?.sha ?? "")
      || !["open", "closed"].includes(pull.state)) throw new ReadyCleanupError("stale-Ready cleanup PR identity unavailable");
    return JSON.stringify([pull.number, pull.state, pull.head.sha, pull.base.ref]);
  }
  async function assigned() {
    const found = [];
    for (let page = 1; page <= 30; page++) {
      const batch = await api("GET", `${prefix}/issues/${number}/labels?per_page=100&page=${page}`);
      if (!Array.isArray(batch) || batch.length > 100 || batch.some(label => typeof label?.name !== "string")) {
        throw new ReadyCleanupError("invalid stale-Ready cleanup assignment listing");
      }
      found.push(...batch.filter(label => names.includes(label.name)).map(label => label.name));
      if (batch.length < 100) return found;
    }
    throw new ReadyCleanupError("stale-Ready cleanup assignment pagination limit");
  }
  const removed = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = await snapshot(), labels = await assigned();
    if (await snapshot() !== before) continue;
    if (!labels.length) return { disposition: "readiness-unavailable", removed };
    for (const name of labels) {
      if (await snapshot() !== before) break;
      try {
        await api("DELETE", `${prefix}/issues/${number}/labels/${encodeURIComponent(name)}`, undefined, {
          beforeRetry: async () => await snapshot() === before && ((await assigned()).includes(name) ? true : { done: true }),
        });
        removed.push(name);
      } catch (error) {
        if (error.status !== 404) throw error;
        await snapshot(); // Access plus exact assignment absence, not a blind 404.
        if ((await assigned()).includes(name)) throw error;
      }
    }
  }
  await snapshot();
  if (!(await assigned()).length) return { disposition: "readiness-unavailable", removed };
  throw new ReadyCleanupError("stale-Ready cleanup snapshot retry budget exhausted");
}
