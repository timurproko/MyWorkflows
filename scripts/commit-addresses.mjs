// Commits name people only by GitHub no-reply addresses: as author, as committer and in trailers such as
// Co-authored-by or Signed-off-by (docs/commit-addresses.md). Two gates share this rule: a clone's pre-push hook
// (`delivery pre-push`) and the required Delivery check on a pull request. Their messages name commits and fields,
// never an address, so a refusal copied into a log or a public thread publishes nothing.
import { execFileSync } from "node:child_process";

/** Commits authored before this instant predate the rule; they stay as they are and hold no push or merge. */
export const RULE_SINCE = Date.parse("2026-12-30T12:00:00Z");
export const RULE_URL = "https://github.com/timurproko/MyWorkflows/blob/main/docs/commit-addresses.md";

const NO_REPLY = /^[^\s@<>]+@users\.noreply\.github\.com$/i;
// GitHub's own addresses, never a person's: the committer of commits made in its web interface, and the
// Signed-off-by trailer Dependabot writes.
const GITHUB_OWN = new Set(["noreply@github.com", "support@github.com"]);
const ZERO = /^0+$/;
const TRAILER = /^[A-Za-z][A-Za-z0-9-]*:[^\n]*<([^<>\s]+@[^<>\s]+)>/gm;
// GitHub lists at most this many commits of a pull request; the rest cannot be read through that list.
const PULL_COMMITS_LISTED = 250;

export const allowedAddress = address => NO_REPLY.test(address) || GITHUB_OWN.has(address.toLowerCase());

/** The fields of one commit that name someone by another address, in the order author, committer, trailer. */
export function brokenFields({ author, committer, message }) {
  const broken = [];
  if (!allowedAddress(author)) broken.push("author");
  if (!allowedAddress(committer)) broken.push("committer");
  if ([...message.matchAll(TRAILER)].some(([, address]) => !allowedAddress(address))) broken.push("trailer");
  return broken;
}

/** The `<local ref> <local oid> <remote ref> <remote oid>` lines git gives a pre-push hook. */
export function parseUpdates(text) {
  return text.split(/\r?\n/).filter(line => line.trim()).map(line => {
    const [localRef, localOid, remoteRef, remoteOid] = line.trim().split(/\s+/);
    if (!localOid || !remoteOid) throw new Error("Unreadable push description");
    return { localRef, localOid, remoteRef, remoteOid };
  });
}

// The hook's own environment is kept: it names the repository being pushed from, which is the one to read.
const git = (repo, args) => execFileSync("git", ["-C", repo, ...args], {
  encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
});

function known(repo, oid) {
  try { git(repo, ["cat-file", "-e", `${oid}^{commit}`]); return true; } catch { return false; }
}

/**
 * The commits a push would add to `remote` that break the rule, each with the fields that do. Commits the remote
 * already has are not read again.
 */
export function refusedCommits(repo, remote, updates, { since = RULE_SINCE } = {}) {
  const tips = updates.filter(update => !ZERO.test(update.localOid)).map(update => update.localOid);
  if (!tips.length) return [];
  const had = updates.filter(update => !ZERO.test(update.remoteOid) && known(repo, update.remoteOid)).map(update => `^${update.remoteOid}`);
  const log = git(repo, ["log", "-z", "--format=%H%x00%at%x00%ae%x00%ce%x00%B", ...tips, ...had, "--not", `--remotes=${remote}`, "--"]);
  const fields = log.split("\0");
  const refused = [];
  for (let index = 0; index + 4 < fields.length; index += 5) {
    const [commit, authored, author, committer, message] = fields.slice(index, index + 5);
    if (Number(authored) * 1000 < since) continue;
    const broken = brokenFields({ author, committer, message });
    if (broken.length) refused.push({ commit: commit.trim(), fields: broken });
  }
  return refused;
}

export function refusal(refused) {
  return [
    "Push refused: these commits name someone by an address that is not a GitHub no-reply address:",
    ...refused.map(({ commit, fields }) => `  ${commit.slice(0, 12)} ${fields.join(", ")}`),
    "Use your no-reply address, <id>+<login>@users.noreply.github.com, shown under Emails in your GitHub settings:",
    "  git config user.email <id>+<login>@users.noreply.github.com",
    "GIT_AUTHOR_EMAIL and GIT_COMMITTER_EMAIL, where set, win over that setting. Then rewrite those commits,",
    "for example with git rebase --exec \"git commit --amend --no-edit --reset-author\" <base>, and fix any trailer.",
    `The rule: ${RULE_URL}`,
  ].join("\n");
}

/** `delivery pre-push`: what a pre-push hook runs on the push git describes. Returns its exit code and message. */
export function prePush({ cwd = process.cwd(), remote = "origin", input }) {
  try {
    const refused = refusedCommits(cwd, remote, parseUpdates(input));
    return refused.length ? { exitCode: 1, message: refusal(refused) } : { exitCode: 0, message: null };
  } catch {
    // Git's own errors can quote private paths; the gate fails closed without repeating them.
    return { exitCode: 1, message: "Push refused: the commit address check could not read the commits being pushed." };
  }
}

/**
 * The Delivery check's half of the rule: the pull request's commits, as GitHub lists them, that break it.
 * Returns `null` when none does, otherwise one bounded detail naming each commit and field.
 */
export async function inspectCommitAddresses(reader, pull, { since = RULE_SINCE } = {}) {
  const commits = await reader.pages(`/pulls/${pull.number}/commits`, PULL_COMMITS_LISTED);
  const found = [];
  for (const entry of commits) {
    const commit = entry?.commit ?? {};
    // An unreadable date is checked, not skipped: only a commit shown to predate the rule is let through.
    if (Date.parse(commit.author?.date ?? "") < since) continue;
    const fields = brokenFields({ author: String(commit.author?.email ?? ""), committer: String(commit.committer?.email ?? ""),
      message: String(commit.message ?? "") });
    if (fields.length) found.push(`${String(entry?.sha ?? "").slice(0, 12)} ${fields.join(", ")}`);
  }
  if (Number.isSafeInteger(pull.commits) && pull.commits > commits.length) {
    found.push(`${pull.commits - commits.length} more commits than GitHub lists could not be read`);
  }
  if (found.length === 0) return null;
  const shown = found.slice(0, 5).join("; ");
  return found.length > 5 ? `${shown}; and ${found.length - 5} more` : shown;
}
