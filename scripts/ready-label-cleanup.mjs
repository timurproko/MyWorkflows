import { labelApi, loadBaseLabels, validateRepository } from "./repository-labels.mjs";
import { roleNames, SHA } from "./ready-label-policy.mjs";
import { cleanupClosedReviewLabels, managedReviewNames } from "./review-label-cleanup.mjs";

export class ReadyCleanupError extends Error {}

/** Cleanup only, under the normal per-PR writer queue. Reads below establish
 * assignment/removal safety, never approval coverage, protection or readiness.
 * Keep a stage on open PRs: install conservative Build before withdrawing the
 * sole Ready assignment. An existing stage is retained, not certified.
 */
export async function cleanupUnavailableReady({ repository, number, api = labelApi, readApi = api, manifest }) {
  validateRepository(repository);
  if (!Number.isSafeInteger(number) || number < 1) throw new ReadyCleanupError("invalid stale-Ready cleanup PR number");
  manifest ??= await loadBaseLabels();
  const names = roleNames(manifest, "merge-ready"), managed = managedReviewNames(manifest), prefix = `repos/${repository}`;
  async function snapshot() {
    const pull = await readApi("GET", `${prefix}/pulls/${number}`);
    if (pull?.number !== number || pull.base?.repo?.full_name !== repository || !SHA.test(pull.head?.sha ?? "")
      || !["open", "closed"].includes(pull.state)) throw new ReadyCleanupError("stale-Ready cleanup PR identity unavailable");
    return { closed: pull.state === "closed" || pull.merged === true, key: JSON.stringify([pull.number, pull.state, pull.merged, pull.head.sha, pull.base.ref]) };
  }
  async function assigned() {
    const found = [];
    for (let page = 1; page <= 30; page++) {
      const batch = await readApi("GET", `${prefix}/issues/${number}/labels?per_page=100&page=${page}`);
      if (!Array.isArray(batch) || batch.length > 100 || batch.some(label => typeof label?.name !== "string")) {
        throw new ReadyCleanupError("invalid stale-Ready cleanup assignment listing");
      }
      found.push(...batch.map(label => label.name));
      if (batch.length < 100) return found;
    }
    throw new ReadyCleanupError("stale-Ready cleanup assignment pagination limit");
  }
  const replacement = labels => labels.some(name => managed.includes(name) && !names.includes(name));
  const removed = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    const labels = await assigned();
    if (!labels.some(name => names.includes(name))) return { disposition: "readiness-unavailable", removed };
    const before = await snapshot();
    if (before.closed) return cleanupClosedReviewLabels({ repository, number, api, manifest, apply: true });
    if (!replacement(labels)) {
      const build = manifest.labels["review-changes-needed"];
      const definition = await readApi("GET", `${prefix}/labels/${encodeURIComponent(build.name)}`);
      if (definition?.name !== build.name || definition.color?.toLowerCase() !== build.color.toLowerCase()) {
        throw new ReadyCleanupError("stale-Ready replacement awaits base-label synchronization");
      }
      if ((await snapshot()).key !== before.key) continue;
      await api("POST", `${prefix}/issues/${number}/labels`, { labels: [build.name] }, {
        beforeRetry: async () => {
          if ((await snapshot()).key !== before.key) return false;
          return (await assigned()).includes(build.name) ? { done: true } : true;
        },
      });
    }
    for (const name of labels.filter(name => names.includes(name))) {
      if ((await snapshot()).key !== before.key || !replacement(await assigned())) break;
      try {
        await api("DELETE", `${prefix}/issues/${number}/labels/${encodeURIComponent(name)}`, undefined, {
          beforeRetry: async () => {
            if ((await snapshot()).key !== before.key) return false;
            const fresh = await assigned();
            return !fresh.includes(name) ? { done: true } : replacement(fresh);
          },
        });
        removed.push(name);
      } catch (error) {
        if (error.status !== 404) throw error;
        await snapshot(); // Access plus exact assignment absence, not a blind 404.
        if ((await assigned()).includes(name)) throw error;
      }
    }
  }
  const final = await snapshot();
  if (final.closed) return cleanupClosedReviewLabels({ repository, number, api, manifest, apply: true });
  if (!(await assigned()).some(name => names.includes(name))) return { disposition: "readiness-unavailable", removed };
  throw new ReadyCleanupError("stale-Ready cleanup snapshot retry budget exhausted");
}
