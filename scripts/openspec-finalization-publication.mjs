import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { inspectUnassociatedPull } from "./openspec-association-policy.mjs";
import {
  assertImplementationOnlyProgress, parseImplementationAcceptanceScenarios, parseImplementationProgress,
} from "./openspec-acceptance-checklist.mjs";
import { prepareSinglePrDelivery, replaceImplementationMetadata } from "./openspec-delivery-finalization.mjs";
import { gitOpenSpecSnapshot, readCanonicalSpecs } from "./openspec-delivery-git.mjs";
import { parseConditionalAcceptance } from "./openspec-delivery-policy.mjs";
import { classifySpecBase, replaySpecSnapshot } from "./spec-base-impact.mjs";
import { archiveFailure, archivePaths, assertArchiveDiff, parseImplementation, parseImplementationToFinalize, SHA } from "./openspec-archive-policy.mjs";
import { targetBranch } from "./delivery-target.mjs";
import { promotePlainDraft } from "./plain-delivery.mjs";
import { inspectSmallBatchBody, isSmallBatchPull, validateSmallBatchScope } from "./small-batch.mjs";
import { assertSingleChange } from "./openspec-validation.mjs";

const execute = promisify(execFile);
const ARCHIVE_ROOT = "openspec/changes/archive/";
const MAX_OUTPUT = 8 * 1024 * 1024;

function utcDate(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

/** Only known fork/non-target identities are ordinary non-candidates; missing evidence is an error. */
export function outsidePromotionScope(pull, repository) {
  const identities = [pull.base?.ref, pull.base?.repo?.full_name, pull.head?.repo?.full_name];
  if (!identities.every(value => typeof value === "string" && value.length > 0)) return false;
  return pull.base.ref !== targetBranch() || pull.base.repo.full_name !== repository || pull.head.repo.full_name !== repository;
}

/** Decide whether the workflow has anything to do for this pull request before touching Git. */
export function classifyFinalizationCandidate(pull, repository, { allowDraft = false } = {}) {
  if (!pull || pull.state !== "open") return { skip: "closed" };
  if (pull.draft !== false && pull.draft !== true) throw archiveFailure("finalization-candidate-identity");
  if (pull.draft && !allowDraft) return { skip: "draft" };
  let implementation = null;
  try { implementation = parseImplementationToFinalize(pull.body ?? ""); } catch { return { skip: "malformed-metadata" }; }
  if (!implementation) return { skip: "unassociated" };
  if (implementation.version !== 3) return { skip: `legacy-version-${implementation.version}` };
  if (pull.draft && outsidePromotionScope(pull, repository)) return { skip: "draft-ineligible-identity" };
  if (pull.base?.ref !== targetBranch() || pull.base.repo?.full_name !== repository || pull.head?.repo?.full_name !== repository
    || !SHA.test(pull.head?.sha ?? "") || typeof pull.head?.ref !== "string" || !/^[A-Za-z0-9._\/-]{1,200}$/.test(pull.head.ref)
    || pull.head.ref.split("/").some(part => !part || part.startsWith(".") || part.endsWith(".lock") || part === "..")) {
    throw archiveFailure("finalization-candidate-identity");
  }
  return { implementation, draft: pull.draft };
}

function scratchEnvironment(root, token) {
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: join(root, "home"), USERPROFILE: join(root, "home"),
    GIT_CONFIG_GLOBAL: join(root, "empty-config"), GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_COUNT: token ? "2" : "1", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: join(root, "empty-hooks") };
  if (token) {
    env.GIT_CONFIG_KEY_1 = "http.https://github.com/.extraheader";
    env.GIT_CONFIG_VALUE_1 = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;
  }
  return env;
}

/** Locate the one dated archive directory of the change in a checkout, or null when the change is still active. */
async function archivedForm(checkout, change) {
  const names = await readdir(join(checkout, ARCHIVE_ROOT)).catch(() => []);
  const matches = names.filter(name => new RegExp(`^\\d{4}-\\d{2}-\\d{2}-${change.replaceAll("-", "\\-")}$`).test(name));
  if (matches.length > 1) throw archiveFailure("finalization-archive-ambiguous");
  return matches.length ? `${ARCHIVE_ROOT}${matches[0]}/` : null;
}

async function archiveCapabilities(checkout, archive) {
  const found = [];
  async function walk(rel) {
    for (const entry of await readdir(join(checkout, archive, "specs", rel), { withFileTypes: true }).catch(() => [])) {
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(path);
      else if (entry.name === "spec.md" && rel) found.push(rel);
    }
  }
  await walk("");
  return found.sort();
}

export function samePromotionSnapshot(current, expected, repository) {
  return current?.number === expected.number && current.state === "open" && current.draft === true
    && current.node_id === expected.node_id && current.body === expected.body
    && current.base?.ref === expected.base?.ref && current.base?.sha === expected.base?.sha
    && current.base?.repo?.full_name === repository
    && current.head?.ref === expected.head?.ref && current.head?.sha === expected.head?.sha
    && current.head?.repo?.full_name === repository;
}

const DRAFT_INFRASTRUCTURE_FAILURES = new Set([
  "archive-deadline", "finalization-git", "publication-app-setup", "target-identity", "target-advanced",
]);

/** Refusal still prevents promotion. Only ordinary incomplete work is a successful waiting check. */
function draftBlock(error) {
  if (error?.archiveCode === "finalization-head-changed") return { disposition: "retry", reason: "draft-head-changed", commits: [] };
  return typeof error?.archiveCode === "string" && !DRAFT_INFRASTRUCTURE_FAILURES.has(error.archiveCode)
    ? { disposition: error.archiveCode === "implementation-progress-incomplete" ? "skipped" : "blocked", reason: error.archiveCode === "planning-artifacts-incomplete" ? "draft-artifacts-incomplete" : `draft-${error.archiveCode}`,
      ...(error.missingArtifacts ? { missingArtifacts: error.missingArtifacts } : {}),
      ...(error.archiveDetail ? { detail: error.archiveDetail } : {}),
      ...(error.progress ? { progress: error.progress } : {}), commits: [] }
    : null;
}

/** Validate one exact completed draft without writing its branch, then perform only the ready mutation. */
async function promoteCompletedDraft({ reader, publisher, pull, implementation, number, toolRoot, gitImpl, remoteUrl, date, deadline }) {
  let implementationProgress;
  try {
    const progress = parseImplementationProgress(pull.body ?? "");
    if (progress.format !== "checklist") throw archiveFailure("implementation-progress-legacy-draft");
    assertImplementationOnlyProgress(progress.items);
    // Validate outcome wording before waiting; incomplete is not a blanket exemption for malformed content.
    if (!progress.complete) parseImplementationProgress(pull.body ?? "", { requireComplete: true });
    implementationProgress = { source: "Implementation", open: 0, total: progress.items.length };
    parseImplementationAcceptanceScenarios(pull.body ?? "", 3);
  } catch (error) {
    const blocked = draftBlock(error);
    if (blocked) return { ...blocked, head: pull.head.sha };
    throw error;
  }
  if (typeof pull.node_id !== "string" || !pull.node_id) throw archiveFailure("finalization-candidate-identity");
  const target = (await reader.get(`${reader.prefix}/git/ref/heads/${targetBranch()}`)).object?.sha;
  if (!SHA.test(target ?? "")) throw archiveFailure("target-identity");
  // Rationale: PR base metadata can lag the target branch; fetched ancestry below establishes current-target readiness.
  const root = await realpath(await mkdtemp(join(tmpdir(), "openspec-readiness-")));
  const checkout = join(root, "checkout");
  await mkdir(checkout);
  const env = scratchEnvironment(root, publisher.token);
  async function git(args, { allowFailure = false } = {}) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw archiveFailure("archive-deadline");
    try { return (await gitImpl("git", args, { cwd: checkout, env, timeout: Math.min(120_000, remaining), maxBuffer: MAX_OUTPUT })).stdout.trim(); }
    catch (error) {
      if (allowFailure) return null;
      throw archiveFailure("finalization-git", args[0]);
    }
  }
  try {
    await git(["init", "--quiet"]);
    await git(["remote", "add", "origin", remoteUrl ?? `https://github.com/${reader.repository}.git`]);
    await git(["sparse-checkout", "set", "--cone", "openspec"]);
    await git(["fetch", "--quiet", "--filter=blob:none", "origin", `+refs/heads/${targetBranch()}:refs/remotes/origin/${targetBranch()}`,
      `+refs/heads/${pull.head.ref}:refs/remotes/origin/candidate`]);
    if (await git(["rev-parse", `refs/remotes/origin/${targetBranch()}`]) !== target) throw archiveFailure("target-advanced");
    if (await git(["rev-parse", "refs/remotes/origin/candidate"]) !== pull.head.sha) throw archiveFailure("finalization-head-changed");
    await git(["checkout", "--quiet", "--detach", pull.head.sha]);
    const baseline = await git(["merge-base", target, pull.head.sha]);
    const paths = await git(["diff", "--name-only", "--no-renames", "-z", baseline, pull.head.sha, "--", "openspec"]);
    assertSingleChange(paths.split("\0").filter(Boolean), implementation);
    const impact = await classifySpecBase({ baseline, target, head: pull.head.sha, change: implementation.change,
      archive: implementation.archive, snapshot: sha => gitOpenSpecSnapshot({ cwd: checkout, sha, env, gitImpl }),
      ancestor: async (base, tip) => {
        if (await git(["merge-base", "--is-ancestor", base, tip], { allowFailure: true }) === null) throw archiveFailure("commit-ancestry");
      } });
    if (impact.disposition !== "valid") throw archiveFailure("delivery-spec-base-invalidated");
    if (baseline !== target && await git(["merge-tree", "--write-tree", pull.head.sha, target], { allowFailure: true }) === null) {
      throw archiveFailure("finalization-merge-conflict");
    }
    // Invariant: a draft whose exact head finalization already produced holds its archived form, not an active
    // change, so it is promoted on that tree; the ready reconciliation then re-validates it as usual.
    if (implementation.finalizedHead === pull.head.sha) {
      const archive = await archivedForm(checkout, implementation.change);
      const activePresent = (await readdir(join(checkout, `openspec/changes/${implementation.change}/`)).catch(() => null)) !== null;
      if (!archive || activePresent || archive !== implementation.archive) throw archiveFailure("finalization-redraft-form");
      const manifest = parseConditionalAcceptance(await readFile(join(checkout, implementation.acceptanceManifest), "utf8"));
      await prepareSinglePrDelivery({ root: checkout, change: implementation.change, repository: reader.repository, sourcePr: number,
        body: pull.body, specBaseSha: manifest.specBaseSha, knownGaps: manifest.knownGaps, write: false, toolRoot });
    } else {
      const targetSpecs = await readCanonicalSpecs({ cwd: checkout, sha: baseline, env, gitImpl });
      await prepareSinglePrDelivery({ root: checkout, change: implementation.change, repository: reader.repository, sourcePr: number,
        body: pull.body ?? "", specBaseSha: baseline, date, targetSpecs, write: false, toolRoot });
    }
  } catch (error) {
    const blocked = draftBlock(error);
    if (blocked) return { ...blocked, head: pull.head.sha,
      ...(blocked.progress ? { implementationProgress } : {}) };
    throw error;
  } finally { await rm(root, { recursive: true, force: true }); }
  const current = await reader.get(`${reader.prefix}/pulls/${number}`);
  if (!samePromotionSnapshot(current, pull, reader.repository)) {
    return { disposition: "retry", reason: "draft-changed-before-ready", head: pull.head.sha, commits: [] };
  }
  const currentTarget = (await reader.get(`${reader.prefix}/git/ref/heads/${targetBranch()}`)).object?.sha;
  if (!SHA.test(currentTarget ?? "")) throw archiveFailure("target-identity");
  if (currentTarget !== target) return { disposition: "retry", reason: "draft-target-changed", head: pull.head.sha, commits: [] };
  await publisher.ready(number, pull.node_id);
  return { disposition: "promoted", head: pull.head.sha, promoted: true, commits: [] };
}

/**
 * Promote one complete draft or reconcile one ready version-3 pull request to its finalized form: finalize an active
 * head, or re-finalize invalidated spec state. Independent target advancement never rewrites a ready head.
 */
export async function reconcileFinalization({ reader, publisher, number, toolRoot, gitImpl = execute, remoteUrl = null,
  date = utcDate(), deadline = Infinity }) {
  if (!Number.isSafeInteger(number) || number < 1) throw archiveFailure("implementation-pr");
  if (!publisher || publisher.repository !== reader.repository || !publisher.actor?.endsWith("[bot]")) throw archiveFailure("publication-app-setup");
  const prefix = reader.prefix;
  const pull = await reader.get(`${prefix}/pulls/${number}`);
  if (pull.number !== number) throw archiveFailure("implementation-pr");
  if (pull.state === "open" && await isSmallBatchPull(reader, pull)) {
    // Never enter OpenSpec finalization on a batch branch, including a manually undrafted PR.
    if (pull.draft === true) return promotePlainDraft({ reader, publisher, pull, number, batch: true });
    if (pull.draft !== false) throw archiveFailure("batch-identity");
    const body = inspectSmallBatchBody(pull.body ?? "", { final: true });
    if (!body.ok) throw archiveFailure(body.reason.slice("draft-".length));
    await validateSmallBatchScope(reader, pull);
    return { disposition: "skipped", reason: "unassociated", head: pull.head.sha };
  }
  const classified = classifyFinalizationCandidate(pull, reader.repository, { allowDraft: true });
  if (classified.skip) {
    if (classified.skip === "unassociated" && !pull.draft) {
      const association = await inspectUnassociatedPull(reader, pull);
      if (association.blocked) throw archiveFailure(association.reason, association.changes.join(","));
    }
    if (classified.skip === "unassociated" && pull.draft) return await promotePlainDraft({ reader, publisher, pull, number, batch: false });
    return { disposition: "skipped", reason: classified.skip, head: pull.head?.sha ?? null };
  }
  const { implementation } = classified;
  if (classified.draft) return await promoteCompletedDraft({ reader, publisher, pull, implementation, number, toolRoot, gitImpl,
    remoteUrl, date, deadline });
  const change = implementation.change;
  const target = (await reader.get(`${prefix}/git/ref/heads/${targetBranch()}`)).object?.sha;
  if (!SHA.test(target ?? "")) throw archiveFailure("target-identity");
  const head = pull.head.sha;
  const branch = pull.head.ref;

  const root = await realpath(await mkdtemp(join(tmpdir(), "openspec-finalization-")));
  const checkout = join(root, "checkout");
  await mkdir(checkout);
  const env = scratchEnvironment(root, publisher.token);
  const identity = ["-c", `user.name=${publisher.actor}`, "-c", `user.email=${publisher.actorEmail ?? `${publisher.actor}@users.noreply.github.com`}`];
  async function git(args, { allowFailure = false } = {}) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw archiveFailure("archive-deadline");
    try { return (await gitImpl("git", args, { cwd: checkout, env, timeout: Math.min(120_000, remaining), maxBuffer: MAX_OUTPUT })).stdout.trim(); }
    catch (error) {
      if (allowFailure) return null;
      throw archiveFailure("finalization-git", args[0]);
    }
  }
  const commits = [];
  try {
    await git(["init", "--quiet"]);
    await git(["remote", "add", "origin", remoteUrl ?? `https://github.com/${reader.repository}.git`]);
    await git(["sparse-checkout", "set", "--cone", "openspec"]);
    await git(["fetch", "--quiet", "--filter=blob:none", "origin", `+refs/heads/${targetBranch()}:refs/remotes/origin/${targetBranch()}`, `+refs/heads/${branch}:refs/remotes/origin/candidate`]);
    if (await git(["rev-parse", `refs/remotes/origin/${targetBranch()}`]) !== target) throw archiveFailure("target-advanced");
    if (await git(["rev-parse", "refs/remotes/origin/candidate"]) !== head) throw archiveFailure("finalization-head-changed");
    await git(["checkout", "--quiet", "--detach", head]);

    const behind = (await git(["merge-base", "--is-ancestor", target, head], { allowFailure: true })) === null;
    let archive = await archivedForm(checkout, change);
    const active = `openspec/changes/${change}/`;
    const activePresent = (await readdir(join(checkout, active)).catch(() => null)) !== null;
    if (archive && activePresent) throw archiveFailure("finalization-archive-ambiguous");
    let effectiveDate = archive ? archive.slice(ARCHIVE_ROOT.length, ARCHIVE_ROOT.length + 10) : date;
    let body = pull.body ?? "";
    // Invariant: the tree, not the fence, says whether the head is finalized; a body edit may lag a finalization push.
    body = replaceImplementationMetadata(body, archive
      ? { version: 3, change, archive, acceptanceManifest: `${archive}acceptance.md` } : { version: 3, change });
    const capabilities = archive ? await archiveCapabilities(checkout, archive) : [];
    const scope = archivePaths(change, effectiveDate, capabilities);

    const mergeBase = await git(["merge-base", target, head]);
    const changedPaths = await git(["diff", "--name-only", "--no-renames", "-z", mergeBase, head, "--", "openspec"]);
    // A finalization push may precede its body update; use the archive established from this exact tree.
    assertSingleChange(changedPaths.split("\0").filter(Boolean), { ...implementation, archive });
    const manifest = archive ? parseConditionalAcceptance(await readFile(join(checkout, archive, "acceptance.md"), "utf8")) : null;
    const baseline = manifest?.specBaseSha ?? mergeBase;
    // Never repair a corrupt record on the same certified head. Developer fixes on a new head can be re-finalized.
    if (archive && implementation.finalizedHead === head) {
      await prepareSinglePrDelivery({ root: checkout, change, repository: reader.repository, sourcePr: number, body,
        specBaseSha: baseline, knownGaps: manifest.knownGaps, write: false, toolRoot });
    }
    const snapshots = new Map();
    const snapshot = sha => {
      if (!snapshots.has(sha)) snapshots.set(sha, gitOpenSpecSnapshot({ cwd: checkout, sha, env, gitImpl }));
      return snapshots.get(sha);
    };
    const impact = await classifySpecBase({ baseline, target, head, change, archive, snapshot,
      ancestor: async (base, tip) => {
        if (await git(["merge-base", "--is-ancestor", base, tip], { allowFailure: true }) === null) throw archiveFailure("commit-ancestry");
      },
      replay: options => replaySpecSnapshot({ ...options, body, implementation: { ...implementation, archive,
        acceptanceManifest: `${archive}acceptance.md` }, repository: reader.repository, number, targetSha: target, toolRoot }) });
    const needsMerge = behind && impact.disposition === "invalidated";
    // A data-only merge probe catches real code conflicts without committing or updating a clean branch.
    if (behind && !needsMerge && await git(["merge-tree", "--write-tree", head, target], { allowFailure: true }) === null) {
      throw archiveFailure("finalization-merge-conflict");
    }
    if (needsMerge) {
      if (!SHA.test(mergeBase)) throw archiveFailure("finalization-merge-base");
      if (archive) {
        // Rationale: restoring the active form against the merge-base lets the target branch's spec bytes win the merge without conflict.
        const baseline = await readCanonicalSpecs({ cwd: checkout, sha: mergeBase, env, gitImpl });
        for (const path of scope.specs) {
          const bytes = baseline.get(path);
          if (bytes) { await mkdir(join(checkout, path, ".."), { recursive: true }); await writeFile(join(checkout, path), bytes); }
          else await rm(join(checkout, path), { force: true });
        }
        await rm(join(checkout, archive, "acceptance.md"), { force: true });
        await rename(join(checkout, archive), join(checkout, active));
        await git(["add", "-A", "--", "openspec"]);
        await git([...identity, "commit", "--quiet", "-m", `docs(openspec): restore ${change} for re-finalization`]);
        commits.push({ kind: "restore", sha: await git(["rev-parse", "HEAD"]) });
        body = replaceImplementationMetadata(body, { version: 3, change });
        archive = null;
      }
      const merged = await git([...identity, "merge", "--quiet", "--no-ff", "--no-edit", "-m", `Merge ${targetBranch()} into ${branch} for finalization`, target], { allowFailure: true });
      if (merged === null) { await git(["merge", "--abort"], { allowFailure: true }); throw archiveFailure("finalization-merge-conflict"); }
      commits.push({ kind: "merge", sha: await git(["rev-parse", "HEAD"]) });
    }

    let specBaseSha = impact.disposition === "valid" ? baseline : target;
    const preparation = { root: checkout, change, repository: reader.repository, sourcePr: number, body,
      date: effectiveDate, knownGaps: manifest?.knownGaps ?? [], toolRoot };
    let result;
    if (archive && impact.disposition === "valid") {
      try {
        // A still-valid record keeps its historical provenance, even on a new code-only developer head.
        result = await prepareSinglePrDelivery({ ...preparation, specBaseSha, write: false });
      } catch (error) {
        if (!error.archiveCode || error.archiveCode === "delivery-not-finalized") throw error;
        // Actual re-finalization needs the complete baseline already integrated into this head.
        // The historical tree may omit unrelated capabilities brought in by a developer's base merge.
        specBaseSha = behind ? mergeBase : target;
      }
    }
    if (!result) {
      const targetSpecs = await readCanonicalSpecs({ cwd: checkout, sha: specBaseSha, env, gitImpl });
      result = await prepareSinglePrDelivery({ ...preparation, specBaseSha, targetSpecs, write: true });
    }
    const refinalized = result.refinalized || commits.some(commit => commit.kind === "restore");
    if (result.disposition !== "already-finalized") {
      await git(["add", "-A", "--", "openspec"]);
      await git([...identity, "commit", "--quiet", "-m", `docs(openspec): ${refinalized ? "refinalize" : "finalize"} ${change}`]);
      commits.push({ kind: refinalized ? "refinalize" : "finalize", sha: await git(["rev-parse", "HEAD"]) });
    }
    const prospectiveHead = commits.at(-1)?.sha ?? head;
    const finalizedImplementation = parseImplementation(result.body);
    if (finalizedImplementation?.version !== 3 || !finalizedImplementation.archive || !finalizedImplementation.acceptanceManifest) {
      throw archiveFailure("delivery-not-finalized");
    }
    const finalBody = replaceImplementationMetadata(result.body, {
      version: 3,
      change,
      archive: finalizedImplementation.archive,
      acceptanceManifest: finalizedImplementation.acceptanceManifest,
      finalizedHead: prospectiveHead,
    });
    if (!commits.length && finalBody === (pull.body ?? "")) {
      return { disposition: "already-finalized", head, pushedHead: head, commits: [], bodyUpdated: false };
    }

    // Security: every commit this run pushes is either a merge of the exact target or a change confined to the change's paths.
    const finalPaths = result.paths ?? scope;
    let previous = head;
    for (const commit of commits) {
      if (commit.kind === "merge") {
        const parents = (await git(["rev-list", "--parents", "-n", "1", commit.sha])).split(" ").slice(1);
        if (parents.length !== 2 || parents[0] !== previous || parents[1] !== target) throw archiveFailure("finalization-push-scope", "merge");
        const targetChanges = new Set((await git(["diff", "--name-only", `${await git(["merge-base", target, previous])}`, target])).split("\n").filter(Boolean));
        const brought = (await git(["diff", "--name-only", previous, commit.sha])).split("\n").filter(Boolean);
        const foreign = brought.find(path => !targetChanges.has(path));
        if (foreign) throw archiveFailure("finalization-push-scope", foreign);
      } else {
        const files = (await git(["diff", "--name-only", "--no-renames", "-z", previous, commit.sha])).split("\0").filter(Boolean);
        assertArchiveDiff(files.map(filename => ({ status: "modified", filename })), finalPaths);
      }
      previous = commit.sha;
    }

    let pushedHead = head;
    if (commits.length) {
      const latestTarget = (await reader.get(`${prefix}/git/ref/heads/${targetBranch()}`)).object?.sha;
      if (latestTarget !== target) return { disposition: "retry", reason: "target-changed-before-push", head, pushedHead: head, commits, bodyUpdated: false };
      const pushed = await git(["push", "--quiet", `--force-with-lease=refs/heads/${branch}:${head}`, "origin", `HEAD:refs/heads/${branch}`], { allowFailure: true });
      if (pushed === null) return { disposition: "retry", reason: "head-changed-before-push", head, pushedHead: head, commits, bodyUpdated: false };
      pushedHead = commits.at(-1).sha;
    }
    let bodyUpdated = false;
    if (finalBody !== (pull.body ?? "")) {
      const current = await reader.get(`${prefix}/pulls/${number}`);
      if (current.body !== pull.body) return { disposition: "retry", reason: "body-changed-before-update", head, pushedHead, commits, bodyUpdated };
      if (current.head?.sha !== pushedHead) return { disposition: "retry", reason: "head-changed-before-body-update", head, pushedHead, commits, bodyUpdated };
      await publisher.mutate(`${prefix}/pulls/${number}`, "PATCH", { body: finalBody });
      bodyUpdated = true;
    }
    return { disposition: commits.length ? refinalized ? "refinalized" : "finalized" : "body-updated",
      head, pushedHead, commits, bodyUpdated, archive: result.paths?.archive ?? result.implementation?.archive ?? null };
  } catch (error) {
    if (error?.archiveCode === "finalization-head-changed") {
      const current = await reader.get(`${prefix}/pulls/${number}`);
      if (current.number === number && current.node_id === pull.node_id && SHA.test(current.head?.sha ?? "")
        && current.head.sha !== head && current.head.ref === branch && current.head.repo?.full_name === reader.repository
        && current.base?.ref === pull.base.ref && current.base.repo?.full_name === reader.repository) {
        return { disposition: "retry", reason: "head-changed-before-inspection", head, commits: [], bodyUpdated: false };
      }
    }
    throw error;
  } finally { await rm(root, { recursive: true, force: true }); }
}
