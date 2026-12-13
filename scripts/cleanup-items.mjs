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

export function firstLine(error) {
  return String(error?.stderr || error?.message || error).trim().split(/\r?\n/)[0];
}

export const slash = path => (path == null ? null : String(path).replaceAll("\\", "/"));
