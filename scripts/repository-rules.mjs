import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { lstat, mkdtemp, open, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { managedGitEnvironment } from "./git-environment.mjs";
import { archiveFailure, SHA } from "./openspec-archive-policy.mjs";
import { targetBranch } from "./delivery-target.mjs";

export const RULES_PATH = ".delivery/repo.json";
const SKILLS = ".delivery/skills";
const MANIFEST_BYTES = 16 * 1024;
const SKILL_BYTES = 64 * 1024;
const MAX_ENTRIES = 8;
const exec = promisify(execFile);
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*(?![\s\S])/;
const segment = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}(?![\s\S])/;
const device = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
export const isLiveAppSegment = name => typeof name === "string" && segment.test(name) && !device.test(name);
const fold = name => name.toLowerCase().replace(/[. ]+$/, "");
const invalid = detail => archiveFailure("repository-rules", detail);
const defaults = () => ({ version: 1, live: { agentCommits: false, defaultFolders: [] }, planning: { review: "recorded-approval" }, smallChanges: "separate", skills: [] });
const skillPath = name => `${SKILLS}/${name}/SKILL.md`;

function decode(bytes, path, limit) {
  if (!Buffer.isBuffer(bytes) || bytes.length > limit) throw invalid(`${path}: exceeds ${limit} bytes or cannot be read`);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw invalid(`${path}: expected UTF-8 text`); }
}

// JSON.parse establishes grammar first. Scan its tokens to detect duplicate (including escaped) keys
// before trusting the object it produced; never log source text or unbounded keys.
function uniqueKeys(text) {
  const stack = [];
  let previous;
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}\[\]:]/gs)) {
    if (token === "{" || token === "[") {
      stack.push(token === "{" ? new Set() : null);
      if (stack.length > 8) throw invalid(`${RULES_PATH}: JSON nesting exceeds the schema limit`);
    } else if (token === "}" || token === "]") stack.pop();
    else if (token === ":") {
      const key = JSON.parse(previous);
      const keys = stack.at(-1);
      if (keys.has(key)) throw invalid(`${RULES_PATH}: duplicate key ${quoted(key)}`);
      keys.add(key);
    }
    previous = token;
  }
}

const quoted = text => JSON.stringify(String(text).slice(0, 60));
function keys(value, names, at) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid(`${at}: expected an object`);
  for (const key of Object.keys(value)) if (!names.includes(key)) throw invalid(`${at}: unknown key ${quoted(key)}`);
}
function list(value, accepts, at) {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES || value.some(entry => typeof entry !== "string" || !accepts(entry))
    || new Set(value.map(entry => entry.toLowerCase())).size !== value.length) {
    throw invalid(`${at}: expected at most ${MAX_ENTRIES} distinct valid entries`);
  }
  return value;
}

/** Validate data only; the manifest cannot supply prose, an alternate instructions path, or a new policy. */
export function parseRepositoryRules(bytes) {
  const text = decode(bytes, RULES_PATH, MANIFEST_BYTES);
  let value;
  try { value = JSON.parse(text); } catch { throw invalid(`${RULES_PATH}: invalid JSON`); }
  uniqueKeys(text);
  keys(value, ["version", "live", "planning", "smallChanges", "skills"], RULES_PATH);
  if (value.version !== 1) throw invalid(`${RULES_PATH}: version must be 1`);
  const result = defaults();
  if (Object.hasOwn(value, "live")) {
    const at = `${RULES_PATH}: live`;
    keys(value.live, ["agentCommits", "defaultFolders"], at);
    if (Object.hasOwn(value.live, "agentCommits")) {
      if (typeof value.live.agentCommits !== "boolean") throw invalid(`${at}.agentCommits: expected a boolean`);
      result.live.agentCommits = value.live.agentCommits;
    }
    if (Object.hasOwn(value.live, "defaultFolders")) result.live.defaultFolders = list(value.live.defaultFolders, template => {
      const parts = template.split("/");
      return parts.length >= 2 && parts.length <= 8 && parts.pop() === "{app}" && parts.every(isLiveAppSegment);
    }, `${at}.defaultFolders`);
  }
  if (Object.hasOwn(value, "planning")) {
    const at = `${RULES_PATH}: planning`;
    keys(value.planning, ["review"], at);
    if (Object.hasOwn(value.planning, "review")) {
      if (!["draft-pr", "recorded-approval"].includes(value.planning.review)) throw invalid(`${at}.review: must be draft-pr or recorded-approval`);
      result.planning.review = value.planning.review;
    }
  }
  if (Object.hasOwn(value, "smallChanges")) {
    if (!["separate", "batch"].includes(value.smallChanges)) throw invalid(`${RULES_PATH}: smallChanges must be separate or batch`);
    result.smallChanges = value.smallChanges;
  }
  if (Object.hasOwn(value, "skills")) result.skills = list(value.skills, name => name.length <= 64 && slug.test(name), `${RULES_PATH}: skills`);
  return result;
}

export function isRepositoryRulesPath(path) {
  if (typeof path !== "string") return false;
  const [dir, name] = path.split("/").map(fold);
  return dir === ".delivery" && (name === undefined || ["repo.json", "skills"].includes(name));
}

async function load(read) {
  const bytes = await read(RULES_PATH, MANIFEST_BYTES);
  if (bytes === null) return { present: false, policy: defaults(), skills: [] };
  const policy = parseRepositoryRules(bytes);
  const skills = [];
  for (const name of policy.skills) {
    const path = skillPath(name);
    const content = await read(path, SKILL_BYTES);
    if (content === null) throw invalid(`${path}: listed skill is missing`);
    const text = decode(content, path, SKILL_BYTES);
    if (!text.trim() || text.includes("\0")) throw invalid(`${path}: expected nonempty Markdown text`);
    skills.push({ name, path, text });
  }
  return { present: true, policy, skills };
}

function exactEntry(entries, part, path) {
  const matches = entries.filter(entry => fold(entry.path) === fold(part));
  if (matches.length > 1 || matches.length === 1 && matches[0].path !== part) throw invalid(`${path}: noncanonical or ambiguous path spelling`);
  return matches[0];
}

/** Shared immutable-tree traversal: never follow a link, submodule or case alias. */
function readFromTree(root, entries, blob) {
  const cache = new Map();
  return async (path, limit) => {
    let tree = root;
    const parts = path.split("/");
    for (const [index, part] of parts.entries()) {
      if (!cache.has(tree)) cache.set(tree, await entries(tree));
      const entry = exactEntry(cache.get(tree), part, path);
      if (!entry) return null;
      if (index === parts.length - 1) {
        if (entry.type !== "blob" || !/^100(?:644|755)$/.test(entry.mode)) throw invalid(`${path}: expected a regular file`);
        if (entry.size > limit) throw invalid(`${path}: exceeds ${limit} bytes`);
        return blob(entry.sha, limit, path);
      }
      if (entry.type !== "tree" || entry.mode !== "040000") throw invalid(`${path}: ${part} is not a regular directory`);
      tree = entry.sha;
    }
  };
}

function validEntry(entry) {
  return typeof entry?.path === "string" && entry.path && !entry.path.includes("/") && SHA.test(entry.sha ?? "")
    && ["blob", "tree", "commit"].includes(entry.type) && /^(?:040000|100644|100755|120000|160000)$/.test(entry.mode ?? "");
}

export const touchesRepositoryRules = files => files.some(file => isRepositoryRulesPath(file.filename) || isRepositoryRulesPath(file.previous_filename));
export const rulesAutoMergeFailure = () => archiveFailure("repository-rules-auto-merge",
  `${RULES_PATH}: turn off auto-merge and recheck policy immediately before a serialized merge`);
const mergePending = detail => archiveFailure("repository-rules-merge-pending", `${RULES_PATH}: ${detail}`);

/** Validate both the proposed input and its prospective merge into the live target, never a cached base SHA. */
export async function validateRulesMerge(reader, pull) {
  if (!Number.isSafeInteger(pull.number) || pull.number < 1 || pull.state !== "open" || !SHA.test(pull.head?.sha ?? "")
    || pull.base?.repo?.full_name !== reader.repository) throw invalid(`${RULES_PATH}: open pull request or target identity unavailable`);
  if (pull.auto_merge) throw rulesAutoMergeFailure();
  let branch;
  try { branch = targetBranch({ DELIVERY_BASE_BRANCH: pull.base.ref }); }
  catch { throw invalid(`${RULES_PATH}: invalid target branch identity`); }
  const head = pull.head.sha;
  await inspectRulesSnapshot(reader, head);
  const targetRoute = `${reader.prefix}/git/ref/heads/${branch}`;
  const mergeRoute = `${reader.prefix}/git/ref/pull/${pull.number}/merge`;
  async function readRef(route, ref) {
    const value = await reader.get(route);
    if (value?.ref !== ref || value.object?.type !== "commit" || !SHA.test(value.object.sha ?? "")) {
      throw invalid(`${RULES_PATH}: invalid target or prospective merge ref evidence`);
    }
    return value.object.sha;
  }
  const currentTarget = () => readRef(targetRoute, `refs/heads/${branch}`);
  const target = await currentTarget();
  const withMergeEvidence = async read => {
    try { return await read(); }
    catch (error) {
      if (error?.archiveCode === "github-not-found") throw mergePending("GitHub has not exposed the prospective merge yet; resolve any actual conflicts before retrying");
      throw error;
    }
  };
  const merged = await withMergeEvidence(() => readRef(mergeRoute, `refs/pull/${pull.number}/merge`));
  const commit = await withMergeEvidence(() => reader.get(`${reader.prefix}/git/commits/${merged}`));
  if (commit?.sha !== merged || !Array.isArray(commit.parents) || commit.parents.length !== 2
    || !commit.parents.every(parent => SHA.test(parent?.sha ?? "")) || !SHA.test(commit.tree?.sha ?? "")) {
    throw invalid(`${RULES_PATH}: malformed prospective merge commit evidence`);
  }
  const stale = commit.parents[0].sha !== target || commit.parents[1].sha !== head;
  if (stale && !reader.readMergedRules) throw mergePending("stale prospective merge; expected current target and exact PR head as parents");
  try {
    if (stale) await reader.readMergedRules({ branch, number: pull.number, target, head });
    else await withMergeEvidence(() => inspectRulesSnapshot(reader, commit.tree.sha, { rootIsTree: true }));
  } catch (error) {
    if (error?.archiveCode === "repository-rules") throw invalid(`Prospective merge: ${error.archiveDetail}`);
    throw error;
  }
  if (await currentTarget() !== target) throw mergePending("target changed during policy validation; recheck the prospective merge");
}

export function createRulesMergeReader({ repository, token, ghCredential = false, deadline = Infinity,
  remoteUrl = `https://github.com/${repository}.git` }) {
  return async ({ branch, number, target, head }) => {
    const root = await mkdtemp(join(tmpdir(), "delivery-rules-merge-"));
    try {
      // A bare repository with no inherited Git config prevents PR data from selecting hooks, drivers or a checkout.
      const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: root, USERPROFILE: root,
        GIT_CONFIG_GLOBAL: join(root, "no-config"), GIT_CONFIG_NOSYSTEM: "1", GIT_ATTR_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
      if (token) Object.assign(env, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
        GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}` });
      else if (ghCredential) {
        // The helper uses the caller's gh session; GH_CONFIG_DIR or token overrides must continue to apply.
        for (const key of ["APPDATA", "XDG_CONFIG_HOME", "GH_CONFIG_DIR", "GH_TOKEN", "GITHUB_TOKEN"]) {
          if (process.env[key] !== undefined) env[key] = process.env[key];
        }
        env.GH_CONFIG_DIR ??= join(process.env.XDG_CONFIG_HOME || (process.platform === "win32" && process.env.APPDATA)
          || join(process.env.HOME || process.env.USERPROFILE, ".config"), "gh");
        Object.assign(env, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "credential.https://github.com.helper",
          GIT_CONFIG_VALUE_0: "!gh auth git-credential" });
      }
      async function git(args, { maxBuffer = 8 * 1024 * 1024, timeout = 20_000 } = {}) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw archiveFailure("archive-deadline");
        try {
          return (await exec("git", ["--no-replace-objects", "--no-lazy-fetch", "-c", "http.followRedirects=false", ...args],
            { cwd: root, env, encoding: "buffer", maxBuffer, timeout: Math.min(timeout, remaining) })).stdout;
        } catch (error) {
          if (Date.now() >= deadline) throw archiveFailure("archive-deadline");
          if (args[0] === "merge-tree" && error.code === 1) throw invalid(`${RULES_PATH}: current target and exact PR head conflict`);
          throw invalid(`${RULES_PATH}: cannot verify Git ${args[0]} evidence for current target and exact PR head`);
        }
      }
      await git(["init", "--bare", "--template=", "--object-format=sha1"]);
      await git(["fetch", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", "--no-auto-maintenance", "--", remoteUrl,
        `refs/heads/${branch}:refs/heads/target`, `refs/pull/${number}/head:refs/heads/topic`], { timeout: 60_000 });
      const inputs = (await git(["for-each-ref", "--format=%(objectname) %(objecttype) %(refname)", "refs/heads/"])).toString().trimEnd();
      if (inputs !== `${target} commit refs/heads/target\n${head} commit refs/heads/topic`) {
        throw mergePending("target or PR head changed during Git fetch; recheck the prospective merge");
      }
      const tree = (await git(["merge-tree", "--write-tree", "--no-messages", target, head])).toString().trimEnd();
      if (!SHA.test(tree)) throw invalid(`${RULES_PATH}: missing verified Git merge tree`);
      return await inspectGitRules(tree, git);
    } finally { await rm(root, { force: true, recursive: true }); }
  };
}

export async function inspectRulesSnapshot(reader, head, { rootIsTree = false } = {}) {
  if (!SHA.test(head ?? "")) throw invalid(`${RULES_PATH}: missing immutable commit identity`);
  const read = readFromTree(head, async tree => {
    const data = await reader.get(`${reader.prefix}/git/trees/${tree}`);
    if (!SHA.test(data?.sha ?? "") || ((rootIsTree || tree !== head) && data.sha !== tree) || data.truncated !== false || !Array.isArray(data.tree)
      || data.tree.length > 100000 || !data.tree.every(validEntry)) throw invalid(`${RULES_PATH}: incomplete Git tree evidence`);
    return data.tree;
  }, async (sha, limit, path) => {
    const data = await reader.get(`${reader.prefix}/git/blobs/${sha}`);
    if (data?.sha !== sha || data.encoding !== "base64" || !Number.isSafeInteger(data.size) || data.size < 0 || data.size > limit
      || typeof data.content !== "string" || data.content.length > 2 * limit) throw invalid(`${path}: invalid or oversized blob evidence`);
    const content = data.content.replace(/[\r\n]/g, "");
    const bytes = Buffer.from(content, "base64");
    if (bytes.length !== data.size || bytes.toString("base64") !== content) throw invalid(`${path}: incomplete or invalid blob encoding`);
    return bytes;
  });
  return load(read);
}

export async function readRulesGit(cwd, args, maxBuffer = 8 * 1024 * 1024) {
  try {
    return (await exec("git", ["--no-replace-objects", "--no-lazy-fetch", "-C", cwd, ...args], {
      encoding: "buffer", maxBuffer, timeout: 20_000,
      env: { ...managedGitEnvironment(), GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
    })).stdout;
  } catch { throw invalid(`${RULES_PATH}: cannot read Git ${args[0]} evidence; check origin access and fetch the default branch outside live work`); }
}

export async function gitRoot(cwd = process.cwd()) {
  return (await readRulesGit(cwd, ["rev-parse", "--show-toplevel"])).toString().trimEnd();
}

/** Read only the current origin default commit (no fetch, ref update, lazy fetch or worktree content). */
export async function readAcceptedRepositoryRules({ cwd = process.cwd(), at, skill } = {}) {
  const root = await gitRoot(cwd);
  const remote = (await readRulesGit(root, ["ls-remote", "--symref", "origin", "HEAD"])).toString().trimEnd();
  const match = /^ref: refs\/heads\/([^\t\r\n]+)\tHEAD\r?\n([a-f0-9]{40})\tHEAD$/.exec(remote);
  if (!match || at !== undefined && at !== match[2]) throw invalid(`${RULES_PATH}: origin default commit is unavailable or changed; resolve policy again`);
  const [, branch, head] = match;
  if ((await readRulesGit(root, ["cat-file", "-t", head])).toString().trim() !== "commit") throw invalid(`${RULES_PATH}: origin HEAD is not a commit`);
  const result = await inspectGitRules(head, (args, { maxBuffer } = {}) => readRulesGit(root, args, maxBuffer));
  const selected = result.skills.find(item => item.name === skill);
  if (skill !== undefined && !selected) throw invalid(`${RULES_PATH}: requested skill is not in the accepted catalog`);
  return { root: root.replaceAll("\\", "/"), source: { remote: "origin", branch, head, manifest: result.present ? RULES_PATH : null },
    policy: result.policy, skills: result.skills.map(({ name, path }) => ({ name, path })), ...(selected ? { skill: selected } : {}) };
}

function inspectGitRules(root, git) {
  return load(readFromTree(root, async tree => {
    const output = (await git(["ls-tree", "-z", tree])).toString();
    const entries = output ? output.slice(0, -1).split("\0").map(line => {
      const [, mode, type, sha, path] = /^(\d+) (\w+) ([a-f0-9]{40})\t([\s\S]+)$/.exec(line) ?? [];
      return { mode, type, sha, path };
    }) : [];
    if (output && !output.endsWith("\0") || !entries.every(validEntry)) throw invalid(`${RULES_PATH}: incomplete local tree evidence`);
    return entries;
  }, (sha, limit) => git(["cat-file", "blob", sha], { maxBuffer: limit })));
}

/** Candidate checkout validation is diagnostic only; it never grants permissions. */
export async function inspectCheckoutRules(cwd) {
  const root = await realpath(resolve(cwd));
  const cache = new Map();
  return load(async (path, limit) => {
    let current = root;
    const parts = path.split("/");
    for (const [index, part] of parts.entries()) {
      if (!cache.has(current)) cache.set(current, (await readdir(current)).map(path => ({ path })));
      if (!exactEntry(cache.get(current), part, path)) return null;
      current = join(current, part);
      const before = await lstat(current);
      if (before.isSymbolicLink() || await realpath(current) !== current) throw invalid(`${path}: redirected path`);
      if (index !== parts.length - 1) {
        if (!before.isDirectory()) throw invalid(`${path}: ${part} is not a regular directory`);
        const nested = await lstat(join(current, ".git")).catch(error => { if (error.code !== "ENOENT") throw error; });
        if (nested) throw invalid(`${path}: nested Git repository`);
        continue;
      }
      if (!before.isFile() || before.nlink !== 1 || before.size > limit) throw invalid(`${path}: expected a bounded regular file`);
      const handle = await open(current, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const stat = await handle.stat();
        if (stat.dev !== before.dev || stat.ino !== before.ino || !stat.isFile() || stat.nlink !== 1 || stat.size > limit) throw invalid(`${path}: file changed while opening`);
        const bytes = Buffer.alloc(limit + 1);
        let count = 0;
        while (count < bytes.length) {
          const { bytesRead } = await handle.read(bytes, count, bytes.length - count, null);
          if (!bytesRead) break;
          count += bytesRead;
        }
        if (count > limit) throw invalid(`${path}: exceeds ${limit} bytes`);
        return bytes.subarray(0, count);
      } finally { await handle.close(); }
    }
  });
}
