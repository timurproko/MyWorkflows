import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { cleanupItem, slash } from "./cleanup-items.mjs";
import { managedRoot } from "./managed-copy.mjs";
import { defaultGit, parseWorktrees } from "./worktree-cleanup.mjs";

/**
 * The durable record of what cleanup left alone: per repository, every kept or failed item with when it was
 * first and last seen and how often. A run without `--path` re-inspects the whole repository, which is the
 * retry: an item it no longer reports is resolved and dropped. A task-scoped run (`--path`, `finish`) updates
 * only that task's records; every other record stays as it was and is counted as `deferred`.
 *
 * Invariant: a journal that cannot be read is never overwritten; the run reports an error instead.
 */
// Rationale: next to the machine's settings, in a folder Git ignores, so the managed copy still fast-forwards.
export const PENDING_FILE = join(managedRoot(), "state", "cleanup-pending.v1.json");
export const NEEDS_PERSON_OBSERVATIONS = 5;
export const NEEDS_PERSON_SECONDS = 7 * 86400;
export const WARNING_SECONDS = 3 * 86400;

const NEXT_STEP = {
  "unpublished-commits": "push the extra commits or delete the branch by hand once they are not needed",
  "unmerged-commits": "publish the commits, or finish the task with `delivery finish`",
  uncommitted: "commit or discard the files, then run cleanup again",
  "pull-head-unverified": "compare the branch with its pull request on GitHub",
  "pull-lookup-failed": "check `gh auth status` and the network, then run cleanup again",
  "treehouse-refused": "read treehouse's reason with `treehouse status`; only a person decides to force it",
  "unregistered-folder": "look inside; move anything needed, then delete the folder by hand",
  "slot-in-use": "after the holders exit, run `delivery cleanup --apply` again",
  "slot-retry-planned": "run `delivery cleanup --apply` to retry the slot",
};

export function pendingKey(item) {
  return `${item.kind}:${item.path ?? item.name}`;
}

/** Read the journal: an empty one when it does not exist yet, an error when it cannot be trusted. */
export async function readPending(file = PENDING_FILE) {
  let text;
  try { text = await readFile(file, "utf8"); } catch (error) {
    if (error.code === "ENOENT") return { version: 1, repositories: {} };
    throw error;
  }
  let journal;
  try { journal = JSON.parse(text); } catch { throw new Error(`${file} is not valid JSON; it is left as it is for a person to look at`); }
  if (!journal || journal.version !== 1 || typeof journal.repositories !== "object" || Array.isArray(journal.repositories)) {
    throw new Error(`${file} is not a version 1 cleanup journal; it is left as it is for a person to look at`);
  }
  return journal;
}

async function writePending(file, journal) {
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(journal, null, 2)}\n`);
  await rename(temporary, file);
}

/**
 * Record one run's items for one repository. `scope` limits the update to one task's `paths` and `branches`;
 * without it every record of the repository is replaced by what this run saw, except those `unsettled` names.
 *
 * Invariant: a record is resolved only by a run that re-inspected it. `unsettled(record)` is true when the phase
 * that owns the record was skipped or failed; such a record stays as it was and is counted as `deferred`.
 */
export async function recordPending({ file = PENDING_FILE, root, items, scope = null, unsettled = () => false,
  preview = false, now = Date.now() }) {
  const journal = await readPending(file);
  const before = journal.repositories[root]?.items ?? {};
  const inScope = record => !unsettled(record) && (!scope || (record.path && scope.paths?.includes(record.path)) || (record.kind === "branch" && scope.branches?.includes(record.name)));
  const next = {};
  for (const [key, record] of Object.entries(before)) if (!inScope(record)) next[key] = record;
  const seen = new Set();
  const stamp = new Date(now).toISOString();
  for (const observed of items) {
    const key = pendingKey(observed);
    // Slot paths are reused by other tasks. Replacing the task must replace its diagnostics and age.
    const old = before[key]?.name === observed.name ? before[key] : null;
    const plannedRetry = preview && old?.kind === "slot" && old.result === "deferred" && observed.result === "planned"
      && (observed.action === "return" || observed.action === "destroy");
    // An idle preview is not a return. Keep the pending record, but stop showing stale holder PIDs.
    const item = plannedRetry ? { ...observed, action: "keep", result: "deferred", policy: false, processes: [],
      reasonCode: "slot-retry-planned", reason: "idle in preview; run cleanup with --apply to retry" } : observed;
    if (item.action !== "keep" && item.result !== "failed") continue;
    seen.add(key);
    next[key] = { key, kind: item.kind, name: item.name, path: item.path, reasonCode: item.reasonCode, reason: item.reason,
      result: item.result, policy: Boolean(item.policy), ...(item.result === "deferred" && item.processes ? { processes: item.processes } : {}),
      firstSeenAt: old?.firstSeenAt ?? stamp, lastSeenAt: stamp, observations: (old?.observations ?? 0) + 1 };
  }
  if (Object.keys(next).length) journal.repositories[root] = { items: next };
  else delete journal.repositories[root];
  await writePending(file, journal);
  return summarizePending(journal.repositories[root]?.items ?? {}, { now, deferred: Object.values(next).filter(record => !seen.has(record.key) && !inScope(record)) });
}

/** Counts for a report. Policy-retained items (warm reserve, unpublished branch, explicit KEEP) never need a person. */
export function summarizePending(records, { now = Date.now(), deferred = [] } = {}) {
  const items = Object.values(records).map(record => {
    const ageSeconds = Math.max(0, Math.round((now - Date.parse(record.firstSeenAt)) / 1000));
    const needsPerson = !record.policy && (record.observations >= NEEDS_PERSON_OBSERVATIONS || ageSeconds >= NEEDS_PERSON_SECONDS);
    const nextStep = needsPerson ? NEXT_STEP[record.reasonCode] ?? "read the reason and decide; cleanup will not act on it" : null;
    return { ...record, ageSeconds, needsPerson, nextStep };
  });
  const open = items.filter(record => !record.policy);
  const oldest = open.reduce((max, record) => Math.max(max, record.ageSeconds), 0);
  return { available: true, total: open.length, needsPerson: open.filter(record => record.needsPerson).length,
    oldestAgeSeconds: open.length ? oldest : null, warning: open.length > 0 && oldest >= WARNING_SECONDS, deferred: deferred.length, items };
}

/** `delivery pending`: every repository's records, read-only. */
export async function listPending({ file = PENDING_FILE, now = Date.now() } = {}) {
  const journal = await readPending(file);
  return { version: 1, file, repositories: Object.entries(journal.repositories).map(([root, entry]) => ({ root, ...summarizePending(entry.items ?? {}, { now }) })) };
}

export function formatPending(list, duration) {
  if (!list.repositories.length) return "Nothing is pending.";
  const lines = [];
  for (const repository of list.repositories) {
    lines.push(`${repository.root}: ${repository.total} pending, ${repository.needsPerson} need a person${repository.oldestAgeSeconds != null ? `, oldest ${duration(repository.oldestAgeSeconds)}` : ""}`);
    for (const item of repository.items) {
      lines.push(`  ${item.needsPerson ? "NEEDS PERSON " : item.policy ? "kept on purpose " : item.result === "deferred" ? "deferred " : ""}${item.kind} ${item.name ?? item.path}: ${item.reason} (seen ${item.observations}x since ${item.firstSeenAt})${item.nextStep ? `; next: ${item.nextStep}` : ""}`);
    }
  }
  return lines.join("\n");
}

/** `delivery finish`: record, or resolve, the one task it was asked about. */
export async function recordFinish(result, { file = PENDING_FILE, cwd = process.cwd(), git = defaultGit, now = Date.now() } = {}) {
  const [primary] = parseWorktrees(await git(cwd, ["worktree", "list", "--porcelain"]));
  if (!primary) return null;
  const path = slash(result.path);
  const kept = !result.removed || result.failure;
  const items = kept ? [cleanupItem({ kind: result.pooled ? "slot" : "worktree", name: result.branch, path, action: "keep",
    result: result.failure ? "failed" : "kept", reasonCode: result.reasonCode ?? null, reason: result.failure ?? result.reason, policy: Boolean(result.policy) })] : [];
  return recordPending({ file, root: slash(primary.path), items, scope: { paths: [path], branches: result.branch ? [result.branch] : [] }, now });
}
