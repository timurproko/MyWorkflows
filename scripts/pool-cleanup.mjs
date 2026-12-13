import { lstat, readdir } from "node:fs/promises";
import { join, sep } from "node:path";
import { cleanupItem, firstLine, slash } from "./cleanup-items.mjs";
import { canonical, exists, findNestedRepository, KEEP_MARKER, samePath } from "./worktree-cleanup.mjs";

const SIZE_ENTRY_LIMIT = 200_000;

/**
 * Keep a warm reserve of idle pool slots and remove only the excess.
 *
 * Invariant: the pool is asked only when a linked worktree lies outside `.worktrees/` (a repository that never
 * used the pool gets no treehouse state), and an unreadable pool is an error, never an empty one. A slot is
 * removed only through treehouse's safe single-slot destroy (`treehouse destroy <slot> --yes`, never `--all`
 * or `--include-*`), only after delivery's own guards, and only counted once a rescan confirms it is gone.
 * Leased slots are never returned or destroyed here; they are listed with holder, lease time, age and processes.
 */
export async function trimIdleSlots({ worktrees, apply = false, pool, keepIdle, git, now = Date.now(), measure = estimateSize }) {
  const [primary, ...linked] = worktrees;
  const plain = (await canonical(join(primary.path, ".worktrees"))) + sep;
  let outside = false;
  for (const worktree of linked) if (!(await canonical(worktree.path)).startsWith(plain)) outside = true;
  const summary = { inspected: false, total: 0, leased: 0, idle: 0, keepIdle, trimmed: 0 };
  if (!outside) return { summary, slots: [], items: [] };

  const slots = await pool.inspect(primary.path);
  Object.assign(summary, { inspected: true, total: slots.length });
  const items = [];
  const idle = [];
  for (const slot of slots) {
    const processes = Array.isArray(slot.processes) ? slot.processes : [];
    const base = { kind: "slot", name: slot.name ?? null, path: slash(slot.path), processes: processes.map(entry => entry.name ?? String(entry.pid)) };
    if (slot.status === "leased") {
      summary.leased++;
      const leasedAt = slot.leased_at ?? slot.leasedAt ?? null;
      const started = leasedAt ? Date.parse(leasedAt) : NaN;
      items.push(cleanupItem({ ...base, holder: slot.lease_holder || null, leasedAt, branch: slot.branch || null,
        ageSeconds: Number.isNaN(started) ? null : Math.max(0, Math.round((now - started) / 1000)),
        action: "none", result: "unchanged", reasonCode: "leased", reason: "leased by a task; never returned or destroyed by trimming" }));
    } else if (slot.status === "available" && processes.length === 0) {
      idle.push({ slot, base });
    } else {
      const why = slot.status === "available" ? `idle, but ${processes.length} process${processes.length === 1 ? "" : "es"} still run in it` : `treehouse reports it as ${slot.status}`;
      items.push(cleanupItem({ ...base, action: "keep", result: "kept", reasonCode: slot.status === "available" ? "slot-in-use" : `slot-${slot.status}`, reason: why, policy: slot.status === "available" }));
    }
  }
  summary.idle = idle.length;
  idle.sort((left, right) => slotNumber(left.slot) - slotNumber(right.slot));

  const destroying = [];
  for (const [index, { slot, base }] of idle.entries()) {
    if (index < keepIdle) {
      items.push(cleanupItem({ ...base, action: "keep", result: "kept", reasonCode: "warm-reserve", policy: true,
        reason: `one of the ${keepIdle} idle slot${keepIdle === 1 ? "" : "s"} kept warm for the next task (cleanupIdleSlots)` }));
      continue;
    }
    const refusal = await guardSlot(slot.path, git);
    if (refusal) { items.push(cleanupItem({ ...base, action: "keep", result: "kept", ...refusal })); continue; }
    const item = cleanupItem({ ...base, action: "destroy", result: "planned", reasonCode: "idle-excess",
      reason: `idle beyond the ${keepIdle} kept warm; treehouse's safe destroy removes it` });
    items.push(item);
    if (!apply) continue;
    const bytes = await measure(slot.path);
    try {
      await pool.destroySafe(primary.path, slot.path);
      destroying.push({ item, slot, bytes });
    } catch (failure) {
      // Rationale: treehouse's own refusal is a fact about the slot (unmerged, leased meanwhile), kept and named.
      Object.assign(item, { action: "keep", result: "kept", reasonCode: "treehouse-refused", reason: `treehouse refused to destroy it: ${firstLine(failure)}` });
    }
  }
  if (destroying.length) {
    let after = null;
    try { after = await pool.inspect(primary.path); } catch { /* unconfirmed below */ }
    for (const { item, slot, bytes } of destroying) {
      if (after && !after.some(other => samePath(other.path, slot.path))) {
        Object.assign(item, { result: "applied", bytes });
        summary.trimmed++;
      } else {
        Object.assign(item, { result: "failed", reasonCode: "destroy-unconfirmed",
          reason: after ? "treehouse still lists the slot after destroy" : "could not read the pool again to confirm the destroy" });
      }
    }
  }
  return { summary, slots, items };
}

/** Delivery's own guards before treehouse is even asked: a clean checkout, no keep marker, no nested repository. */
async function guardSlot(path, git) {
  try {
    if ((await git(path, ["status", "--porcelain", "--untracked-files=all"])).trim()) return { reasonCode: "uncommitted", reason: "idle, but it has uncommitted or untracked files" };
  } catch (failure) { return { reasonCode: "status-failed", reason: `could not read its status: ${firstLine(failure)}` }; }
  if (await exists(join(path, KEEP_MARKER))) return { reasonCode: "keep-marker", reason: `marked to keep by ${slash(KEEP_MARKER)}`, policy: true };
  const nested = await findNestedRepository(path);
  if (nested) return { reasonCode: "nested-repository", reason: `holds a separate Git repository at ${slash(nested)}` };
  return null;
}

const slotNumber = slot => {
  const number = Number.parseInt(slot.name ?? "", 10);
  return Number.isNaN(number) ? Number.MAX_SAFE_INTEGER : number;
};

/** Bytes under a folder, never following links; null when the walk is cut off by its entry limit or fails. */
export async function estimateSize(root, limit = SIZE_ENTRY_LIMIT) {
  let bytes = 0, seen = 0;
  const stack = [root];
  try {
    while (stack.length) {
      const folder = stack.pop();
      for (const entry of await readdir(folder, { withFileTypes: true })) {
        if (++seen > limit) return null;
        const path = join(folder, entry.name);
        if (entry.isDirectory()) stack.push(path);
        else if (entry.isFile()) bytes += (await lstat(path)).size;
      }
    }
  } catch { return null; }
  return bytes;
}
