import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { deliveryStatus, deliverySummary } from "../scripts/delivery-status.mjs";
import { reportResult } from "../scripts/publish-openspec-finalization.mjs";

// Independent, exact-text regression oracle. Each named code is tested both as a draft result and a thrown failure.
const repairs: [string, string][] = [
  ["malformed-metadata metadata-object metadata-fields metadata-size metadata-label metadata-unclosed metadata-duplicate metadata-json metadata-duplicate-key implementation-identity delivery-paths delivery-head specification-pr archive-task-map",
    "Repair the delivery Automation JSON/fence to its schema and run delivery check-body before pushing again."],
  ["implementation-progress-missing implementation-progress-legacy-draft", "Add a valid Implementation outcome checklist and run delivery check-body."],
  ["implementation-progress-duplicate-section implementation-progress-count implementation-progress-item implementation-progress-duplicate implementation-progress-generic implementation-progress-validation",
    "Repair Implementation to one section of distinct delivered-outcome checkboxes and run delivery check-body."],
  ["acceptance-checklist-body", "Repair the body encoding/size and run delivery check-body."],
  ["acceptance-checklist-missing acceptance-checklist-duplicate-section acceptance-checklist-section acceptance-checklist-count acceptance-checklist-item acceptance-checklist-duplicate acceptance-checklist-generic",
    "Repair Acceptance to one section of 1–10 distinct plain delivered-behavior bullets and run delivery check-body."],
  ["acceptance-layout-phase acceptance-layout-sections acceptance-layout-proposal acceptance-layout-automation acceptance-version",
    "Restore the shared Proposal/Implementation/Acceptance/Automation body format and run delivery check-body."],
  ["missing-implementation-association", "Link the carried OpenSpec change in Automation before promotion."],
  ["delivery-change-count delivery-change-association", "Carry exactly one active OpenSpec change matching Automation; split multiple active changes into separate PRs. Historical archive edits do not count or require Automation."],
  ["active-change-path association-diff-identity association-diff", "Repair change paths or restore complete trustworthy PR-diff evidence, then rerun delivery."],
  ["delivery-target-stale", "Reconcile the unfinished delivery with the current default branch and rerun delivery; never refresh a clean ready head just for provenance."],
  ["delivery-tasks-missing", "Restore the linked change's tasks.md before rerunning delivery."],
  ["task-in-fence task-format task-identities task-designation task-designation-continuation", "Repair numbered task checkboxes/designations in tasks.md and rerun pinned validation."],
  ["tasks-incomplete", "Complete the linked change's open tasks before rerunning finalization."],
  ["implementation-progress-incomplete", "Complete the open Implementation outcomes before rerunning finalization."],
  ["artifacts-incomplete", "Supply the missing required planning artifacts and rerun pinned validation."],
  ["planning-artifacts-incomplete", "Restore the named required planning files, including .openspec.yaml, and run delivery check-body before publishing."],
  ["planning-artifacts-unpublished", "Stage the complete change directory, including hidden metadata, and rerun delivery check-body before pushing."],
  ["delivery-schema", "Use repository-local spec-driven planning with the required delivery artifacts and rerun delivery check-body."],
  ["delivery-preset", "Remove preset links and selection from the named YAML file, use repository-local spec-driven planning, and rerun delivery check-body."],
  ["delivery-unexpected-openspec-path", "Remove unrelated OpenSpec paths from this PR or split deliveries, then rerun delivery check-body."],
  ["malformed-implementation-metadata", "Repair the delivery Automation JSON/fence and run delivery check-body before pushing again."],
  ["delivery-version", "Use the version-3 delivery association and rerun delivery check-body."],
  ["event-identity event-drift finalization-head-changed", "Restore trustworthy event and current-head identity, then rerun delivery for the current PR head."],
  ["snapshot-changed", "Rerun delivery after the PR body, draft state and target stabilize; no snapshot was certified."],
  ["awaiting-finalization", "Read the finalizer refusal, repair the named artifacts or open outcomes, and rerun trusted finalization for this head."],
  ["agent-attribution", "Rewrite attributed commits under the maintainer identity without agent trailers and push with --force-with-lease."],
  ["commit-address", "Set your GitHub no-reply address as user.email, rewrite the named commits and trailers with it and push with --force-with-lease."],
  ["live-marker-committed", "Remove reserved live markers from publication and introduced commits; history repair needs the person's explicit permission. Never publish live source as a workaround."],
  ["live-marker-evidence", "Restore complete immutable tree and introduced-commit evidence, then rerun delivery; unknown marker evidence cannot pass."],
  ["repository-instructions repository-rules", "Run delivery instructions to diagnose the candidate. Keep managed instructions unchanged and use only the declared .delivery/repo.json schema and catalog."],
  ["repository-rules-merge-pending", "Resolve any real conflict, then rerun the required Delivery check on the current PR head once GitHub has current prospective merge evidence."],
  ["repository-rules-auto-merge", "Disarm auto-merge for this policy PR and use the fresh, serialized manual merge flow. The disarm event rechecks the head."],
  ["batch-unsealed", "Keep an accumulating batch draft. Only on the maintainer's seal request, complete all outcomes and add valid Acceptance."],
  ["batch-identity", "Use one verified same-repository batch branch into the repository's default target."],
  ["batch-policy-path batch-openspec", "Move repository policy, managed instructions or active OpenSpec work into a separate delivery PR."],
  ["delivery-artifact-missing delta-missing delta-path delivery-spec-missing delivery-content-missing", "Restore the named linked-change artifact/spec or correct its path, then rerun pinned validation."],
  ["openspec-operation", "Fix the reported OpenSpec diagnostic, rerun delivery openspec validate with --type change --strict --no-interactive, then rerun delivery."],
  ["openspec-version", "Refresh the trusted installation to the shared pinned OpenSpec version before rerunning delivery."],
  ["delivery-specs-diverged", "Restore canonical specs to the target baseline and express the change in deltas before rerunning delivery."],
  ["delivery-spec-base-invalidated", "Reconcile affected specs/configuration with the current target and rerun pinned validation."],
  ["finalization-merge-conflict", "Resolve the branch's real merge conflict and push the repaired head."],
  ["finalization-redraft-form", "Restore the finalized archive/metadata form or repair the redrafted change coherently before rerunning delivery."],
  ["finalization-archive-ambiguous archive-target-collision archive-move archive-target capability-path", "Repair the ambiguous/colliding archive destination or invalid capability path and rerun pinned validation."],
  ["archive-diff archive-diff-scope", "Repair finalization output so only the linked change/archive and its canonical specs are affected."],
  ["unsafe-path unsafe-generated-file unsafe-openspec-tree", "Remove unsafe paths, links or non-regular OpenSpec entries before rerunning delivery."],
  ["delivery-file-size spec-blob-size repository-tree spec-blob spec-blob-identity", "Restore bounded, trustworthy OpenSpec file/tree/blob evidence before rerunning delivery."],
  ["commit-identity commit-ancestry delivery-target-identity delivery-target-specs", "Restore valid commit/ancestry/target evidence and rerun delivery; do not promote from unknown history."],
  ["delivery-implementation-identity delivery-not-finalized delivery-known-gaps delivery-digest-input", "Repair the linked delivery identity/finalization inputs and rerun trusted finalization."],
  ["delivery-manifest-missing delivery-manifest-fields delivery-manifest-identity delivery-manifest-path delivery-manifest-date delivery-manifest-digest delivery-manifest-gaps", "Restore valid acceptance manifest data through trusted finalization, not a forged success record."],
  ["delivery-implementation-drift delivery-source-drift delivery-acceptance-drift delivery-content-drift delivery-gap-drift", "Reconcile the linked delivery's changed inputs and rerun trusted finalization to regenerate valid acceptance data."],
  ["archive-deadline finalization-git target-identity target-advanced", "Restore trusted Git/target access or rerun delivery after the operation/target stabilizes."],
  ["publication-app-setup publication-app-key publication-app-identity publication-app-permissions", "Repair the delivery App installation/id/key/existing permissions and rerun delivery."],
  ["publication-unavailable publication-request publication-route acceptance-pr-identity pull-request-ready-failed", "Resolve the reported publication/API/PR-identity refusal and rerun delivery."],
  ["github-unavailable github-not-found github-request github-response-size github-response-json github-pagination github-pagination-limit api-scope", "Restore complete authorized GitHub read access/responses and rerun delivery."],
  ["implementation-pr repository-identity finalization-candidate-identity ineligible-identity trusted-workflow-required", "Supply a valid same-repository PR/default-target identity through the trusted workflow."],
];
const failureCases = repairs.flatMap(([codes, action]) => codes.split(" ").flatMap(code => [
  [code, action, "failed"], [`draft-${code}`, action, "failed"],
  // Counted waiting and intentionally external identities have their separate successful cases below.
  ...(["tasks-incomplete", "implementation-progress-incomplete", "ineligible-identity"].includes(code) ? [] :
    [[`draft-${code}`, action, "blocked"], [`draft-${code}`, action, "skipped"]]),
]));
const waiting: [string, string][] = [
  ["closed", "Pull request is closed; nothing to promote or finalize."],
  ["unassociated", "No delivery checklist or linked change; nothing to promote."],
  ["legacy-version-1", "Legacy version-1 delivery is outside automatic version-3 finalization; nothing changed."],
  ["legacy-version-2", "Legacy version-2 delivery is outside automatic version-3 finalization; nothing changed."],
  ["draft", "PR stays draft: not a candidate for this inspection; nothing changed."],
  ["draft-ineligible-identity", "PR stays draft: fork or non-target candidate is outside App promotion; nothing changed."],
  ...["draft-head-changed", "draft-changed-before-ready", "draft-target-changed"].map(reason => [reason,
    "PR stays draft: snapshot changed during inspection; awaiting the next delivery event."] as [string, string]),
  ...["head-changed-before-inspection", "target-changed-before-push", "head-changed-before-push", "body-changed-before-update", "head-changed-before-body-update"].map(reason => [reason,
    "Delivery snapshot changed during reconciliation; no stale write was attempted; awaiting the next delivery event."] as [string, string]),
];

describe("every delivery reason's status and summary", () => {
  it.each(failureCases)("%s (%s; %s) fails with its exact repair instruction", (reason, action, disposition) => {
    const result = { disposition, reason };
    const message = `${reason.startsWith("draft-") ? "PR stays draft" : "Delivery refused"} (${reason}): ${action}`;
    const lines: string[] = [];
    expect(deliveryStatus(result)).toEqual({ exitCode: 1, message });
    expect(deliverySummary(7, result)).toBe(`- PR #7: ${message}`);
    expect(reportResult(result, line => lines.push(line))).toBe(1);
    expect(lines.at(-1)).toBe(`::error title=OpenSpec finalization::${message}`);
    expect(message).not.toMatch(/[\r\n]/);
  });

  it.each(waiting)("%s waits without a red check", (reason, message) => {
    const result = { disposition: reason.includes("changed") ? "retry" : "skipped", reason };
    const lines: string[] = [];
    expect(deliveryStatus(result)).toEqual({ exitCode: 0, message });
    expect(deliverySummary(7, result)).toBe(`- PR #7: ${message}`);
    expect(reportResult(result, line => lines.push(line))).toBe(0);
    expect(lines.join("\n")).not.toContain("::error");
  });

  it.each(["draft", "draft-implementation-progress-incomplete", "draft-tasks-incomplete"])("%s has counted waiting text", reason => {
    const source = reason === "draft-tasks-incomplete" ? "OpenSpec tasks" : "Implementation";
    for (const disposition of ["skipped", "blocked"]) {
      const result = { disposition, reason, progress: { source, open: 3, total: 6 } };
      expect(deliveryStatus(result)).toEqual({ exitCode: 0, message: `PR stays draft: 3 of 6 outcomes are open (${source}).` });
      expect(deliverySummary(7, result)).toBe(`- PR #7: PR stays draft: 3 of 6 outcomes are open (${source}).`);
      const lines: string[] = [];
      expect(reportResult(result, line => lines.push(line))).toBe(0);
      expect(lines.join("\n")).not.toContain("::error");
    }
  });

  it.each(["blocked", "skipped", "retry", "failed"])("unknown %s reasons fail closed", disposition => {
    const message = "PR stays draft (draft-new-reason): Inspect the named delivery tooling refusal and repair it before rerunning delivery.";
    const result = { disposition, reason: "draft-new-reason" };
    expect(deliveryStatus(result)).toEqual({ exitCode: 1, message });
    expect(deliverySummary(7, result)).toBe(`- PR #7: ${message}`);
    expect(reportResult(result, () => {})).toBe(1);
  });

  it.each(["promoted", "finalized", "refinalized", "already-finalized", "body-updated", "would-reconcile"])("%s keeps its existing successful result", disposition => {
    const result = { disposition, commits: [{ kind: "finalize", sha: "a".repeat(40) }], bodyUpdated: true,
      archive: "openspec/changes/archive/2026-09-16-example/" };
    expect(reportResult(result, () => {})).toBe(0);
    expect(deliverySummary(7, result)).toBe(`- PR #7: Delivery ${disposition}.; pushed finalize aaaaaaaa; body fence updated; archive openspec/changes/archive/2026-09-16-example/`);
  });

  it("covers every concrete reason in the approved classification table", async () => {
    const plan = await readFile("docs/plans/delivery-draft-not-failure.md", "utf8");
    const reasons = plan.split("\n").filter(line => line.startsWith("| `")).flatMap(line =>
      [...line.split("|")[1]!.matchAll(/`([a-z0-9]+(?:-[a-z0-9]+)*)`/g)].map(match => match[1]!));
    expect(reasons.length).toBeGreaterThan(100);
    const covered = new Set([...failureCases.map(([reason]) => reason), ...waiting.map(([reason]) => reason),
      "draft-implementation-progress-incomplete", "draft-tasks-incomplete"]);
    expect(reasons.filter(reason => !covered.has(reason))).toEqual([]);
    const followup = await readFile("docs/plans/delivery-spec-false-reds.md", "utf8");
    const observed = followup.split("\n").filter(line => line.startsWith("| `")).flatMap(line =>
      [...line.split("|")[1]!.matchAll(/`([a-z0-9]+(?:-[a-z0-9]+)*)`/g)].map(match => match[1]!));
    expect(observed.length).toBeGreaterThan(10);
    expect(observed.filter(reason => !covered.has(reason))).toEqual([]);
  });
});
