/** Reporting only: a successful waiting check never grants permission to promote or merge. */
const WAITING = new Map([
  ["closed", "Pull request is closed; nothing to promote or finalize."],
  ["unassociated", "No delivery checklist or linked change; nothing to promote."],
  ["legacy-version-1", "Legacy version-1 delivery is outside automatic version-3 finalization; nothing changed."],
  ["legacy-version-2", "Legacy version-2 delivery is outside automatic version-3 finalization; nothing changed."],
  ["draft", "PR stays draft: not a candidate for this inspection; nothing changed."],
  ["batch-accumulating", "PR stays draft: batch is accumulating; wait for the maintainer to request a seal. No promotion or writes."],
  ["draft-ineligible-identity", "PR stays draft: fork or non-target candidate is outside App promotion; nothing changed."],
  ...["draft-head-changed", "draft-changed-before-ready", "draft-target-changed"].map(reason =>
    [reason, "PR stays draft: snapshot changed during inspection; awaiting the next delivery event."]),
  ...["head-changed-before-inspection", "target-changed-before-push", "head-changed-before-push", "body-changed-before-update", "head-changed-before-body-update"].map(reason =>
    [reason, "Delivery snapshot changed during reconciliation; no stale write was attempted; awaiting the next delivery event."]),
]);
const COUNTED = new Set(["draft", "draft-implementation-progress-incomplete", "draft-tasks-incomplete"]);
const SUCCESS = new Set(["promoted", "finalized", "refinalized", "already-finalized", "body-updated", "would-reconcile"]);

// Exact code groups, not prefix-based success rules. Bare codes cover thrown ready-finalization failures too.
const REPAIRS = new Map();
function repair(codes, action) {
  for (const code of codes.split(" ")) REPAIRS.set(code, action);
}
repair("malformed-metadata metadata-object metadata-fields metadata-size metadata-label metadata-unclosed metadata-duplicate metadata-json metadata-duplicate-key implementation-identity delivery-paths delivery-head specification-pr archive-task-map",
  "Repair the delivery Automation JSON/fence to its schema and run delivery check-body before pushing again.");
repair("implementation-progress-missing implementation-progress-legacy-draft",
  "Add a valid Implementation outcome checklist and run delivery check-body.");
repair("implementation-progress-duplicate-section implementation-progress-count implementation-progress-item implementation-progress-duplicate implementation-progress-generic implementation-progress-validation",
  "Repair Implementation to one section of distinct delivered-outcome checkboxes and run delivery check-body.");
repair("acceptance-checklist-body", "Repair the body encoding/size and run delivery check-body.");
repair("acceptance-checklist-missing acceptance-checklist-duplicate-section acceptance-checklist-section acceptance-checklist-count acceptance-checklist-item acceptance-checklist-duplicate acceptance-checklist-generic",
  "Repair Acceptance to one section of 1–10 distinct plain delivered-behavior bullets and run delivery check-body.");
repair("acceptance-layout-phase acceptance-layout-sections acceptance-layout-proposal acceptance-layout-automation acceptance-version",
  "Restore the shared Proposal/Implementation/Acceptance/Automation body format and run delivery check-body.");
repair("batch-unsealed", "Keep an accumulating batch draft. Only on the maintainer's seal request, complete all outcomes and add valid Acceptance.");
repair("batch-identity", "Use one verified same-repository batch branch into the repository's default target.");
repair("batch-policy-path batch-openspec", "Move repository policy, managed instructions or active OpenSpec work into a separate delivery PR.");
repair("missing-implementation-association", "Link the carried OpenSpec change in Automation before promotion.");
repair("delivery-change-count delivery-change-association",
  "Carry exactly one active OpenSpec change matching Automation; split multiple active changes into separate PRs. Historical archive edits do not count or require Automation.");
repair("delivery-unexpected-openspec-path", "Remove unrelated OpenSpec paths from this PR or split deliveries, then rerun delivery check-body.");
repair("malformed-implementation-metadata", "Repair the delivery Automation JSON/fence and run delivery check-body before pushing again.");
repair("delivery-version", "Use the version-3 delivery association and rerun delivery check-body.");
repair("event-identity event-drift finalization-head-changed", "Restore trustworthy event and current-head identity, then rerun delivery for the current PR head.");
repair("snapshot-changed", "Rerun delivery after the PR body, draft state and target stabilize; no snapshot was certified.");
repair("awaiting-finalization", "Read the finalizer refusal, repair the named artifacts or open outcomes, and rerun trusted finalization for this head.");
repair("agent-attribution", "Rewrite attributed commits under the maintainer identity without agent trailers and push with --force-with-lease.");
repair("commit-address", "Set your GitHub no-reply address as user.email, rewrite the named commits and trailers with it and push with --force-with-lease.");
repair("live-marker-committed", "Remove reserved live markers from publication and introduced commits; history repair needs the person's explicit permission. Never publish live source as a workaround.");
repair("live-marker-evidence", "Restore complete immutable tree and introduced-commit evidence, then rerun delivery; unknown marker evidence cannot pass.");
repair("repository-instructions repository-rules", "Run delivery instructions to diagnose the candidate. Keep managed instructions unchanged and use only the declared .delivery/repo.json schema and catalog.");
repair("repository-rules-merge-pending", "Resolve any real conflict, then rerun the required Delivery check on the current PR head once GitHub has current prospective merge evidence.");
repair("repository-rules-auto-merge", "Disarm auto-merge for this policy PR and use the fresh, serialized manual merge flow. The disarm event rechecks the head.");
repair("active-change-path association-diff-identity association-diff",
  "Repair change paths or restore complete trustworthy PR-diff evidence, then rerun delivery.");
repair("delivery-target-stale",
  "Reconcile the unfinished delivery with the current default branch and rerun delivery; never refresh a clean ready head just for provenance.");
repair("delivery-tasks-missing", "Restore the linked change's tasks.md before rerunning delivery.");
repair("task-in-fence task-format task-identities task-designation task-designation-continuation",
  "Repair numbered task checkboxes/designations in tasks.md and rerun pinned validation.");
repair("tasks-incomplete", "Complete the linked change's open tasks before rerunning finalization.");
repair("implementation-progress-incomplete", "Complete the open Implementation outcomes before rerunning finalization.");
repair("artifacts-incomplete", "Supply the missing required planning artifacts and rerun pinned validation.");
repair("planning-artifacts-incomplete", "Restore the named required planning files, including .openspec.yaml, and run delivery check-body before publishing.");
repair("delivery-schema", "Use repository-local spec-driven planning with the required delivery artifacts and rerun delivery check-body.");
repair("delivery-preset", "Remove preset links and selection from the named YAML file, use repository-local spec-driven planning, and rerun delivery check-body.");
repair("planning-artifacts-unpublished", "Stage the complete change directory, including hidden metadata, and rerun delivery check-body before pushing.");
repair("delivery-artifact-missing delta-missing delta-path delivery-spec-missing delivery-content-missing",
  "Restore the named linked-change artifact/spec or correct its path, then rerun pinned validation.");
repair("openspec-operation",
  "Fix the reported OpenSpec diagnostic, rerun delivery openspec validate with --type change --strict --no-interactive, then rerun delivery.");
repair("openspec-version", "Refresh the trusted installation to the shared pinned OpenSpec version before rerunning delivery.");
repair("delivery-specs-diverged", "Restore canonical specs to the target baseline and express the change in deltas before rerunning delivery.");
repair("delivery-spec-base-invalidated", "Reconcile affected specs/configuration with the current target and rerun pinned validation.");
repair("finalization-merge-conflict", "Resolve the branch's real merge conflict and push the repaired head.");
repair("finalization-redraft-form", "Restore the finalized archive/metadata form or repair the redrafted change coherently before rerunning delivery.");
repair("finalization-archive-ambiguous archive-target-collision archive-move archive-target capability-path",
  "Repair the ambiguous/colliding archive destination or invalid capability path and rerun pinned validation.");
repair("archive-diff archive-diff-scope", "Repair finalization output so only the linked change/archive and its canonical specs are affected.");
repair("unsafe-path unsafe-generated-file unsafe-openspec-tree", "Remove unsafe paths, links or non-regular OpenSpec entries before rerunning delivery.");
repair("delivery-file-size spec-blob-size repository-tree spec-blob spec-blob-identity",
  "Restore bounded, trustworthy OpenSpec file/tree/blob evidence before rerunning delivery.");
repair("commit-identity commit-ancestry delivery-target-identity delivery-target-specs",
  "Restore valid commit/ancestry/target evidence and rerun delivery; do not promote from unknown history.");
repair("delivery-implementation-identity delivery-not-finalized delivery-known-gaps delivery-digest-input",
  "Repair the linked delivery identity/finalization inputs and rerun trusted finalization.");
repair("delivery-manifest-missing delivery-manifest-fields delivery-manifest-identity delivery-manifest-path delivery-manifest-date delivery-manifest-digest delivery-manifest-gaps",
  "Restore valid acceptance manifest data through trusted finalization, not a forged success record.");
repair("delivery-implementation-drift delivery-source-drift delivery-acceptance-drift delivery-content-drift delivery-gap-drift",
  "Reconcile the linked delivery's changed inputs and rerun trusted finalization to regenerate valid acceptance data.");
repair("archive-deadline finalization-git target-identity target-advanced",
  "Restore trusted Git/target access or rerun delivery after the operation/target stabilizes.");
repair("publication-app-setup publication-app-key publication-app-identity publication-app-permissions",
  "Repair the delivery App installation/id/key/existing permissions and rerun delivery.");
repair("publication-unavailable publication-request publication-route acceptance-pr-identity pull-request-ready-failed",
  "Resolve the reported publication/API/PR-identity refusal and rerun delivery.");
repair("github-unavailable github-not-found github-request github-response-size github-response-json github-pagination github-pagination-limit api-scope",
  "Restore complete authorized GitHub read access/responses and rerun delivery.");
repair("implementation-pr repository-identity finalization-candidate-identity ineligible-identity trusted-workflow-required",
  "Supply a valid same-repository PR/default-target identity through the trusted workflow.");

export function deliveryRepairAction(reason) {
  const code = typeof reason === "string" ? reason.replace(/^draft-/, "") : "internal-error";
  return REPAIRS.get(code) ?? "Inspect the named delivery tooling refusal and repair it before rerunning delivery.";
}

// Treat candidate text as data in Markdown and workflow-command messages, not markup or new commands.
export function safeStatusText(value) {
  return String(value ?? "").replace(/[\x00-\x1f\x7f-\x9f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 2000)
    .replaceAll("::", ": :").replace(/[&<>`*_[\]\\]/g, character => `&#${character.codePointAt(0)};`);
}

function validProgress(value, source) {
  return value?.source === source && Number.isSafeInteger(value.open) && Number.isSafeInteger(value.total)
    && value.open > 0 && value.open <= value.total;
}

/** An explicit waiting allowlist; neither a skipped disposition nor an unknown reason implies success. */
export function deliveryStatus(result) {
  const reason = result.reason;
  if (result.disposition !== "failed" && reason === "draft-artifacts-incomplete"
    && Array.isArray(result.missingArtifacts) && result.missingArtifacts.length > 0 && result.missingArtifacts.length <= 5
    && new Set(result.missingArtifacts).size === result.missingArtifacts.length
    && new Set(result.missingArtifacts.map(path => typeof path === "string" ? path.split("/")[2] : null)).size === 1
    && result.missingArtifacts.every(path => typeof path === "string"
      && /^openspec\/changes\/[a-z0-9]+(?:-[a-z0-9]+)*\/(?:\.openspec\.yaml|proposal\.md|design\.md|tasks\.md|specs\/\*\*\/spec\.md)$/.test(path))) {
    return { exitCode: 0, message: `PR stays draft: planning files are still missing: ${result.missingArtifacts.map(safeStatusText).join(", ")}. Complete and stage the plan, then run delivery check-body. No promotion or writes.` };
  }
  if (result.disposition !== "failed" && COUNTED.has(reason) && result.progress) {
    const source = reason === "draft-tasks-incomplete" ? "OpenSpec tasks" : "Implementation";
    if (validProgress(result.progress, source)) {
      const { open, total } = result.progress;
      let message = `PR stays draft: ${open} of ${total} outcomes are open (${source}).`;
      const implementation = result.implementationProgress;
      if (source === "OpenSpec tasks" && implementation?.source === "Implementation" && implementation.open === 0
        && Number.isSafeInteger(implementation.total) && implementation.total > 0) {
        message += ` PR Implementation: all ${implementation.total} outcomes are checked; OpenSpec tasks remain open.`;
      }
      return { exitCode: 0, message };
    }
  } else if (result.disposition !== "failed" && WAITING.has(reason)) {
    return { exitCode: 0, message: WAITING.get(reason) };
  }
  if (!reason && SUCCESS.has(result.disposition)) return { exitCode: 0, message: `Delivery ${safeStatusText(result.disposition)}.` };
  const detail = result.detail ? ` ${safeStatusText(result.detail)}` : "";
  const prefix = reason?.startsWith("draft-") ? "PR stays draft" : "Delivery refused";
  return { exitCode: 1, message: `${prefix} (${safeStatusText(reason ?? "internal-error")}): ${deliveryRepairAction(reason)}${detail}` };
}

export function deliverySummary(number, result) {
  const { message } = deliveryStatus(result);
  const commits = result.commits?.length ? `; pushed ${result.commits.map(commit => `${safeStatusText(commit.kind)} ${safeStatusText(commit.sha?.slice(0, 8))}`).join(", ")}` : "";
  return `- PR #${number}: ${message}${commits}${result.bodyUpdated ? "; body fence updated" : ""}${result.archive ? `; archive ${safeStatusText(result.archive)}` : ""}`;
}
