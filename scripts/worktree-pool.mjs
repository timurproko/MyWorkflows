import { execFile } from "node:child_process";
import { mkdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, sep } from "node:path";
import { promisify } from "node:util";
import { managedRoot } from "./managed-copy.mjs";
import { canonical, defaultGit, parseWorktrees, samePath } from "./worktree-cleanup.mjs";

const run = promisify(execFile);
const BRANCH = /^(feature|fix|refactor|docs|test|chore|style)\/([a-z0-9][a-z0-9._-]*)$/;
const NAME = /^[a-z0-9][a-z0-9._-]*$/;

/**
 * Pooled worktrees: on a machine with treehouse installed, a task's checkout is a slot leased from
 * its pool instead of a new folder, so dependencies and caches survive from one task to the next.
 *
 * Installing treehouse is the choice to use it. The machine's settings file can turn it off
 * without uninstalling; it is the only switch, read on every run, so there is one answer for every
 * tool on the machine. A machine without treehouse uses plain worktrees, unless the file turns pooling on:
 * then tasks are refused until treehouse works, never quietly given a plain worktree.
 */
// Rationale: the setting lives in the shared workflow's own folder, as a file Git ignores, so the
// machine gets no second folder for one value and the managed copy still fast-forwards cleanly.
export const SETTINGS_FILE = join(managedRoot(), "settings.local.json");
/** Where the setting was kept for a short time; a file found there is moved once. */
export const LEGACY_SETTINGS_FILE = join(homedir(), ".config", "delivery", "settings.json");
const legacyOf = file => (file === SETTINGS_FILE ? LEGACY_SETTINGS_FILE : null);

/** Move a settings file from its earlier place, unless the new place already has one. Never fails a command. */
export async function adoptLegacySettings(file = SETTINGS_FILE, legacy = legacyOf(file)) {
  if (!legacy) return;
  try {
    await readFile(legacy, "utf8");
    try { await readFile(file, "utf8"); } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await mkdir(dirname(file), { recursive: true });
      await rename(legacy, file);
    }
    await rm(legacy, { force: true });
    await rmdir(dirname(legacy));
  } catch { /* nothing to move, or its folder holds other files and stays */ }
}

async function readSettings(file) {
  await adoptLegacySettings(file);
  let text;
  try { text = await readFile(file, "utf8"); } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
  let settings;
  try { settings = JSON.parse(text); } catch { throw new Error(`${file} is not valid JSON`); }
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new Error(`${file} must hold a JSON object`);
  return settings;
}

/** Invariant: only an explicit `false` turns pooling off, so installing treehouse is enough to turn it on. */
export async function readPoolSetting(file = SETTINGS_FILE) {
  return (await readSettings(file)).pooledWorktrees !== false;
}

export async function writePoolSetting(enabled, file = SETTINGS_FILE) {
  await writeSettings(file, { pooledWorktrees: Boolean(enabled) });
}

async function writeSettings(file, values) {
  const settings = { ...await readSettings(file), ...values };
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(settings, null, 2)}\n`);
}

export const DEFAULT_IDLE_SLOTS = 2;

/** How many idle slots cleanup keeps warm in each repository's pool. A value it cannot trust is refused, never coerced. */
export async function readCleanupIdleSlots(file = SETTINGS_FILE) {
  const value = (await readSettings(file)).cleanupIdleSlots;
  if (value === undefined) return DEFAULT_IDLE_SLOTS;
  if (!Number.isInteger(value) || value < 0) throw new Error(`cleanupIdleSlots in ${file} must be a whole number of 0 or more`);
  return value;
}

export async function writeCleanupIdleSlots(count, file = SETTINGS_FILE) {
  if (!Number.isInteger(count) || count < 0) throw new Error("--keep-idle takes a whole number of 0 or more");
  await writeSettings(file, { cleanupIdleSlots: count });
}

/**
 * The machine's one worktree solution, decided before anything is continued or created.
 *
 * Invariant: there is never a silent fallback. An explicit `pooledWorktrees: true` stays pooled when
 * treehouse is missing or broken; without a setting, only a treehouse that is positively not installed
 * means plain, and an installed one that fails its probe is pooled but unavailable. `active` says a
 * task gets a slot now.
 */
export async function poolState({ file = SETTINGS_FILE, pool = defaultPool } = {}) {
  const preference = (await readSettings(file)).pooledWorktrees;
  const probe = pool.probe ? await pool.probe() : probeFromVersion(await pool.version());
  const installed = probe.installed;
  const working = installed && !probe.error;
  let mode, source, available, reason = null;
  if (preference === false) { mode = "plain"; source = "setting"; available = true; }
  else {
    source = preference === true ? "setting" : "auto";
    mode = preference === true || installed ? "pooled" : "plain";
    available = mode === "plain" || working;
    if (!available) reason = installed ? `treehouse is installed but does not answer (${probe.error})` : "pooled worktrees are on, but treehouse is not installed or not on PATH";
  }
  let keepIdle;
  try { keepIdle = await readCleanupIdleSlots(file); } catch { keepIdle = null; }
  return { enabled: preference !== false, installed, version: probe.version ?? null, active: mode === "pooled" && available,
    mode, source, available, reason, keepIdle };
}

const probeFromVersion = version => ({ installed: Boolean(version), version: version ?? null, error: null });

export function formatPool(state) {
  if (state.mode === "pooled" && !state.available) return `pooled worktrees: on; ${state.reason}. Tasks are refused until it works; plain worktrees are never used instead`;
  if (!state.installed) return `pooled worktrees: ${state.enabled ? "on" : "off"}; treehouse is not installed, so plain worktrees are used`;
  const warm = state.active ? `; cleanup keeps ${state.keepIdle ?? "an unreadable number of"} idle slot${state.keepIdle === 1 ? "" : "s"} warm` : "";
  return `pooled worktrees: ${state.enabled ? "on" : "off"} (treehouse ${state.version}); tasks get ${state.active ? "a slot from the treehouse pool" : "a plain worktree"}${warm}`;
}

/**
 * Start, or return to, the checkout of one task and say where it is.
 *
 * A branch that already has a worktree is continued there. Otherwise the checkout is a leased pool
 * slot when pooling is active, else `.worktrees/<name>` in the primary checkout. Either way it is
 * cut from the latest state of `origin`, never from a stale local branch: the default branch, or
 * `base` when one is named. A repository without `origin` is cut from its own branch instead.
 *
 * `detach` names a checkout without a branch, for reading only (an investigation, a review).
 */
export async function startWorktree({ cwd = process.cwd(), branch = null, detach = null, base = null,
  git = defaultGit, pool = defaultPool, file = SETTINGS_FILE } = {}) {
  if (branch && detach) throw new Error("name a branch or a checkout without one, not both");
  const name = detach ? NAME.exec(detach)?.[0] : BRANCH.exec(branch ?? "")?.[2];
  if (!name) throw new Error(detach ? "name the checkout with lowercase letters, digits, dots and dashes"
    : "name the branch as type/short-description, with type feature, fix, refactor, docs, test, chore or style");
  const worktrees = parseWorktrees(await git(cwd, ["worktree", "list", "--porcelain"]));
  const primary = worktrees[0];
  if (!primary) throw new Error("not inside a Git repository");
  const plainPath = join(primary.path, ".worktrees", name);
  const plainReal = await canonical(plainPath);
  const linked = [];
  for (const worktree of worktrees.slice(1)) linked.push({ ...worktree, real: await canonical(worktree.path) });
  // Invariant: a branch is found wherever its checkout is; a checkout without one only by its plain folder.
  const state = await poolState({ file, pool });
  if (!state.available) throw new Error(`${state.reason}; fix treehouse, or turn pooling off with \`delivery pool off\``);
  const existing = linked.find(worktree => (branch ? worktree.branch === branch : samePath(worktree.real, plainReal)));
  if (existing) {
    const inPlain = existing.real.startsWith((await canonical(join(primary.path, ".worktrees"))) + sep);
    // Rationale: on a pooled machine an unreadable pool refuses the start; it never makes the checkout plain.
    const pooled = !inPlain && state.mode === "pooled"
      && (await (pool.inspect ?? pool.slots).call(pool, primary.path)).some(slot => samePath(slot.path, existing.real));
    // Invariant: one solution per machine; a checkout in the other place is named, never adopted or moved.
    const where = existing.path.replaceAll("\\", "/");
    if (state.mode === "pooled" && !pooled) {
      throw new Error(`${branch ?? detach} already has a checkout outside the treehouse pool, at ${where}, but this machine uses pooled worktrees. Publish what it holds, then \`delivery finish ${where}\` or \`delivery cleanup\`; it is never moved`);
    }
    if (state.mode === "plain" && !inPlain) {
      throw new Error(`${branch ?? detach} already has a checkout outside .worktrees/, at ${where}, but this machine uses plain worktrees. Publish what it holds, then \`delivery finish ${where}\`; it is never moved`);
    }
    return { path: existing.path, branch, created: false, pooled };
  }

  const hasBranch = Boolean(branch) && await succeeds(git, primary.path, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
  if (state.mode === "pooled") {
    // Rationale: treehouse fetches origin itself and cuts the slot from the default branch, or from `base`.
    const path = await pool.lease(primary.path, { branch: hasBranch ? null : branch, base });
    if (hasBranch) await git(path, ["checkout", "--quiet", branch]);
    return { path, branch, created: true, pooled: true };
  }
  if (hasBranch) await git(primary.path, ["worktree", "add", "--quiet", plainPath, branch]);
  else {
    const from = await startingPoint(git, primary.path, base);
    await git(primary.path, ["worktree", "add", "--quiet", ...(branch ? ["--no-track", "-b", branch] : ["--detach"]), plainPath, from]);
  }
  return { path: plainPath, branch, created: true, pooled: false };
}

/** The commit a new checkout starts from: freshly fetched from `origin`, or local when there is no `origin`. */
async function startingPoint(git, primary, base) {
  if (!await succeeds(git, primary, ["remote", "get-url", "origin"])) {
    return base ?? ((await git(primary, ["rev-parse", "--abbrev-ref", "HEAD"])).trim() || "HEAD");
  }
  const name = base ?? await defaultBranch(git, primary);
  await git(primary, ["fetch", "--quiet", "origin", name]);
  return `origin/${name}`;
}

async function defaultBranch(git, primary) {
  const read = async () => (await git(primary, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"])).trim().replace(/^origin\//, "");
  try { return await read(); } catch { /* not recorded in this clone yet */ }
  try { await git(primary, ["remote", "set-head", "origin", "--auto"]); return await read(); } catch {
    throw new Error("could not tell the default branch of origin; `git remote set-head origin --auto` records it");
  }
}

async function succeeds(git, cwd, args) {
  try { await git(cwd, args); return true; } catch { return false; }
}

const treehouse = (cwd, args) => run("treehouse", args, { cwd, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });

/** The pool as the delivery commands use it. Tests pass their own; this one asks treehouse. */
export const defaultPool = {
  /** Installed or not, and whether it answers: ENOENT is "not installed", any other failure is a broken tool. */
  async probe() {
    try {
      const version = (await treehouse(process.cwd(), ["--version"])).stdout.trim().split(/\s+/).at(-1) || null;
      return version ? { installed: true, version, error: null } : { installed: true, version: null, error: "it printed no version" };
    } catch (error) {
      if (error?.code === "ENOENT") return { installed: false, version: null, error: null };
      return { installed: true, version: null, error: String(error?.stderr || error?.message || error).trim().split(/\r?\n/)[0] };
    }
  },
  async version() {
    return (await this.probe()).version;
  },
  // Invariant: no treehouse, or a repository without a pool, means no slots; plain worktrees stay plain.
  async slots(cwd) {
    try { return await this.inspect(cwd); } catch { return []; }
  },
  /** The pool's slots, or an error: for a decision that deletes or refuses, an unreadable pool is never an empty one. */
  async inspect(cwd) {
    const listed = JSON.parse((await treehouse(cwd, ["status", "--json"])).stdout);
    if (!Array.isArray(listed)) throw new Error("treehouse status --json did not print a list of slots");
    return await Promise.all(listed.map(async slot => {
      if (!slot || typeof slot.path !== "string" || typeof slot.status !== "string") throw new Error("treehouse status --json printed a slot without a path or status");
      return { ...slot, path: await canonical(slot.path) };
    }));
  },
  /** Strict, target-only view for scoped completion. Older Treehouse can only LIST the pool. */
  async scopedReturn(cwd) {
    const invoke = (args, timeout) => run("treehouse", args, {
      cwd, timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, TREEHOUSE_NO_UPDATE_CHECK: "1" },
    });
    const help = async command => (await invoke([command, "--help"], 3000)).stdout;
    const [statusHelp, returnHelp] = await Promise.all([help("status"), help("return")]);
    const flag = (helpText, name) => new RegExp(`^\\s*--${name}(?:\\s|$)`, "m").test(helpText);
    if (!flag(returnHelp, "if-lease-id")) throw new Error("Treehouse does not support lease-guarded return");
    const targeted = flag(statusHelp, "path");
    const refuseBusy = flag(returnHelp, "refuse-if-busy");
    return {
      async status(path, timeout = 3000) {
        const { stdout, stderr } = await invoke(["status", "--json", ...(targeted ? ["--path", path] : [])], timeout);
        // v3.1.8 warns on stderr when a process scan fails, but a leased row can still have processes: [].
        if (stderr.trim()) throw new Error("Treehouse status warned; process scan is unverified");
        const value = JSON.parse(stdout);
        const rows = Array.isArray(value) ? value : targeted && value ? [value] : null;
        if (!rows || rows.some(row => typeof row?.path !== "string")) throw new Error("invalid Treehouse status");
        const hits = [];
        for (const row of rows) if (samePath(await canonical(row.path), path)) hits.push(row);
        if (hits.length > 1) throw new Error("ambiguous Treehouse slot path");
        return hits[0] ?? null;
      },
      async giveBack(path, leaseId) {
        const child = invoke(["return", "--if-lease-id", leaseId, ...(refuseBusy ? ["--refuse-if-busy"] : []), path]);
        // No force, and never consent to a dirty-checkout prompt.
        child.child.stdin.end();
        await child;
      },
    };
  },
  async lease(cwd, { branch = null, base = null } = {}) {
    const { stdout } = await treehouse(cwd, ["get", "--lease", "--json", ...(branch ? ["-b", branch] : []), ...(base ? ["--base", base] : [])]);
    const path = JSON.parse(stdout).path;
    if (!path) throw new Error("treehouse gave no slot");
    return path;
  },
  async giveBack(path, { force = false } = {}) {
    await treehouse(path, ["return", ...(force ? ["--force"] : []), path]);
  },
  /**
   * Remove one idle slot with treehouse's safe destroy: no --all, no --include-* flag. Treehouse removes
   * it only when it is merged, clean, idle and unleased, and refuses (non-zero) otherwise.
   */
  async destroySafe(cwd, path) {
    return (await treehouse(cwd, ["destroy", path, "--yes"])).stdout;
  },
};
