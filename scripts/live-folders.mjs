import { constants } from "node:fs";
import { lstat, mkdir, open, opendir, realpath, rename, rmdir, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { hostname, userInfo } from "node:os";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { managedGitEnvironment } from "./git-environment.mjs";
import { cleanupItem } from "./cleanup-items.mjs";
import { isLiveAppSegment, readAcceptedRepositoryRules } from "./repository-rules.mjs";

export const LIVE_MARKER = ".delivery-live";
export const MAX_LIVE_MS = 24 * 60 * 60 * 1000;
const EXCLUDE_BLOCK = "# delivery live markers (local only)\n.delivery-live\n# end delivery live markers\n";
const exec = promisify(execFile);
const same = (a, b) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
const inside = (root, path) => { const part = relative(root, path); return part !== "" && part !== ".." && !part.startsWith(`..${sep}`) && !isAbsolute(part); };
const present = async path => { try { return await lstat(path); } catch (error) { if (error.code === "ENOENT") return null; throw error; } };
const identity = stat => `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`;
const json = value => `${JSON.stringify(value, null, 2)}\n`;

export async function liveGit(cwd, args) {
  return (await exec("git", ["-C", cwd, ...args], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
    env: { ...managedGitEnvironment(), GIT_OPTIONAL_LOCKS: "0" } })).stdout.trim();
}

export function liveDuration(value = "8h") {
  const match = /^([1-9]\d*)(m|h)$/.exec(value);
  const ms = match ? Number(match[1]) * (match[2] === "h" ? 3600000 : 60000) : NaN;
  if (!Number.isSafeInteger(ms) || ms > MAX_LIVE_MS) throw new Error("--for must be a positive whole duration in m or h, at most 24h (default 8h)");
  return ms;
}

async function directory(path) {
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || !same(await realpath(path), path)) throw new Error(`redirected or non-directory path: ${path}`);
  return stat;
}

/** No inherited Git selectors, linked worktrees, bare repos or redirected metadata. Reads only. */
export async function liveContext({ cwd = process.cwd(), git = liveGit } = {}) {
  const input = resolve(cwd);
  if (!same(await realpath(input), input)) throw new Error("live commands refuse a redirected checkout path");
  const root = resolve((await git(input, ["rev-parse", "--show-toplevel"])).trim());
  await directory(root);
  const gitDir = join(root, ".git");
  const stat = await directory(gitDir);
  const actual = resolve((await git(root, ["rev-parse", "--absolute-git-dir"])).trim());
  const common = resolve(root, (await git(root, ["rev-parse", "--git-common-dir"])).trim());
  const listing = await git(root, ["worktree", "list", "--porcelain", "-z"]);
  const primary = listing.split("\0").find(line => line.startsWith("worktree "))?.slice("worktree ".length);
  if (!primary || !same(resolve(primary.trim()), root) || !same(actual, gitDir) || !same(common, gitDir)) {
    throw new Error("live commands require the primary checkout and its own Git metadata");
  }
  return { root, gitDir, repositoryId: identity(stat), stateDir: join(gitDir, "delivery-live"), git };
}

function lexicalFolder(ctx, folder, cwd = ctx.root) {
  if (typeof folder !== "string" || folder.split(/[\\/]/).includes("..")) throw new Error("name a folder without traversal");
  const path = resolve(cwd, folder);
  if (!inside(ctx.root, path)) throw new Error("a live folder must be a proper descendant of the primary checkout");
  if (relative(ctx.root, path).split(sep).some(part => [".git", LIVE_MARKER].includes(part.toLowerCase()))) throw new Error("Git metadata and reserved marker paths cannot be live folders");
  return path;
}

/** Validate every component; never follow a junction, a nested repo or a sibling-prefix path. */
async function folderPath(ctx, folder, cwd = ctx.root, { allowMissing = false } = {}) {
  const path = lexicalFolder(ctx, folder, cwd);
  await directory(ctx.root);
  const ancestors = [ctx.root];
  let current = ctx.root;
  for (const part of relative(ctx.root, path).split(sep)) {
    current = join(current, part);
    if (allowMissing && !(await present(current))) {
      // Only lstat ENOENT qualifies. Recheck every existing ancestor before trusting absence;
      // a dangling junction, nested repo, ENOTDIR or permission/read error must never qualify.
      for (const ancestor of ancestors) {
        await directory(ancestor);
        if (!same(ancestor, ctx.root) && await present(join(ancestor, ".git"))) throw new Error("live scope cannot cross a nested Git repository or linked worktree");
      }
      if (await present(current)) throw new Error("live scope changed while verifying absence");
      return null;
    }
    await directory(current);
    if (await present(join(current, ".git"))) throw new Error("live scope cannot cross a nested Git repository or linked worktree");
    ancestors.push(current);
  }
  return path;
}

async function regularText(path) {
  const before = await lstat(path);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > 128 * 1024) throw new Error(`not a safe regular local file: ${path}`);
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    if (identity(await handle.stat()) !== identity(before)) throw new Error("local file identity changed while reading");
    return { text: await handle.readFile("utf8"), identity: identity(before) };
  } finally { await handle.close(); }
}

async function load(ctx) {
  const stat = await present(ctx.stateDir);
  if (!stat) return { version: 1, entries: [] };
  await directory(ctx.stateDir);
  const path = join(ctx.stateDir, "state.json");
  if (!(await present(path))) return { version: 1, entries: [] };
  let state;
  try { state = JSON.parse((await regularText(path)).text); }
  catch { throw new Error("unreadable live-folder registry; left for a person"); }
  if (state?.version !== 1 || !Array.isArray(state.entries) || state.entries.some(entry => !entry || typeof entry.folder !== "string")
    || new Set(state.entries.map(entry => process.platform === "win32" ? entry.folder.toLowerCase() : entry.folder)).size !== state.entries.length) {
    throw new Error("unreadable live-folder registry; left for a person");
  }
  return state;
}

async function save(ctx, state) {
  await directory(ctx.stateDir);
  const temporary = join(ctx.stateDir, `state-${randomUUID()}.tmp`);
  await writeFile(temporary, json(state), { flag: "wx", mode: 0o600 });
  try { await rename(temporary, join(ctx.stateDir, "state.json")); }
  finally { await unlink(temporary).catch(error => { if (error.code !== "ENOENT") throw error; }); }
}

async function locked(ctx, action) {
  if (!(await present(ctx.stateDir))) await mkdir(ctx.stateDir, { mode: 0o700 }).catch(error => { if (error.code !== "EEXIST") throw error; });
  await directory(ctx.stateDir);
  const lock = join(ctx.stateDir, "lock");
  try { await mkdir(lock, { mode: 0o700 }); }
  catch (error) { if (error.code === "EEXIST") throw new Error("live-folder operation locked; retry after its owner ends (a stale lock needs a person)"); throw error; }
  try { return await action(await load(ctx)); }
  finally { await rmdir(lock); }
}

function validReceipt(ctx, entry) {
  const created = Date.parse(entry.createdAt), expires = Date.parse(entry.expiresAt);
  return isAbsolute(entry.folder) && inside(ctx.root, entry.folder) && same(resolve(entry.folder), entry.folder)
    && entry.version === 1 && typeof entry.id === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(entry.id)
    && same(entry.repository ?? "", ctx.root) && same(entry.commonDir ?? "", ctx.gitDir) && entry.repositoryId === ctx.repositoryId
    && typeof entry.owner?.name === "string" && typeof entry.owner?.host === "string"
    && Number.isFinite(created) && Number.isFinite(expires) && expires > created && expires - created <= MAX_LIVE_MS
    && new Date(created).toISOString() === entry.createdAt && new Date(expires).toISOString() === entry.expiresAt;
}
const markerData = entry => Object.fromEntries(Object.entries(entry).filter(([key]) => key !== "revoked"));

async function inspect(ctx, folder, entry, now) {
  const base = { folder, state: "unexplained", owner: null, createdAt: null, expiresAt: null };
  try {
    if (await folderPath(ctx, folder, ctx.root, { allowMissing: true }) === null) return { ...base, state: entry ? "missing" : "off" };
    const path = join(folder, LIVE_MARKER);
    if (!(await present(path))) return { ...base, state: entry ? "missing" : "off" };
    if (!entry || !validReceipt(ctx, entry)) return base;
    const file = await regularText(path);
    if (file.text !== json(markerData(entry))) return base;
    const rel = relative(ctx.root, path).split(sep).join("/");
    if ((await ctx.git(ctx.root, ["ls-files", "--", rel])).trim()) return base;
    await ctx.git(ctx.root, ["check-ignore", "--no-index", "--quiet", "--", rel]);
    const detail = { ...base, owner: entry.owner, createdAt: entry.createdAt, expiresAt: entry.expiresAt };
    if (entry.revoked) return { ...detail, state: "revoked" };
    if (!Number.isFinite(now) || Date.parse(entry.createdAt) > now) return base;
    return { ...detail, state: Date.parse(entry.expiresAt) <= now ? "expired" : "active" };
  } catch { return base; }
}

export async function liveStatus({ cwd = process.cwd(), folder = null, now = Date.now(), git = liveGit } = {}) {
  const ctx = await liveContext({ cwd, git });
  const state = await load(ctx);
  const paths = folder === null ? state.entries.map(entry => entry.folder) : [lexicalFolder(ctx, folder, cwd)];
  const folders = await Promise.all(paths.map(path => inspect(ctx, path, state.entries.find(entry => same(entry.folder, path)), now)));
  if (folder === null) for (const marker of await discoveredMarkers(ctx)) {
    const scope = dirname(marker);
    if (!paths.some(path => same(path, scope))) folders.push({ folder: scope, state: "unexplained", owner: null, createdAt: null, expiresAt: null });
  }
  return { version: 1, repository: ctx.root, folders };
}

async function ignoreMarker(ctx, path) {
  await directory(join(ctx.gitDir, "info"));
  const exclude = join(ctx.gitDir, "info", "exclude");
  const before = await present(exclude) ? (await regularText(exclude)).text : "";
  if (!before.includes(EXCLUDE_BLOCK)) {
    // Under our lock; append only, preserving existing bytes, with no tracked config change.
    const handle = await open(exclude, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0), 0o600);
    try { await handle.writeFile(`${before && !before.endsWith("\n") ? "\n" : ""}${EXCLUDE_BLOCK}`); }
    finally { await handle.close(); }
  }
  const rel = relative(ctx.root, path).split(sep).join("/");
  if ((await ctx.git(ctx.root, ["ls-files", "--", rel])).length) throw new Error("a tracked live marker cannot enable live mode; remove it from publication first");
  try { await ctx.git(ctx.root, ["check-ignore", "--no-index", "--quiet", "--", rel]); }
  catch { throw new Error("marker is not effectively ignored; repository negation must not be overridden automatically"); }
}

/** Revoke the receipt before unlinking, keeping a recoverable revoked receipt on failure. */
async function revoke(ctx, state, entry) {
  if (!validReceipt(ctx, entry)) throw new Error("unverified live receipt; no file removed");
  entry.revoked = true;
  await save(ctx, state);
  if (await folderPath(ctx, entry.folder, ctx.root, { allowMissing: true }) !== null) {
    const path = join(entry.folder, LIVE_MARKER);
    const file = await present(path) ? await regularText(path) : null;
    if (file && file.text !== json(markerData(entry))) throw new Error("unexplained or replaced marker; no file removed");
    if (file) {
      const current = await regularText(path);
      if (current.identity !== file.identity || current.text !== file.text) throw new Error("marker changed during revocation; no file removed");
      await unlink(path);
    }
  }
  // A verified-absent scope needs only receipt removal, never directory recreation or source deletion.
  state.entries = state.entries.filter(other => other !== entry);
  await save(ctx, state);
}

export async function liveOn({ cwd = process.cwd(), folder, duration, now = Date.now(), git = liveGit, owner } = {}) {
  const ms = liveDuration(duration);
  if (!Number.isFinite(now)) throw new Error("invalid activation time");
  const ctx = await liveContext({ cwd, git });
  const path = await folderPath(ctx, folder, cwd);
  return locked(ctx, async state => {
    if (state.entries.some(entry => !validReceipt(ctx, entry))) throw new Error("unverified live registry; inspect status before any new activation");
    for (const entry of [...state.entries]) {
      if (entry.revoked || Date.parse(entry.expiresAt) <= now || await folderPath(ctx, entry.folder, ctx.root, { allowMissing: true }) === null) await revoke(ctx, state, entry);
    }
    for (const entry of state.entries) if (same(entry.folder, path) || inside(entry.folder, path) || inside(path, entry.folder)) throw new Error("overlapping live authorization already exists; status/off before a new explicit request");
    let ancestor = path;
    while (!same(ancestor, ctx.root)) {
      if (await present(join(ancestor, LIVE_MARKER))) throw new Error("existing or unexplained marker; not overwritten");
      ancestor = dirname(ancestor);
    }
    const marker = join(path, LIVE_MARKER);
    await ignoreMarker(ctx, marker);
    const configured = async key => { try { return (await git(ctx.root, ["config", "--get", key])).trim(); } catch { return ""; } };
    const entry = { version: 1, id: randomUUID(), repository: ctx.root, commonDir: ctx.gitDir, repositoryId: ctx.repositoryId, folder: path,
      owner: owner ?? { name: await configured("user.name") || userInfo().username, email: await configured("user.email"), host: hostname() },
      createdAt: new Date(now).toISOString(), expiresAt: new Date(now + ms).toISOString() };
    state.entries.push(entry);
    await save(ctx, state);
    try { await writeFile(marker, json(entry), { flag: "wx", mode: 0o600 }); }
    catch (error) { entry.revoked = true; await save(ctx, state); throw error; }
    return { version: 1, repository: ctx.root, folders: [await inspect(ctx, path, entry, now)] };
  });
}

export async function liveOff({ cwd = process.cwd(), folder, now = Date.now(), git = liveGit } = {}) {
  const ctx = await liveContext({ cwd, git });
  const path = lexicalFolder(ctx, folder, cwd);
  return locked(ctx, async state => {
    const entry = state.entries.find(candidate => same(candidate.folder, path));
    if (entry) await revoke(ctx, state, entry);
    else {
      if (await folderPath(ctx, path, ctx.root, { allowMissing: true }) !== null && await present(join(path, LIVE_MARKER))) throw new Error("unexplained marker; left for a person");
    }
    return { version: 1, repository: ctx.root, folders: [await inspect(ctx, path, null, now)] };
  });
}

/** Resolve an app name under accepted policy. Read-only: this does not create, renew or adopt a marker. */
export async function resolveLiveApp({ cwd = process.cwd(), app, readPolicy = readAcceptedRepositoryRules, git = liveGit } = {}) {
  if (!isLiveAppSegment(app)) throw new Error("name one exact app folder segment (no paths, aliases or globbing)");
  const { root, source, policy } = await readPolicy({ cwd });
  const candidates = policy.live.defaultFolders;
  const answer = (state, folder = null) => ({ version: 1, repository: root, source, app, state, folder });
  if (!candidates.length) return answer("disabled");
  const ctx = await liveContext({ cwd, git });
  if (!same(resolve(root), ctx.root)) throw new Error("accepted policy does not belong to this primary checkout");
  const matches = [];
  for (const template of candidates) {
    const relativePath = template.replace(/\{app\}$/, app);
    const folder = await folderPath(ctx, relativePath, ctx.root, { allowMissing: true });
    if (!folder) continue;
    if (relative(await realpath(ctx.root), await realpath(folder)).split(sep).join("/") !== relativePath) {
      throw new Error("app folder spelling does not match the canonical path");
    }
    matches.push(folder);
  }
  return matches.length === 1 ? answer("matched", matches[0]) : answer(matches.length ? "ambiguous" : "missing");
}

/** Recheck before each edit/command; exact live scope must be authorized, never inferred from a marker alone. */
export async function liveEligibility({ cwd = process.cwd(), folder, briefLive = false, ...options } = {}) {
  if (!briefLive) return false;
  const result = await liveStatus({ cwd, folder, ...options });
  return result.folders.length === 1 && result.folders[0].state === "active";
}

/** Discover reserved components, including empty ignored directories, without adopting/removing them. */
async function discoveredMarkers(ctx) {
  const patterns = [":(glob,icase)**/.delivery-live", ":(glob,icase)**/.delivery-live/**"];
  const paths = new Set();
  const cached = await ctx.git(ctx.root, ["ls-files", "-z", "--cached", "--", ...patterns]);
  for (const path of cached.split("\0").filter(Boolean)) {
    const parts = path.split("/");
    const marker = parts.findIndex(part => part.toLowerCase() === LIVE_MARKER);
    if (marker !== -1) paths.add(resolve(ctx.root, parts.slice(0, marker + 1).join("/")));
  }
  // Git can collapse empty ignored parents before pathspec matching. Walk directory names, not file contents,
  // to cover that gap. Never descend into marker directories, links, Git metadata or separate repositories.
  const pending = [ctx.root];
  let directories = 0, entries = 0;
  while (pending.length) {
    if (++directories > 100000) throw new Error("local live-marker discovery exceeded its directory bound");
    const path = pending.pop();
    await directory(path);
    if (!same(path, ctx.root) && await present(join(path, ".git"))) continue;
    for await (const entry of await opendir(path)) {
      if (++entries > 1000000) throw new Error("local live-marker discovery exceeded its entry bound");
      const child = join(path, entry.name);
      if (entry.name.toLowerCase() === LIVE_MARKER) paths.add(child);
      else if (entry.name.toLowerCase() !== ".git" && entry.isDirectory() && !entry.isSymbolicLink()) pending.push(child);
    }
  }
  return paths;
}

/** Preview is read-only. Apply revokes even unexpired requests; source/index/refs are never touched. */
export async function cleanupLiveFolders({ cwd = process.cwd(), apply = false, now = Date.now(), git = liveGit } = {}) {
  const ctx = await liveContext({ cwd, git });
  const discovered = await discoveredMarkers(ctx);
  const preview = await load(ctx);
  const encountered = discovered.size > 0 || preview.entries.length > 0;
  const collect = async state => {
    const items = [];
    for (const entry of [...state.entries]) {
      const marker = join(entry.folder, LIVE_MARKER);
      for (const found of discovered) if (same(found, marker)) discovered.delete(found);
      const base = { kind: "live-marker", name: relative(ctx.root, entry.folder), path: marker };
      try {
        if (!validReceipt(ctx, entry)) throw new Error("unverified live receipt; no file removed");
        if (apply) await revoke(ctx, state, entry);
        else if (!["active", "expired", "revoked", "missing"].includes((await inspect(ctx, entry.folder, entry, now)).state)) throw new Error("unexplained marker");
        items.push(cleanupItem({ ...base, action: "remove", result: apply ? "applied" : "planned", reasonCode: "live-revoked", reason: "explicit live request revoked; only its local marker and receipt removed" }));
      } catch {
        items.push(cleanupItem({ ...base, action: "keep", result: "failed", reasonCode: "live-revocation-failed", reason: "live marker could not be safely removed; inspect live status and the local receipt, then retry" }));
      }
    }
    for (const path of discovered) items.push(cleanupItem({ kind: "live-marker", name: relative(ctx.root, path), path,
      action: "keep", result: "kept", reasonCode: "live-unexplained", reason: "unexplained marker; not adopted or removed, a person must inspect it" }));
    return { items, encountered };
  };
  return apply && preview.entries.length ? locked(ctx, collect) : collect(preview);
}

/** Serialize default-branch advancement with activation, including the final fresh marker scan. */
export async function withLiveFolderProtection({ cwd, git = liveGit, apply = false }, action) {
  const ctx = await liveContext({ cwd, git });
  const check = async state => action({ encountered: state.entries.length > 0 || (await discoveredMarkers(ctx)).size > 0 });
  return apply ? locked(ctx, check) : check(await load(ctx));
}

export function formatLive(result) {
  if (!result.folders.length) return "No registered live folders.";
  return result.folders.map(item => `${JSON.stringify(item.folder)}: ${item.state}${item.expiresAt ? `; until ${item.expiresAt}; requested by ${JSON.stringify(item.owner?.name)}` : ""}`).join("\n");
}
