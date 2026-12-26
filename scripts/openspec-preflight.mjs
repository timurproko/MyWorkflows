import { execFile } from "node:child_process";
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { archiveFailure, assertRepositoryPath, finalizationRecord, parseImplementation } from "./openspec-archive-policy.mjs";
import { archiveReaderFromGet, inspectVersion3DeliverySnapshot, readFinalization } from "./openspec-archive-github.mjs";
import { loadArchiveTool, snapshotOpenSpec } from "./openspec-archive-staging.mjs";
import { parseConditionalAcceptance } from "./openspec-delivery-policy.mjs";
import { verifyPrepared } from "./openspec-delivery-finalization.mjs";
import { assertSingleChange, validatePinnedChange } from "./openspec-validation.mjs";
import { gitOpenSpecSnapshot } from "./openspec-delivery-git.mjs";
import { inspectUnassociatedActiveDelivery } from "./openspec-association-policy.mjs";
import { inspectPlanningArtifacts, PLANNING_ARTIFACTS } from "./openspec-artifacts.mjs";
import { assertSmallBatchPaths } from "./small-batch.mjs";
import { createRulesMergeReader, rulesAutoMergeFailure, touchesRepositoryRules, validateRulesMerge } from "./repository-rules.mjs";

const execute = promisify(execFile);
const TOOL_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../node_modules/@fission-ai/openspec");
const OPTIONS = { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 };

async function localEntries(root) {
  const entries = new Map();
  let size = 0;
  async function walk(path) {
    const info = await lstat(join(root, path));
    if (info.isSymbolicLink() || !info.isFile() && !info.isDirectory()) throw archiveFailure("unsafe-openspec-tree", path);
    if (info.isDirectory()) {
      for (const name of await readdir(join(root, path))) await walk(`${path}/${name}`);
    } else {
      assertRepositoryPath(path);
      if (info.size > OPTIONS.maxBuffer || (size += info.size) > 32 * 1024 * 1024 || entries.size >= 20_000) throw archiveFailure("spec-blob-size");
      entries.set(path, await readFile(join(root, path)));
    }
  }
  await walk("openspec");
  return entries;
}

async function stage(entries, action) {
  const root = await mkdtemp(join(tmpdir(), "delivery-preflight-"));
  try {
    for (const [path, bytes] of entries) {
      assertRepositoryPath(path);
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), bytes);
    }
    return await action(root);
  } finally { await rm(root, { recursive: true, force: true }); }
}

/** Read-only validation of the local worktree, including untracked plan files, against the default merge base. */
export async function checkLocalOpenSpec(body, { cwd = process.cwd(), run = execute, toolRoot = TOOL_ROOT, batch = false, batchTarget } = {}) {
  const link = parseImplementation(body);
  const root = (await run("git", ["rev-parse", "--show-toplevel"], { ...OPTIONS, cwd })).stdout.trim();
  const info = await lstat(join(root, "openspec")).catch(error => { if (error.code === "ENOENT") return null; throw error; });
  // A worktree that pulled the bot's finalization commit holds the archived form; the body links only the change.
  const entries = link && info ? await localEntries(root) : null;
  const implementation = link?.version === 3 ? finalizationRecord(link, entries?.keys() ?? []) : link;
  let target = batchTarget;
  if (!target) {
    const branch = (await run("gh", ["repo", "view", "--json", "defaultBranchRef", "--jq", ".defaultBranchRef.name"], { ...OPTIONS, cwd: root })).stdout.trim();
    if (!branch || branch.startsWith("-") || /[\s\x00]/.test(branch)) throw archiveFailure("delivery-target-identity");
    target = `refs/remotes/origin/${branch}`;
  }
  const base = (await run("git", ["merge-base", "HEAD", target], { ...OPTIONS, cwd: root })).stdout.trim();
  const tracked = (await run("git", ["diff", "--name-only", "--no-renames", "-z", base], { ...OPTIONS, cwd: root })).stdout;
  const staged = (await run("git", ["diff", "--cached", "--name-only", "--no-renames", "-z", base], { ...OPTIONS, cwd: root })).stdout;
  const untracked = (await run("git", ["ls-files", "--others", "--exclude-standard", "-z"], { ...OPTIONS, cwd: root })).stdout;
  // Include staged paths too: deleting a root from the worktree must not hide an index or committed plan.
  const paths = [...new Set(`${tracked}${staged}${untracked}`.split("\0").filter(Boolean))];
  if (batch) {
    // Sealing publishes HEAD, not the index or worktree. A local restoration cannot hide committed paths.
    const committed = (await run("git", ["diff", "--name-only", "--no-renames", "-z", base, "HEAD", "--"], { ...OPTIONS, cwd: root })).stdout;
    assertSmallBatchPaths([...paths, ...committed.split("\0").filter(Boolean)]);
  }
  const ids = assertSingleChange(paths, implementation, { association: Boolean(implementation) });
  if (!implementation) {
    if (ids.length) {
      const head = (await run("git", ["rev-parse", "HEAD"], { ...OPTIONS, cwd: root })).stdout.trim();
      const association = inspectUnassociatedActiveDelivery({ pull: { changed_files: paths.length, base: { sha: base }, head: { sha: head } },
        files: paths.map(filename => ({ filename, status: "modified" })),
        base: await gitOpenSpecSnapshot({ cwd: root, sha: base, gitImpl: run }),
        head: { entries: info ? await localEntries(root) : new Map() } });
      if (association.blocked) throw archiveFailure(association.reason, `Link the OpenSpec change ${association.changes.join(", ")} in the Automation block.`);
    }
    return;
  }
  if (!info) throw archiveFailure("delivery-change-missing", implementation.change);
  await stage(entries, async sandbox => {
    if (implementation.archive) {
      const manifest = parseConditionalAcceptance((entries.get(implementation.acceptanceManifest) ?? Buffer.alloc(0)).toString());
      await verifyPrepared({ root: sandbox, body, repository: manifest.repository, sourcePr: manifest.sourcePr,
        specBaseSha: manifest.specBaseSha, knownGaps: manifest.knownGaps });
    } else {
      const tool = await loadArchiveTool(toolRoot);
      await inspectPlanningArtifacts(tool, sandbox, implementation.change, entries);
      await validatePinnedChange(tool, sandbox, implementation.change);
    }
  });
  if (!implementation.archive) {
    const prefix = `openspec/changes/${implementation.change}/`;
    const required = [...PLANNING_ARTIFACTS.map(name => prefix + name),
      ...[...entries.keys()].filter(path => path.startsWith(`${prefix}specs/`) && path.endsWith("/spec.md"))];
    const ignored = new Set((await run("git", ["ls-files", "--others", "--ignored", "--exclude-standard", "-z", "--", prefix], { ...OPTIONS, cwd: root })).stdout.split("\0"));
    // Untracked authoring is supported. Once any of this plan is staged/committed, its published tree must be complete.
    const publishing = staged.split("\0").some(path => path.startsWith(prefix));
    const indexed = new Set((await run("git", ["ls-files", "--cached", "-z", "--", prefix], { ...OPTIONS, cwd: root })).stdout.split("\0"));
    const omitted = required.filter(path => ignored.has(path) || publishing && !indexed.has(path));
    if (omitted.length) throw archiveFailure("planning-artifacts-unpublished", `Stage the complete change directory, including hidden metadata, then rerun delivery check-body: ${omitted.join(", ")}`);
  }
}

/** Fetch a PR snapshot through the caller's gh credential; never validate a different local checkout for --pr. */
export async function checkPullOpenSpec(body, number, { run = execute, cwd = process.cwd(), toolRoot = TOOL_ROOT, batch = false } = {}) {
  const repository = (await run("gh", ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], { ...OPTIONS, cwd })).stdout.trim();
  const reader = archiveReaderFromGet(repository, async path => {
    const response = await run("gh", ["api", path], { ...OPTIONS, cwd });
    return JSON.parse(response.stdout);
  });
  const pull = await reader.get(`${reader.prefix}/pulls/${number}`);
  if (pull.body !== body || pull.number !== Number(number)) throw archiveFailure("event-drift");
  const link = parseImplementation(body);
  const head = link?.version === 3 ? await readFinalization(reader, link, pull.head.sha) : null;
  const implementation = head?.implementation ?? link;
  const files = await reader.pages(`/pulls/${number}/files`, 3000);
  if (files.length !== pull.changed_files || files.some(file => typeof file?.filename !== "string"
    || (file.status === "renamed" || file.previous_filename !== undefined) && typeof file.previous_filename !== "string")) {
    throw archiveFailure("association-diff-identity");
  }
  const policyChange = touchesRepositoryRules(files);
  const paths = files.flatMap(file => [file.filename, ...(file.previous_filename ? [file.previous_filename] : [])]);
  if (batch) assertSmallBatchPaths(paths);
  const ids = assertSingleChange(paths, implementation, { association: Boolean(implementation) });
  if (!implementation && ids.length) {
    const association = inspectUnassociatedActiveDelivery({ pull, files,
      base: await snapshotOpenSpec(reader, pull.base.sha), head: await snapshotOpenSpec(reader, pull.head.sha) });
    if (association.blocked) throw archiveFailure(association.reason, `Link the OpenSpec change ${association.changes.join(", ")} in the Automation block.`);
  }
  if (implementation?.archive) {
    await inspectVersion3DeliverySnapshot(reader, pull, implementation, pull.head.sha, { snapshot: head.snapshot });
  } else if (implementation) {
    const snapshot = head?.snapshot ?? await snapshotOpenSpec(reader, pull.head.sha);
    const entries = new Map();
    for (const path of snapshot.entries.keys()) entries.set(path, await snapshot.blob(path));
    await stage(entries, async root => {
      const tool = await loadArchiveTool(toolRoot);
      await inspectPlanningArtifacts(tool, root, implementation.change, entries);
      await validatePinnedChange(tool, root, implementation.change);
    });
  }
  if (policyChange) await validateRulesMerge({ ...reader, readMergedRules: createRulesMergeReader({ repository, ghCredential: true }) }, pull);
  const current = await reader.get(`${reader.prefix}/pulls/${number}`);
  if (policyChange && current.number === pull.number && current.auto_merge) throw rulesAutoMergeFailure();
  if (current.head?.sha !== pull.head?.sha || current.base?.sha !== pull.base?.sha || current.body !== body || (policyChange
    && (current.number !== pull.number || current.state !== pull.state || current.draft !== pull.draft
      || current.base?.ref !== pull.base?.ref || current.base?.repo?.full_name !== pull.base?.repo?.full_name || current.head?.ref !== pull.head?.ref))) {
    throw archiveFailure("event-drift");
  }
}
