import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { archiveFailure, SHA } from "./openspec-archive-policy.mjs";
import { archiveReaderFromGet } from "./openspec-archive-github.mjs";
import { liveGit } from "./live-folders.mjs";

export const isLiveMarkerPath = path => typeof path === "string" && path.replaceAll("\\", "/").split("/").some(part => part.toLowerCase() === ".delivery-live");
const failEvidence = () => { throw archiveFailure("live-marker-evidence"); };
const bounded = path => JSON.stringify(path).slice(0, 300);

/** Inspect immutable trees, never marker blobs. Include introduced history, not just the final PR diff. */
export async function inspectLiveMarkers(reader, pull) {
  const head = pull.head?.sha, base = pull.base?.sha;
  if (!SHA.test(head ?? "") || !SHA.test(base ?? "")) return failEvidence();
  const cache = new Map();
  const markers = async sha => {
    if (!cache.has(sha)) {
      const response = await reader.get(`${reader.prefix}/git/trees/${sha}?recursive=1`);
      if (response?.truncated !== false || !SHA.test(response.sha ?? "") || !Array.isArray(response.tree)
        || response.tree.length > 100000 || response.tree.some(entry => typeof entry?.path !== "string" || !SHA.test(entry.sha ?? "") || !["blob", "tree", "commit"].includes(entry.type) || !/^(?:040000|100644|100755|120000|160000)$/.test(entry.mode ?? ""))) return failEvidence();
      cache.set(sha, new Map(response.tree.filter(entry => isLiveMarkerPath(entry.path)).map(entry => [entry.path, `${entry.mode}:${entry.sha}`])));
    }
    return cache.get(sha);
  };
  const atHead = await markers(head);
  if (atHead.size) return `${head.slice(0, 7)} contains reserved live marker ${bounded(atHead.keys().next().value)}`;
  const commits = [];
  let total = null;
  for (let page = 1; page <= 10; page++) {
    const response = await reader.get(`${reader.prefix}/compare/${base}...${head}?per_page=100&page=${page}`);
    if (response?.base_commit?.sha !== base || !SHA.test(response.merge_base_commit?.sha ?? "")
      || !["ahead", "behind", "identical", "diverged"].includes(response.status)
      || !Number.isSafeInteger(response.total_commits) || response.total_commits < 0 || response.total_commits > 1000
      || !Array.isArray(response.commits) || response.commits.length > 100 || response.commits.some(commit => !SHA.test(commit?.sha ?? ""))) return failEvidence();
    total ??= response.total_commits;
    if (response.total_commits !== total) return failEvidence();
    commits.push(...response.commits.map(commit => commit.sha));
    if (commits.length === total) break;
    if (response.commits.length < 100 || page === 10) return failEvidence();
  }
  if (new Set(commits).size !== total || total && commits.at(-1) !== head) return failEvidence();
  const inherited = await markers(base);
  for (const sha of commits) {
    for (const [path, content] of await markers(sha)) {
      if (inherited.get(path) !== content) return `${sha.slice(0, 7)} introduced reserved live marker ${bounded(path)}`;
    }
  }
  return null;
}

/** Staged/tracked paths only: an ignored local marker is not a publication candidate. */
export async function checkLocalLiveMarkers({ cwd = process.cwd(), git = liveGit } = {}) {
  const paths = (await git(cwd, ["ls-files", "-z"])).split("\0");
  const found = paths.find(isLiveMarkerPath);
  if (found) throw archiveFailure("live-marker-committed", bounded(found));
}

export async function checkPullLiveMarkers(number, { reader: providedReader } = {}) {
  const run = promisify(execFile);
  let reader = providedReader;
  if (!reader) {
    const repository = (await run("gh", ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"])).stdout.trim();
    reader = archiveReaderFromGet(repository, async path => {
      const { stdout } = await run("gh", ["api", path.replace(/^\//, "")], { maxBuffer: 8 * 1024 * 1024 });
      try { return JSON.parse(stdout); } catch { return failEvidence(); }
    });
  }
  const route = `${reader.prefix}/pulls/${number}`;
  const pull = await reader.get(route);
  if (pull?.number !== Number(number)) return failEvidence();
  const detail = await inspectLiveMarkers(reader, pull);
  const current = await reader.get(route);
  if (current?.head?.sha !== pull.head?.sha || current?.base?.sha !== pull.base?.sha) return failEvidence();
  if (detail) throw archiveFailure("live-marker-committed", detail);
}
