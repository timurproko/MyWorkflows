import { archiveFailure, assertRepositoryPath, CHANGE } from "./openspec-archive-policy.mjs";

/** Scope is the PR diff, not all active changes in its tree. Include both sides of renames/deletions. */
export function assertSingleChange(paths, implementation, { association = true } = {}) {
  const changes = new Set();
  for (const path of paths) {
    if (typeof path !== "string") throw archiveFailure("unsafe-path");
    const active = /^openspec\/changes\/(?!archive\/)([^/]+)\//.exec(path);
    const archived = /^openspec\/changes\/archive\/\d{4}-\d{2}-\d{2}-([^/]+)\//.exec(path);
    const change = active?.[1] ?? archived?.[1];
    if (!change) continue;
    // Archive containment restrictions apply to change artifacts, not arbitrary repository filenames.
    assertRepositoryPath(path);
    if (!CHANGE.test(change)) throw archiveFailure("active-change-path", path);
    changes.add(change);
  }
  const ids = [...changes].sort();
  if (ids.length > 1) throw archiveFailure("delivery-change-count", `Exactly one OpenSpec change per pull request is allowed; found ${ids.length}: ${ids.join(", ")}. Split them into separate pull requests.`);
  if (association && !implementation && ids.length) throw archiveFailure("missing-implementation-association", `Link the OpenSpec change ${ids[0]} in the Automation block.`);
  if (association && implementation && (ids.length !== 1 || ids[0] !== implementation.change)) {
    throw archiveFailure("delivery-change-association", `The pull request must carry exactly its linked OpenSpec change ${implementation.change}; found ${ids.join(", ") || "none"}.`);
  }
  return ids;
}

/** The same invocation is used by local preflight and trusted promotion/finalization. */
export async function validatePinnedChange(tool, root, change) {
  return tool.command(root, ["validate", change, "--type", "change", "--strict", "--no-interactive"]);
}
