import { archiveFailure, parseImplementation, SHA } from "./openspec-archive-policy.mjs";
import { parseSmallBatchSections } from "./openspec-acceptance-checklist.mjs";
import { inspectUnassociatedPull } from "./openspec-association-policy.mjs";
import { inspectRulesSnapshot, isRepositoryRulesPath } from "./repository-rules.mjs";
import { isInstructionPath } from "./repository-instructions.mjs";
import { targetBranch } from "./delivery-target.mjs";

export const isSmallBatchBranch = ref => typeof ref === "string" && /^chore\/small-batch-\d{8}-[1-9]\d{0,5}(?![\s\S])/.test(ref);

/** A branch name only selects candidates, never authority. Read policy from the immutable default-side commit. */
export async function isSmallBatchPull(reader, pull, defaultBranch) {
  if (!isSmallBatchBranch(pull.head?.ref)) return false;
  const target = defaultBranch ?? targetBranch();
  const baseRepo = pull.base?.repo?.full_name, headRepo = pull.head?.repo?.full_name;
  if ((baseRepo && baseRepo !== reader.repository) || (headRepo && headRepo !== reader.repository) || (pull.base?.ref && pull.base.ref !== target)) return false;
  if (!reader.repository || !baseRepo || !headRepo || pull.base?.ref !== target || pull.head.ref === target || typeof pull.draft !== "boolean"
    || !SHA.test(pull.base?.sha ?? "") || !SHA.test(pull.head?.sha ?? "")) throw archiveFailure("batch-identity");
  return (await inspectRulesSnapshot(reader, pull.base.sha)).policy.smallChanges === "batch";
}

export function inspectSmallBatchBody(body, { final = false } = {}) {
  try {
    if (parseImplementation(body)) throw archiveFailure("batch-openspec");
    const batch = parseSmallBatchSections(body);
    if (final && batch === "accumulating") throw archiveFailure("batch-unsealed");
    return { ok: true, complete: batch === "sealed", linked: false, batch };
  } catch (error) {
    if (!error?.archiveCode) throw error;
    return { ok: false, complete: false, linked: false, reason: `draft-${error.archiveCode}` };
  }
}

/** Policy adoption, instruction changes and active OpenSpec work must use their own PR. */
export function assertSmallBatchPaths(paths) {
  for (const path of paths) {
    if (isRepositoryRulesPath(path) || isInstructionPath(path)) throw archiveFailure("batch-policy-path", path);
    if (path.startsWith("openspec/changes/") && !path.startsWith("openspec/changes/archive/")) throw archiveFailure("batch-openspec", path);
  }
}

export async function validateSmallBatchScope(reader, pull, inspectUnassociated = inspectUnassociatedPull) {
  const files = await reader.pages(`/pulls/${pull.number}/files`, 3000);
  if (!Number.isSafeInteger(pull.changed_files) || pull.changed_files !== files.length || files.some(file => typeof file?.filename !== "string"
    || (file.status === "renamed" || file.previous_filename !== undefined) && typeof file.previous_filename !== "string")) {
    throw archiveFailure("association-diff-identity");
  }
  assertSmallBatchPaths(files.flatMap(file => [file.filename, ...(file.previous_filename ? [file.previous_filename] : [])]));
  const association = await inspectUnassociated(reader, pull, { files });
  if (association.blocked) throw archiveFailure(association.reason, association.changes?.join(","));
}

/** The sealed draft still uses plain promotion's current-target ancestry requirement. */
export async function requireBatchAncestry(reader, pull, branch) {
  const target = (await reader.get(`${reader.prefix}/git/ref/heads/${branch}`)).object?.sha;
  if (!SHA.test(target ?? "")) throw archiveFailure("target-identity");
  if (target !== pull.base.sha) throw archiveFailure("draft-target-changed");
  try { await reader.ancestor(target, pull.head.sha); }
  catch (error) {
    if (error?.archiveCode === "commit-ancestry") throw archiveFailure("delivery-target-stale");
    throw error;
  }
}
