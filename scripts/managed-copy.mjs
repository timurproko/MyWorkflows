import { execFile } from "node:child_process";
import { lstat, realpath, rm, stat, utimes } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { managedGitEnvironment } from "./git-environment.mjs";

const run = promisify(execFile);
export const SOURCE_URL = "https://github.com/timurproko/MyWorkflows.git";
const UPDATE_INTERVAL_MS = 60 * 60 * 1000;
const STAMP = "FETCH_HEAD";

/** The one place every agent and command on a machine reads the shared workflow from. */
export function managedRoot(home = homedir()) {
  return join(home, ".workflow");
}

/** Where earlier versions kept the managed copy. */
export function legacyRoot(home = homedir()) {
  return join(home, ".config", "git-workflows");
}

/** Remove the earlier location once nothing points at it. Returns a report line, or `null` when there was none. */
export async function removeLegacyCopy({ home = homedir() } = {}) {
  const legacy = legacyRoot(home);
  if (!await stat(legacy).catch(() => null)) return null;
  try {
    await rm(legacy, { recursive: true, force: true, maxRetries: 3 });
    return `removed the earlier copy ${legacy}`;
  } catch (error) {
    return `could not remove the earlier copy ${legacy} (${error.code ?? error.message}); delete it by hand`;
  }
}

/** The checkout this file runs from. */
export function currentRoot() {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..");
}

const pathKey = path => process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
const same = (left, right) => pathKey(left) === pathKey(right);

/** Clone the managed copy when it is missing, otherwise fast-forward it. Returns one report line. */
export async function ensureManagedCopy({ home = homedir(), url = SOURCE_URL, git = defaultGit } = {}) {
  const root = managedRoot(home);
  if (await stat(join(root, ".git")).catch(() => null)) {
    await synchronize(git, root);
    return `updated ${root}`;
  }
  await git(dirname(root), ["clone", "--quiet", url, root]);
  return `downloaded ${root}`;
}

/**
 * Keep the managed copy current without slowing every command: fast-forward it at most once an hour,
 * only when this process runs from it. A development clone is never touched, and a failure (offline,
 * no access) is reported in one line and never blocks the command. Local edits in the managed copy are discarded.
 */
export async function refreshManagedCopy({ home = homedir(), root = currentRoot(), now = Date.now(), force = false,
  git = defaultGit, refreshSkills = refreshOpenspecSkills, installOpenspec = installPinned } = {}) {
  if (!same(root, managedRoot(home))) return force ? "not the managed copy; nothing to update" : null;
  const stamp = join(root, ".git", STAMP);
  const last = (await stat(stamp).catch(() => null))?.mtimeMs ?? 0;
  if (!force && now - last < UPDATE_INTERVAL_MS) return null;
  try {
    const before = (await git(root, ["rev-parse", "HEAD"])).trim();
    await synchronize(git, root);
    // Rationale: a fetch that brings nothing may leave the stamp untouched, which would retry on every command.
    await utimes(stamp, new Date(now), new Date(now)).catch(() => {});
    const after = (await git(root, ["rev-parse", "HEAD"])).trim();
    const openspecNotes = await installOpenspec({ root });
    const skillNotes = await refreshSkills({ home, root });
    const update = before === after ? (force ? "already up to date" : null) : `shared workflow updated to ${after.slice(0, 7)}`;
    return [update, ...openspecNotes, ...skillNotes].filter(Boolean).join("\n") || null;
  } catch (error) {
    return `shared workflow not updated: ${String(error.stderr ?? error.message).trim().split("\n")[0]}`;
  }
}

/**
 * Install the pinned OpenSpec when the installed one differs, on every refresh and not only when the head moved,
 * so a failed earlier install is retried. A failure is one line and keeps the version already installed.
 */
export async function installPinned({ root, run }) {
  const { installPinnedOpenspec, installedOpenspecVersion } = await import("./install.mjs");
  try {
    return [await installPinnedOpenspec(root, run ? { run } : {})].filter(Boolean);
  } catch (error) {
    const kept = await installedOpenspecVersion(root).catch(() => null);
    return [`pinned OpenSpec not installed: ${String(error.stderr ?? error.message).trim().split("\n")[0]}; ${kept ? `keeping ${kept}` : "none installed"}`];
  }
}

async function refreshOpenspecSkills(options) {
  const { installOpenspecSkills } = await import("./install.mjs");
  return (await installOpenspecSkills(options)).filter(line => !line.startsWith("already linked"));
}

// Invariant: only this standalone clone's own worktree AND metadata may be reset. A correct cwd or even
// --show-toplevel alone is not proof: foreign Git metadata can still materialize its tree into that cwd.
async function assertManagedIdentity(git, root) {
  const canonicalRoot = await realpath(root);
  const metadata = join(root, ".git");
  if (!(await lstat(metadata)).isDirectory() || !same(await realpath(metadata), join(canonicalRoot, ".git"))) {
    throw new Error("managed checkout identity mismatch: .git must be the managed root's own directory");
  }
  const identity = (await git(root, ["rev-parse", "--path-format=absolute", "--show-toplevel",
    "--absolute-git-dir", "--git-common-dir"])).trim().split(/\r?\n/);
  if (identity.length !== 3 || identity.some(path => !path.trim())) {
    throw new Error("managed checkout identity mismatch: incomplete Git identity");
  }
  const [worktree, gitDir, commonDir] = await Promise.all(identity.map(path => realpath(path)));
  if (!same(worktree, canonicalRoot) || !same(gitDir, join(canonicalRoot, ".git")) || !same(commonDir, gitDir)) {
    throw new Error("managed checkout identity mismatch: worktree or Git metadata belongs elsewhere");
  }
}

// The managed copy is a mirror, never a place to edit. Local tool edits must not block its own update.
async function synchronize(git, root) {
  await assertManagedIdentity(git, root);
  await git(root, ["fetch", "--quiet", "origin"]);
  await assertManagedIdentity(git, root);
  await git(root, ["reset", "--hard", "--quiet", "@{upstream}"]);
}

async function defaultGit(cwd, args) {
  return (await run("git", args, { cwd, env: managedGitEnvironment(), windowsHide: true, timeout: 60_000 })).stdout;
}
