import { appendFile, readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { labelApi, createLabelApi, labelMetadata, listLabels, REFERENCE_REPOSITORY, validateManifest } from "./repository-labels.mjs";
import { formatApiError } from "./label-api.mjs";

const prefix = `repos/${REFERENCE_REPOSITORY}`;
const path = "labels/base.json";
const branchPrefix = "chore/reference-labels-";
const title = "chore(labels): reconcile reference definitions";
const same = (a, b) => JSON.stringify(labelMetadata(a)) === JSON.stringify(labelMetadata(b));
const signature = labels => JSON.stringify(labels.map(label => [label.id, label.node_id, labelMetadata(label)]).sort((a, b) => a[0] - b[0]));
export const referenceBody = `## Proposal

Accept validated edits to the managed reference labels and preserve their previous names for assignment-safe consumer renames.

## Implementation

- [x] Managed reference metadata and alias history match the validated source labels.

## Acceptance

- Stable reference identities and current names are validated before publication.
- Consumer definitions migrate on their next delivery event without automatic deletion.
`;

/** Pure reconciliation: event strings are data, identities are never inferred from names. */
export function reconcileReferenceManifest({ manifest, pendingManifest, live, event, bootstrapActor }) {
  validateManifest(manifest);
  if (pendingManifest) validateManifest(pendingManifest);
  if (event && (event.repository?.full_name !== REFERENCE_REPOSITORY || !["edited", "created", "deleted"].includes(event.action))) {
    throw new Error("reference reconciliation requires a matching label event");
  }
  const entries = Object.entries(manifest.labels);
  if (["under-review", "review-approved", "review-changes-needed"].some(key => !manifest.labels[key]?.reference)) {
    throw new Error("every original managed label requires a reference identity");
  }
  const bootstrap = event?.action === "created" && bootstrapActor && event.sender?.type === "Bot"
    && event.sender.login === bootstrapActor && entries.find(([, label]) => !label.reference && same(label, event.label));
  const matched = bootstrap || event && entries.find(([, label]) => label.reference?.id === event.label?.id);
  if (event && !matched) return { disposition: "unmanaged", manifest };
  if (matched && !bootstrap && matched[1].reference.nodeId !== event.label?.node_id) throw new Error("reference node identity mismatch");
  if (event?.action === "deleted") throw new Error("managed reference deleted; retain manifest and rebind only by reviewed change");
  if (event?.action === "created" && !bootstrap) return { disposition: "unmanaged", manifest };
  if (event?.changes?.name && typeof event.changes.name.from !== "string") throw new Error("invalid previous reference name");
  // Validate event metadata too, even if a later live edit supersedes this event.
  if (matched) validateManifest({ version: 1, labels: { "under-review": labelMetadata(event.label) } });
  const next = structuredClone(manifest);
  for (const [key, original] of entries) {
    // Unbound declarations do not block unrelated UI edits. Only the creation
    // webhook from our publication App, or its pending identity, can bind one.
    const pending = pendingManifest?.labels[key];
    // Compare the signed creation identity against any already-bound pending
    // identity; never let the pending snapshot mask a replacement creation.
    const ref = original.reference
      ?? (bootstrap?.[0] === key ? { id: event.label.id, nodeId: event.label.node_id, ...labelMetadata(event.label) } : pending?.reference);
    if (!ref) continue;
    const label = { ...original, reference: ref };
    const source = live.find(item => item.id === label.reference.id);
    if (!source || source.node_id !== label.reference.nodeId) throw new Error("managed reference missing or replaced; no destructive propagation");
    const fillsUnbound = bootstrap?.[0] === key && !pending?.reference;
    if (pending && !fillsUnbound && (pending.reference?.id !== label.reference.id || pending.reference?.nodeId !== label.reference.nodeId)) {
      throw new Error("pending reference identity changed; manual review required");
    }
    // Keep an intentional bootstrap request until normal sync applies it, provided the UI has not drifted.
    const desired = matched?.[0] !== key && same(source, label.reference) && !same(label, label.reference) ? labelMetadata(label) : labelMetadata(source);
    const history = [...(label.previousNames ?? []), ...(pending?.previousNames ?? []), label.name,
      ...(pending ? [pending.name] : []), ...(matched?.[0] === key && event.changes?.name ? [event.changes.name.from] : [])];
    const seen = new Set([desired.name]);
    const previousNames = history.filter(name => {
      // Validate before folding, including history supplied by stale events.
      validateManifest({ version: 1, labels: { "under-review": { name, color: label.color, description: "" } } });
      if (seen.has(name)) return false;
      seen.add(name); return true;
    });
    next.labels[key] = { ...desired, previousNames, reference: { id: source.id, nodeId: source.node_id, ...labelMetadata(source) } };
  }
  validateManifest(next);
  return { disposition: JSON.stringify(next) === JSON.stringify(manifest) ? "unchanged" : "reconciled", manifest: next };
}

async function pages(api, route) {
  const all = [];
  for (let page = 1; page <= 1000; page++) {
    const batch = await api("GET", `${prefix}/${route}${route.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
    if (!Array.isArray(batch) || batch.length > 100) throw new Error("invalid reference pagination");
    all.push(...batch);
    if (batch.length < 100) return all;
  }
  throw new Error("reference pagination limit exceeded");
}
async function manifestAt(api, ref) {
  const file = await api("GET", `${prefix}/contents/${path}?ref=${encodeURIComponent(ref)}`);
  if (file?.encoding !== "base64" || typeof file.content !== "string") throw new Error("invalid reference manifest response");
  return validateManifest(JSON.parse(Buffer.from(file.content, "base64").toString("utf8")));
}
async function headAt(api, branch) {
  const ref = await api("GET", `${prefix}/git/ref/heads/${encodeURIComponent(branch)}`);
  if (!/^[a-f0-9]{40}$/.test(ref?.object?.sha ?? "")) throw new Error("invalid reference branch head");
  return ref.object.sha;
}

/** An update-branch merge is safe only when it brings trusted base content and leaves our palette intact. */
async function trustedPendingCommits(api, commits, baseHead) {
  if (!commits.length) return false;
  for (const commit of commits) {
    if (commit.commit?.message === title) continue;
    if (!/^[a-f0-9]{40}$/.test(commit.sha ?? "") || commit.parents?.length !== 2
      || commit.parents.some(parent => !/^[a-f0-9]{40}$/.test(parent.sha ?? ""))) return false;
    const [topic, base] = commit.parents.map(parent => parent.sha);
    const ancestry = await api("GET", `${prefix}/compare/${base}...${baseHead}`);
    if (!["ahead", "identical"].includes(ancestry?.status) || ancestry.merge_base_commit?.sha !== base) return false;
    const refresh = await api("GET", `${prefix}/compare/${base}...${commit.sha}`);
    if (!Array.isArray(refresh?.files) || refresh.files.some(file => file.filename !== path || file.previous_filename)) return false;
    // A refresh must not smuggle a manual palette edit into an otherwise trusted merge.
    if (JSON.stringify(await manifestAt(api, topic)) !== JSON.stringify(await manifestAt(api, commit.sha))) return false;
  }
  return true;
}

/** Publish data only, through a topic PR. No API route in this function writes labels or the default branch. */
export async function reconcileReference({ api = labelApi, apply = false, event, now = Date.now, bootstrapActor }) {
  const repo = await api("GET", prefix);
  if (repo?.full_name !== REFERENCE_REPOSITORY || typeof repo.default_branch !== "string" || !repo.default_branch) throw new Error("invalid reference repository");
  const base = repo.default_branch;
  const baseHead = await headAt(api, base);
  const manifest = await manifestAt(api, baseHead);
  // Ignore unrelated events before looking at or publishing any pending PR.
  const bootstrap = event?.action === "created" && bootstrapActor && event.sender?.type === "Bot"
    && event.sender.login === bootstrapActor && Object.values(manifest.labels).some(label => !label.reference && same(label, event.label));
  if (event && !bootstrap && !Object.values(manifest.labels).some(label => label.reference?.id === event.label?.id)) {
    reconcileReferenceManifest({ manifest, live: [], event });
    return { disposition: "unmanaged", applied: false };
  }
  const pulls = (await pages(api, `pulls?state=open&base=${encodeURIComponent(base)}`)).filter(pull =>
    pull.head?.repo?.full_name === REFERENCE_REPOSITORY && pull.head?.ref?.startsWith(branchPrefix));
  if (pulls.length > 1) throw new Error("multiple reference PRs; manual review required");
  const pull = pulls[0];
  const branch = pull?.head.ref ?? `${branchPrefix}${now()}`;
  const head = pull ? await headAt(api, branch) : baseHead;
  let pendingManifest;
  if (pull) {
    const files = await pages(api, `pulls/${pull.number}/files`);
    const commits = await pages(api, `pulls/${pull.number}/commits`);
    if (pull.title !== title || files.some(file => file.filename !== path || file.previous_filename)
      || !await trustedPendingCommits(api, commits, baseHead)) {
      throw new Error("reference branch contains manual or unrelated edits; refusing to overwrite");
    }
    pendingManifest = await manifestAt(api, head);
  }
  const live = await listLabels(REFERENCE_REPOSITORY, api);
  const result = reconcileReferenceManifest({ manifest, pendingManifest, live, event, bootstrapActor });
  const content = `${JSON.stringify(result.manifest, null, 2)}\n`;
  const baseline = pendingManifest ?? manifest;
  const changed = JSON.stringify(result.manifest) !== JSON.stringify(baseline);
  const retire = pull && JSON.stringify(result.manifest) === JSON.stringify(manifest);
  if (!apply || (!changed && !retire)) return { ...result,
    disposition: retire ? "would-retire" : changed ? "would-publish" : "unchanged", applied: false, pr: pull?.html_url };
  // All preflight reads finish before writes. Optimistic ref updates reject sibling concurrent commits.
  if (signature(live) !== signature(await listLabels(REFERENCE_REPOSITORY, api))) throw new Error("reference labels changed during reconciliation; retry");
  if (await headAt(api, base) !== baseHead || (pull && await headAt(api, branch) !== head)) throw new Error("reference branch changed during reconciliation; retry");
  if (retire) {
    await api("POST", `${prefix}/issues/${pull.number}/comments`, {
      body: "The reference labels now match the accepted manifest on the default branch. Closing this no-op reconciliation pull request; a later reference edit will open a fresh one.",
    });
    await api("PATCH", `${prefix}/pulls/${pull.number}`, { state: "closed" });
    return { ...result, disposition: "retired", applied: true, pr: pull.html_url };
  }
  const commit = await api("GET", `${prefix}/git/commits/${head}`);
  if (!/^[a-f0-9]{40}$/.test(commit?.tree?.sha ?? "")) throw new Error("invalid reference commit tree");
  const tree = await api("POST", `${prefix}/git/trees`, { base_tree: commit.tree.sha,
    tree: [{ path, mode: "100644", type: "blob", content }] });
  const created = await api("POST", `${prefix}/git/commits`, { message: title, tree: tree.sha, parents: [head] });
  if (pull) await api("PATCH", `${prefix}/git/refs/heads/${encodeURIComponent(branch)}`, { sha: created.sha, force: false });
  else await api("POST", `${prefix}/git/refs`, { ref: `refs/heads/${branch}`, sha: created.sha });
  const published = pull
    ? await api("PATCH", `${prefix}/pulls/${pull.number}`, { body: referenceBody })
    : await api("POST", `${prefix}/pulls`, { title, head: branch, base, draft: true, body: referenceBody });
  return { ...result, disposition: "published", applied: true, pr: published.html_url ?? pull?.html_url };
}

export async function referenceMain(args, { api = labelApi, event } = {}) {
  const { values } = parseArgs({ args, options: { apply: { type: "boolean" } } });
  return reconcileReference({ api, event, apply: Boolean(values.apply) });
}
export async function referenceAutomationMain({ environment = process.env, api = labelApi, report = console.log } = {}) {
  try {
    if (environment.GITHUB_ACTIONS !== "true" || environment.GITHUB_REPOSITORY !== REFERENCE_REPOSITORY
      || !["label", "workflow_dispatch"].includes(environment.GITHUB_EVENT_NAME)) throw new Error("trusted reference workflow required");
    const apply = environment.REFERENCE_APPLY === "true";
    if (apply && (!environment.REFERENCE_APP_TOKEN || environment.GH_TOKEN !== environment.REFERENCE_APP_TOKEN)) throw new Error("separate reference App token required");
    const event = environment.GITHUB_EVENT_NAME === "label" ? JSON.parse(await readFile(environment.GITHUB_EVENT_PATH, "utf8")) : undefined;
    const bootstrapActor = /^[a-zA-Z0-9-]+$/.test(environment.REFERENCE_APP_SLUG ?? "") ? `${environment.REFERENCE_APP_SLUG}[bot]` : undefined;
    if (api === labelApi) api = createLabelApi({ token: environment.GH_TOKEN, credentialRole: apply ? "delivery-app" : "readiness-evidence", report });
    const result = await reconcileReference({ api, apply, event, bootstrapActor });
    // Only trusted enums/PR numbers are printed; UI strings stay in the JSON manifest diff.
    const message = `Reference labels: ${result.disposition}. UI edits propagate only after the reference PR merges and each consumer's next delivery event.`;
    report(message);
    const link = /^https:\/\/github\.com\/timurproko\/MyWorkflows\/pull\/[1-9]\d*$/.test(result.pr ?? "") ? `\n${result.pr}\n` : "";
    const data = result.manifest ? JSON.stringify(result.manifest, null, 2).replace(/[<>&`]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`) : "";
    if (environment.GITHUB_STEP_SUMMARY) await appendFile(environment.GITHUB_STEP_SUMMARY, `## Reference labels\n${message}\n${link}${data ? `\nProposed manifest (current main remains accepted until merge):\n\n\`\`\`json\n${data}\n\`\`\`\n` : ""}`);
    return 0;
  } catch (error) {
    const reasons = ["managed reference deleted", "managed reference missing or replaced", "invalid base-label manifest", "reference labels changed during reconciliation", "reference branch changed during reconciliation", "reference branch contains manual or unrelated edits"];
    const reason = reasons.find(value => error.message?.startsWith(value)) ?? "check managed identities, valid metadata/history, live reference access and pending PR edits";
    const message = `Reference label reconciliation blocked: ${reason}${formatApiError(error) ? `; ${formatApiError(error)}` : ""}. No consumer label writes or automatic deletion were attempted.`;
    report(`::warning::${message}`);
    if (environment.GITHUB_STEP_SUMMARY) await appendFile(environment.GITHUB_STEP_SUMMARY, `## Reference labels\n${message}\n`);
    return 1;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = await referenceAutomationMain();
