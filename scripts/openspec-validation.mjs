import { archiveFailure, assertRepositoryPath, CHANGE } from "./openspec-archive-policy.mjs";

/** Count active changes in the PR diff, including both sides of renames/deletions, not historical archives. */
export function assertSingleChange(paths, implementation, { association = true } = {}) {
  const changes = new Set();
  let linkedArchive = false;
  for (const path of paths) {
    if (typeof path !== "string") throw archiveFailure("unsafe-path");
    const active = /^openspec\/changes\/(?!archive\/)([^/]+)\//.exec(path);
    const archived = /^openspec\/changes\/archive\/\d{4}-\d{2}-\d{2}-([^/]+)\//.exec(path);
    const change = active?.[1] ?? archived?.[1];
    if (!change) continue;
    // Archive containment restrictions apply to change artifacts, not arbitrary repository filenames.
    assertRepositoryPath(path);
    if (!CHANGE.test(change)) throw archiveFailure("active-change-path", path);
    if (active) changes.add(change);
    // Finalization can leave only archived additions when the active plan was introduced in this PR.
    // Only the linked delivery's exact archive can stand in for its active paths; other archives never count.
    else if (implementation?.archive && path.startsWith(implementation.archive)) linkedArchive = true;
  }
  const ids = [...changes].sort();
  if (ids.length > 1) throw archiveFailure("delivery-change-count", `Exactly one active OpenSpec change per pull request is allowed; found ${ids.length}: ${ids.join(", ")}. Split them into separate pull requests.`);
  if (association && !implementation && ids.length) throw archiveFailure("missing-implementation-association", `Link the OpenSpec change ${ids[0]} in the Automation block.`);
  if (association && implementation && !(ids.length === 1 && ids[0] === implementation.change || ids.length === 0 && linkedArchive)) {
    throw archiveFailure("delivery-change-association", `The pull request must carry exactly its linked OpenSpec change ${implementation.change}; found ${ids.join(", ") || "none"}.`);
  }
  return ids;
}

/** The same invocation is used by local preflight and trusted promotion/finalization. */
export async function validatePinnedChange(tool, root, change) {
  return tool.command(root, ["validate", change, "--type", "change", "--strict", "--no-interactive"]);
}
