# Expected draft waiting is not a failed delivery

Status: approved and implemented in PR #50; amended by `docs/plans/delivery-spec-false-reds.md` (PR #52) for structured missing draft files and exact-head races. See `docs/delivery-status.md` for current behavior.

## Problem and boundary

The shared **Promote or finalize the delivery** job turns every `blocked` result into exit 1. In particular, `draft-tasks-incomplete` is ordinary unfinished work, not a broken pipeline. The example is [herdr-app PR 154's delivery job](https://github.com/timurproko/herdr-app/actions/runs/46711345496/job/142871369889).

Change reporting/classification, not eligibility: every refusal still prevents promotion. Expected unfinished work succeeds with a plain, non-error job-summary notice. Actionable body, artifact, validation, identity or infrastructure errors fail and give a one-line next action. No `continue-on-error`, catch-all success, new credential, consumer edit, protection change or ready-head gating change.

There is no `openspec/` directory in this repository; the plan lives here and the draft PR omits Automation.

## Current reporting paths

- `.github/workflows/delivery.yml`, job `finalize`, invokes `scripts/publish-openspec-finalization.mjs` directly. Its exit status controls this job, not the separate required **Delivery check**.
- `reconcileFinalization` classifies candidates, sends unlinked drafts through `promotePlainDraft`, and linked version-3 drafts through `promoteCompletedDraft`.
- Linked drafts call `draftBlock`: before a complete Implementation checklist, even malformed content becomes `skipped`; after it, every content refusal becomes `blocked`. This conflates unfinished OpenSpec tasks with errors.
- Plain drafts also skip progress parsing errors. A completed plain draft's invalid body, missing association or stale target is blocked.
- `reportResult` fails only `blocked`; the summary currently exposes dispositions/reason codes rather than a helpful explanation. Thrown errors always exit 1 through a separate catch/summary path. Both paths need consistent reporting, including safe diagnostic detail.

## Classification table

**A = expected waiting/non-candidate; exit 0, no error annotation. B = actionable refusal; exit 1 with the stated one-line fix in the summary and error annotation.** No row authorizes promotion. The table covers successful skips as well as `blocked` and thrown failures so validation cannot hide behind an old skip disposition. Where listed as `draft-<code>`, apply the same B rule to the underlying thrown code. Codes grouped in a cell share the same action, but each concrete code gets its own regression row.

### Waiting, non-candidates and snapshot races

| Reason(s) | Class | Summary / next action |
| --- | --- | --- |
| `draft-implementation-progress-incomplete` | A | PR stays draft because N of M Implementation outcomes are open. Continue ordinary work; no pipeline repair is needed. |
| `draft-tasks-incomplete` | A | PR stays draft because N of M outcomes are open; identify the incomplete OpenSpec task checklist and include its actual open/total counts. Do not equate complete PR-body ticks with complete OpenSpec tasks. |
| `draft` | A | Incomplete plain delivery: same counted outcome notice. In read-only candidate audit mode: draft is not eligible for that audit; no mutation attempted. Preserve context rather than guessing counts. |
| `closed` | A | Pull request is closed; nothing to promote or finalize. |
| `unassociated` | A | No linked change and no Implementation checklist: not a delivery candidate; nothing to promote. A completed plain checklist still goes through all existing validators/association checks. |
| `legacy-version-1`, `legacy-version-2` | A | Legacy linked delivery is outside version-3 automatic promotion/finalization; no mutation attempted. Do not silently reinterpret its legacy contract. |
| `draft-ineligible-identity` | A | Fork or non-target candidate is intentionally outside App promotion; nothing was changed. Malformed same-repository identity evidence is B, not an ordinary fork skip. |
| `draft-head-changed`, `draft-changed-before-ready`, `draft-target-changed` | A | Snapshot changed while inspecting; left draft without writes, awaiting the next normal delivery event. No retry loop or guard bypass. |
| `head-changed-before-inspection`, `target-changed-before-push`, `head-changed-before-push`, `body-changed-before-update`, `head-changed-before-body-update` | A | Concurrent ready reconciliation changed the snapshot; no stale write. Preserve existing exit 0, commit/write evidence and next-event behavior. These are not draft-only paths. |

### Body and association repairs

| Reason(s) | Class | One-line fix |
| --- | --- | --- |
| `malformed-metadata` | B | Repair the Automation JSON/fence and run `delivery check-body` before pushing again. Previously a silent skip; preserve refusal, not its misleading colour. |
| `draft-implementation-progress-missing`, `draft-implementation-progress-legacy-draft` | B | Add a valid Implementation outcome checklist to the linked delivery body. Missing progress in an ordinary unlinked/non-delivery PR remains the A `unassociated` case above. |
| `draft-implementation-progress-duplicate-section`, `draft-implementation-progress-count`, `draft-implementation-progress-item`, `draft-implementation-progress-duplicate`, `draft-implementation-progress-generic`, `draft-implementation-progress-validation` | B | Repair Implementation to one section of distinct delivered-outcome checkboxes and run `delivery check-body`. This applies even when parsing fails before completeness is known. |
| `draft-acceptance-checklist-body` | B | Repair the body encoding/size and run `delivery check-body`. |
| `draft-acceptance-checklist-missing`, `draft-acceptance-checklist-duplicate-section`, `draft-acceptance-checklist-section`, `draft-acceptance-checklist-count`, `draft-acceptance-checklist-item`, `draft-acceptance-checklist-duplicate`, `draft-acceptance-checklist-generic` | B | Repair Acceptance to one section of 1–10 distinct plain delivered-behavior bullets and run `delivery check-body`. Missing Acceptance is checked only when existing promotion validators require it, not during ordinary unfinished work. |
| `draft-acceptance-layout-phase`, `draft-acceptance-layout-sections`, `draft-acceptance-layout-proposal`, `draft-acceptance-layout-automation`, `draft-acceptance-version` | B | Restore the shared Proposal/Implementation/Acceptance/Automation body format and run `delivery check-body`. |
| `draft-missing-implementation-association` / `missing-implementation-association` | B | Link the carried OpenSpec change in Automation before promotion. |
| `draft-delivery-change-count`, `draft-delivery-change-association` | B | Carry exactly one active OpenSpec change matching Automation; split multiple active changes into separate PRs. Historical archive edits do not count or require Automation. |
| `draft-active-change-path`, `active-change-path`, `association-diff-identity`, `association-diff` | B | Repair change paths or restore complete trustworthy PR-diff evidence, then rerun delivery. |
| `draft-delivery-target-stale` | B | Update the unfinished plain delivery branch against the current default branch and rerun delivery; never refresh a clean ready head just for provenance. |

### OpenSpec, artifact and integrity repairs

| Reason(s) | Class | One-line fix |
| --- | --- | --- |
| `draft-delivery-tasks-missing` | B | Legacy unstructured missing-task errors remain repair; follow-up #52 emits structured draft-artifacts-incomplete waiting for ordinary absent planning files. |
| `planning-artifacts-incomplete`, `draft-planning-artifacts-incomplete`, `planning-artifacts-unpublished`, `draft-planning-artifacts-unpublished`, `delivery-schema`, `draft-delivery-schema` | B | Restore/stage the complete repository-local spec-driven plan including metadata and design, then rerun delivery check-body. Only the structured draft-artifacts-incomplete reporting result is waiting. |
| `draft-task-in-fence`, `draft-task-format`, `draft-task-identities`, `draft-task-designation`, `draft-task-designation-continuation` | B | Repair numbered task checkboxes/designations in tasks.md and rerun pinned validation. |
| `draft-artifacts-incomplete` | A with structured known missing planning paths; otherwise B | Follow-up #52 corrects this classification: ordinary absent draft planning files wait green without promotion. Missing counts/paths are never invented, schema/home/validation failures remain B, and ready artifacts remain mandatory. |
| `draft-delivery-artifact-missing` / `delivery-artifact-missing`, `draft-delta-missing`, `draft-delta-path`, `draft-delivery-spec-missing`, `delivery-content-missing` | B | Restore the named linked-change artifact/spec or correct its path, then rerun pinned validation. |
| `draft-openspec-operation` | B | Fix the reported OpenSpec status/strict-validation/archive diagnostic and rerun the matching `delivery openspec` command; retain sanitized detail instead of only a code. |
| `draft-openspec-version` | B | Refresh the trusted installation to the shared pinned OpenSpec version before rerunning delivery. |
| `draft-delivery-specs-diverged` | B | Restore canonical specs to the target baseline and express the change in deltas before rerunning delivery. |
| `draft-delivery-spec-base-invalidated` | B | Reconcile affected specs/configuration with the current target and rerun pinned validation. |
| `draft-finalization-merge-conflict` | B | Resolve the branch's real merge conflict and push the repaired head. |
| `draft-finalization-redraft-form` | B | Restore the finalized archive/metadata form or repair the redrafted change coherently before rerunning delivery. |
| `draft-finalization-archive-ambiguous`, `draft-archive-target-collision`, `draft-archive-move`, `draft-archive-target`, `draft-capability-path` | B | Repair the ambiguous/colliding archive destination or invalid capability path and rerun pinned validation. |
| `draft-archive-diff`, `draft-archive-diff-scope` | B | Repair finalization output so only the linked change/archive and its canonical specs are affected. |
| `draft-unsafe-path`, `draft-unsafe-generated-file`, `draft-unsafe-openspec-tree`, `unsafe-path`, `unsafe-openspec-tree` | B | Remove unsafe paths, links or non-regular OpenSpec entries before rerunning delivery. |
| `draft-delivery-file-size`, `draft-spec-blob-size`, `draft-repository-tree`, `repository-tree`, `spec-blob`, `spec-blob-size`, `spec-blob-identity` | B | Restore bounded, trustworthy OpenSpec file/tree/blob evidence before rerunning delivery. |
| `draft-commit-identity`, `draft-commit-ancestry`, `draft-delivery-target-identity`, `draft-delivery-target-specs`, `commit-identity`, `commit-ancestry` | B | Restore valid commit/ancestry/target evidence and rerun delivery; do not authorize promotion from unknown history. |
| `draft-delivery-implementation-identity`, `draft-delivery-not-finalized`, `draft-delivery-known-gaps`, `draft-delivery-digest-input` | B | Repair the linked delivery identity/finalization inputs and rerun trusted finalization. |
| `draft-metadata-object`, `draft-metadata-fields`, `draft-metadata-size`, `draft-metadata-label`, `draft-metadata-unclosed`, `draft-metadata-duplicate`, `draft-metadata-json`, `draft-metadata-duplicate-key`, `draft-implementation-identity`, `draft-delivery-paths`, `draft-delivery-head`, `draft-specification-pr`, `draft-archive-task-map` | B | Repair the delivery metadata to its schema and rerun `delivery check-body`; candidate metadata errors may surface as `malformed-metadata` instead. |
| `draft-delivery-manifest-missing`, `draft-delivery-manifest-fields`, `draft-delivery-manifest-identity`, `draft-delivery-manifest-path`, `draft-delivery-manifest-date`, `draft-delivery-manifest-digest`, `draft-delivery-manifest-gaps` | B | Restore valid acceptance manifest data through trusted finalization, not a forged success record. |
| `draft-delivery-target-stale` (linked finalization verification), `draft-delivery-implementation-drift`, `draft-delivery-source-drift`, `draft-delivery-acceptance-drift`, `draft-delivery-content-drift`, `draft-delivery-gap-drift` | B | Reconcile the linked delivery's changed inputs and rerun trusted finalization to regenerate valid acceptance data. |

### Thrown operational errors and future reasons

| Reason(s) | Class | One-line fix |
| --- | --- | --- |
| `archive-deadline`, `finalization-git`, `target-identity`, `target-advanced` | B | Restore trusted Git/target access or rerun delivery after the operation/target stabilizes; preserve current failure semantics rather than broadening the waiting allowlist. |
| `publication-app-setup`, `publication-app-key`, `publication-app-identity`, `publication-app-permissions` | B | Repair the delivery App installation/id/key/existing permissions and rerun delivery. |
| `publication-unavailable`, `publication-request`, `publication-route`, `acceptance-pr-identity`, `pull-request-ready-failed` | B | Resolve the reported publication/API/PR-identity refusal and rerun delivery; no fallback credential or permission expansion. |
| `github-unavailable`, `github-not-found`, `github-request`, `github-response-size`, `github-response-json`, `github-pagination`, `github-pagination-limit`, `api-scope` | B | Restore complete authorized GitHub read access/responses and rerun delivery. |
| `implementation-pr`, `repository-identity`, `finalization-candidate-identity`, malformed same-repository `draft-ineligible-identity`, `trusted-workflow-required` | B | Supply a valid same-repository PR/default-target identity through the trusted workflow. Ordinary forks/non-target skips remain A. |
| Any other thrown error, ready-finalization integrity refusal, unknown `draft-*` or unknown blocked reason | B | Fix the named delivery refusal using its sanitized diagnostic and rerun delivery; if no known action exists, inspect the delivery tooling error before retrying. Unknown reasons never become green by default. |

Some shared validators have defensive codes unreachable from today's validated arguments; their explicit B entries above prevent a future call-path change from silently becoming waiting. The implementation must enumerate actual reachable codes against this table and retain a fail-closed fallback for new ones, not expand the A set by matching a broad prefix or disposition.

## Implementation outcomes (approval scope)

1. **Expected draft waiting is reported without a failed check.** Introduce a small explicit reporting policy shared by console/exit/summary handling. Attach structured open/total counts at the parsing boundary; never reparse an error-message list to guess totals. Plain and linked incomplete Implementation checklists and incomplete OpenSpec tasks remain drafts, exit 0 and emit no `::error`. The summary says `PR stays draft: N of M outcomes are open`, identifies the checklist source, and includes separate OpenSpec task counts where they differ from PR outcomes. In particular a complete PR checklist plus incomplete tasks must not misleadingly claim zero open work. Malformed data remains B, not synthesized counts. Preserve `blocked` eligibility if useful: reporting policy, not promotion, determines the check colour.
2. **Every actionable refusal stays visible with a repair instruction.** Use the B mappings for result and thrown-error reporting. Stop masking invalid linked/plain delivery body parsing as ordinary waiting. Distinguish intentionally unsupported identity from malformed evidence. Keep all existing validators, exact-snapshot/ancestry checks, pinned-tool isolation, write/lease rules, promotion conditions, required-check names/conditions and ready finalization/merge gates intact. Sanitize Markdown/annotation detail, bound it, and flatten the action to one line without losing the meaningful validator diagnostic.
3. **Regressions cover every classified reason and preserve merge gates.** Add table-driven exact exit-status, error-annotation presence/absence, and summary-text/action assertions for every concrete reason above, including the unknown default. Cover incomplete counts for plain/linked drafts, the supplied 3-of-6 example, complete Implementation with incomplete tasks, and malformed/incomplete bodies. Exercise real classifier-to-reporter paths (not only hand-built result objects), summary-file output and the CLI catch path. Assert no ready mutation, branch push or body edit for any refused draft; keep valid complete-draft promotion and ready-head required-check/finalization tests as controls. Use fake APIs/Git fixtures, not live PR readiness or settings mutations.
4. **Shared documentation explains waiting versus repair and consumer rollout.** Update `README.md`, detailed job documentation (a focused `docs/delivery-status.md` plus the pinned-validation cross-reference as appropriate), and `skills/change-delivery/SKILL.md` where a draft refusal is described. Explain counted waiting notices, actionable one-line failures, unchanged ready-PR checks, next-event delivery, and the difference between task counts and PR outcome counts.

## Targeted verification after approval

- `npx vitest run test/openspec-finalization-publication.test.ts test/plain-delivery.test.ts` plus the new focused reporting test file: reason-by-reason status/summary/counts and no-promotion controls.
- `npx vitest run test/delivery-check.test.ts test/openspec-delivery-finalization.test.ts`: unchanged required gate and trusted finalization controls.
- Run only specific workflow/skill tests affected by the documentation/policy edits if applicable; no full local suite.
- `delivery check-body --body-file <task-folder>/pr-body.md` before plan publication; final mode before the last implementation outcome is ticked. `git diff --check` for each publication.
- No live workflow dispatch, consumer mutation, browser/server or protection apply is needed. Report immediately after publication; do not wait for CI or bot readiness.

## Consumer audit and rollout

Read the following default-branch caller files through authenticated read-only GitHub contents requests during planning. All four forward opened/synchronize/ready_for_review/converted_to_draft/reopened/edited/closed and manual events, use the shared reusable workflow at `main`, and omit `tools_ref`, which defaults to `main` in the shared workflow.

| Consumer | Caller | Workflow / tooling ref | Consumer change needed |
| --- | --- | --- | --- |
| `timurproko/herdr-app` | `.github/workflows/delivery.yml` | `timurproko/MyWorkflows/.github/workflows/delivery.yml@main`; tooling `main` | None; next forwarded event after merge receives it. |
| `timurproko/xrbuild` | `.github/workflows/delivery.yml` | Same `@main`; tooling `main` | None; next forwarded event after merge receives it. |
| `timurproko/.xrbuild` (private) | `.github/workflows/delivery.yml` | Same `@main`; tooling `main` | None; next forwarded event after merge receives it. |
| `timurproko/crew` | `.github/workflows/delivery.yml` | Same `@main`; tooling `main` | None; next forwarded event after merge receives it. |

Existing red historical runs do not recolour themselves; idle repositories wait for an event. No consumer caller, CI requirement, merge rule or App permission is changed. Other pinned consumers must update the reusable-workflow ref and matching `tools_ref` together separately. The shared skill arrives via `delivery update`/normal managed-copy refresh, not a consumer repository edit.

## Handoff

Publish this plan as a draft PR with all four outcomes unchecked, then stop for approval. Do not implement, mark ready, arm auto-merge or merge. After approval, deliver and tick outcomes in order under the shared skill, keeping the PR draft as required by the task brief.
