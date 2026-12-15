/**
 * One resource in a cleanup report. Every field is always present, so a JSON reader never has to guess
 * whether a missing key means "unknown" or "not applicable": both are null.
 */
export function cleanupItem(fields) {
  return {
    kind: null, name: null, path: null, head: null, upstream: null, lastCommitAt: null, pull: null,
    extraCommits: null, action: "keep", result: "kept", reasonCode: null, reason: null, ahead: null, behind: null,
    bytes: null, policy: false, ...fields,
  };
}

/** A busy keep is pending work, not a policy exemption. Use only Treehouse's PID and name fields. */
export function busySlot(entries) {
  const processes = entries.filter(entry => Number.isSafeInteger(entry?.pid) && entry.pid > 0).map(({ pid, name }) => ({
    pid, name: (typeof name === "string" ? name.split(/[\\/]/).at(-1).replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "").slice(0, 120) : "") || "unknown",
  }));
  const holders = processes.map(({ pid, name }) => `${name} (PID ${pid})`).join(", ");
  return { action: "keep", result: "deferred", reasonCode: "slot-in-use", policy: false, processes,
    reason: `the slot is in use${holders ? ` (${holders})` : ""}; run cleanup again when it is idle` };
}

export function firstLine(error) {
  return String(error?.stderr || error?.message || error).trim().split(/\r?\n/)[0];
}

export const slash = path => (path == null ? null : String(path).replaceAll("\\", "/"));
