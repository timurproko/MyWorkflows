import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { archiveFailure, SHA } from "./openspec-archive-policy.mjs";
import { prepareSinglePrDelivery } from "./openspec-delivery-finalization.mjs";

const execute = promisify(execFile);
const same = (a, b) => a === null && b === null || Buffer.isBuffer(a) && Buffer.isBuffer(b) && a.equals(b);

/** A historical baseline is provenance, not an instruction to merge today's target into the head.
 * Snapshots are trusted Git trees (including missing blobs), never PR-supplied lists of affected paths.
 * Unknown ancestry/reads/replay/merge errors throw: they never authorize a branch write.
 */
export async function classifySpecBase({ baseline, target, head, change, archive, snapshot, ancestor, replay, mergeBase }) {
  if (![baseline, target, head].every(sha => SHA.test(sha ?? ""))) throw archiveFailure("delivery-target-identity");
  await ancestor(baseline, head);
  if (baseline === target) return { disposition: "valid", reason: "recorded baseline is current" };
  await ancestor(baseline, target);
  const [before, after, candidate] = await Promise.all([snapshot(baseline), snapshot(target), snapshot(head)]);
  const deltaRoot = `${archive ?? `openspec/changes/${change}/`}specs/`;
  const specs = [...candidate.entries.keys()].filter(path => path.startsWith(deltaRoot) && path.endsWith("/spec.md"))
    .map(path => `openspec/specs/${path.slice(deltaRoot.length)}`);
  const paths = new Set([...before.entries.keys(), ...after.entries.keys()]);
  // Another copy of this change is a collision, not ordinary baseline freshness.
  const sensitive = [...paths].filter(path => path.startsWith(`openspec/changes/${change}/`)
    || path.startsWith("openspec/changes/archive/") && new RegExp(`^openspec/changes/archive/\\d{4}-\\d{2}-\\d{2}-${change}/`).test(path));
  for (const path of sensitive) {
    if (!same(await before.blob(path), await after.blob(path))) return { disposition: "invalidated", reason: "finalization inputs changed", path };
  }
  const configurationPaths = [];
  for (const path of [...paths].filter(path => path === "openspec/config.yaml" || path.startsWith("openspec/schemas/"))) {
    if (!same(await before.blob(path), await after.blob(path))) configurationPaths.push(path);
  }
  const changed = [];
  for (const path of specs) if (!same(await before.blob(path), await after.blob(path))) changed.push(path);
  if (!changed.length && !configurationPaths.length) return { disposition: "valid", reason: "independent target advance" };
  // Even config comments may be independent: validate/replay with current config before requesting repair.
  if (archive && replay) {
    const replayed = await replay({ candidate, target: after, specs, configurationPaths });
    if (await everySpec(specs, async path => same(replayed.get(path), await candidate.blob(path)))) {
      return { disposition: "valid", reason: "delta replay preserves finalized specs" };
    }
    // A squash merge of the head writes Git's three-way merge of each spec. Where that merge is clean and equals the
    // delta replayed onto the target, the target already receives the finalized specs without first being merged in.
    if (mergeBase) {
      const base = await snapshot(await mergeBase(target, head));
      if (await everySpec(specs, async path => {
        const merged = await mergeSpecBytes({ base: await base.blob(path), ours: await candidate.blob(path), theirs: await after.blob(path) });
        return merged.clean && same(merged.bytes, replayed.get(path));
      })) return { disposition: "valid", reason: "conflict-free merge matches delta replay" };
    }
  }
  return { disposition: "invalidated", reason: "affected finalization inputs changed", paths: [...changed, ...configurationPaths] };
}

async function everySpec(specs, test) {
  for (const path of specs) if (!await test(path)) return false;
  return true;
}

/** Git's own content merge of one file's three versions (null where a version has no file), with the histogram diff
 * merge-ort uses. As in Git, a side that changed nothing takes the other side, and a deletion against a change conflicts.
 */
export async function mergeSpecBytes({ base, ours, theirs }) {
  if (same(ours, theirs)) return { clean: true, bytes: ours };
  if (same(base, ours)) return { clean: true, bytes: theirs };
  if (same(base, theirs)) return { clean: true, bytes: ours };
  if (ours === null || theirs === null) return { clean: false, bytes: null };
  const root = await mkdtemp(join(tmpdir(), "delivery-spec-merge-"));
  try {
    const files = [["ours", ours], ["base", base ?? Buffer.alloc(0)], ["theirs", theirs]].map(([name, bytes]) => [join(root, name), bytes]);
    for (const [path, bytes] of files) await writeFile(path, bytes);
    // No configuration or enclosing repository may change how the merge reads its inputs.
    const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: root, USERPROFILE: root,
      GIT_CONFIG_GLOBAL: join(root, "no-config"), GIT_CONFIG_NOSYSTEM: "1", GIT_CEILING_DIRECTORIES: dirname(root) };
    try {
      const { stdout } = await execute("git", ["merge-file", "-p", "--diff-algorithm=histogram", ...files.map(([path]) => path)],
        { cwd: root, env, encoding: "buffer", maxBuffer: 16 * 1024 * 1024 });
      return { clean: true, bytes: Buffer.from(stdout) };
    } catch (error) {
      // merge-file exits with its conflict count; 128 and above, a signal or a missing program are failures, not conflicts.
      if (Number.isInteger(error?.code) && error.code > 0 && error.code < 128) return { clean: false, bytes: null };
      throw archiveFailure("finalization-git", "merge-file");
    }
  } finally { await rm(root, { recursive: true, force: true }); }
}

/** Replay using only the centrally pinned tool, in a data-only sandbox, with no inherited credentials/hooks.
 * Ignore provenance-only acceptance.md differences. Returns each affected canonical spec's replayed bytes, null where
 * the replay leaves no file.
 */
export async function replaySpecSnapshot({ candidate, target, specs, configurationPaths = [], body, implementation, repository, number, targetSha,
  toolRoot = resolve("node_modules/@fission-ai/openspec") }) {
  const root = await mkdtemp(join(tmpdir(), "delivery-spec-replay-"));
  // Other changes' archives are never read by the replay, yet each costs one GitHub read; a mature repository holds
  // thousands, enough to outlast the Delivery check's time limit. Every copy of this change stays, so an ambiguous
  // archive is still refused.
  const ownArchive = new RegExp(`^openspec/changes/archive/\\d{4}-\\d{2}-\\d{2}-${implementation.change.replaceAll("-", "\\-")}/`);
  const replayed = path => !path.startsWith("openspec/changes/archive/") || ownArchive.test(path);
  try {
    for (const path of [...candidate.entries.keys()].filter(replayed)) {
      const bytes = await candidate.blob(path);
      await mkdir(join(root, path, ".."), { recursive: true });
      await writeFile(join(root, path), bytes);
    }
    for (const path of configurationPaths) {
      const bytes = await target.blob(path);
      if (bytes === null) await rm(join(root, path), { force: true });
      else { await mkdir(join(root, path, ".."), { recursive: true }); await writeFile(join(root, path), bytes); }
    }
    const targetSpecs = new Map();
    for (const path of candidate.entries.keys()) if (path.startsWith("openspec/specs/")) targetSpecs.set(path, await candidate.blob(path));
    for (const path of specs) {
      const bytes = await target.blob(path);
      if (bytes === null) targetSpecs.delete(path);
      else targetSpecs.set(path, bytes);
    }
    const result = await prepareSinglePrDelivery({ root, change: implementation.change, repository, sourcePr: number, body,
      specBaseSha: targetSha, targetSpecs, write: false, toolRoot });
    // The sandbox starts as the candidate, so a spec the replay did not write keeps the candidate's bytes.
    const output = new Map();
    for (const path of specs) {
      const written = result.changes.find(entry => entry.filename === path);
      output.set(path, written ? written.data : await candidate.blob(path));
    }
    return output;
  } finally { await rm(root, { recursive: true, force: true }); }
}
