# Keep Ready trustworthy without requiring review

Status: approved for implementation by the person through the coordinator. All three outcomes are implemented in draft PR #62. No merge or manual PR-ready action is authorized. This supersedes the original ready-requires-approval brief. No approval prerequisite, removal of the unreviewed Build-to-Ready path, or opt-in setting is proposed.

This repository has no OpenSpec root. This document and the draft PR carry the plan without an Automation section. Scope is MyWorkflows only: no settings, live label operations, external repository edits, Crew changes, permission changes or required-check changes.

## Existing behavior before changes

Inspection of `scripts/ready-label.mjs`, `scripts/ready-label-policy.mjs`, `scripts/run-label-automation.mjs` and `scripts/review-label-reconciliation.mjs` finds:

| State | What today's code does |
| --- | --- |
| No review | Complete non-draft delivery and the applicable GitHub readiness policy can select Ready without approval. Keep this. |
| Assigned Review, latest external stage is Review | Selects Review ahead of readiness and older requested-changes display. However, a recorded later current-head push makes `pushedAfterReview` true and bypasses this protection. Green CI can then select Ready without the in-progress review approving. |
| Native changes requested | Remains a veto across comments, pushes and another reviewer's approval. The requesting reviewer's decisive resolution or dismissal clears that reviewer's request. Keep the existing native dismissal semantics. |
| Crew changes-needed, represented by external Review followed by Build | `reviewBlockers` records an unresolved label request; it vetoes Approved/Ready until a later approval resolves it. Comments do not resolve it. |
| Explicit rework Build after Approved | `selectApproval` invalidates approval, but `reviewBlockers` does not recognize this as an outstanding request. With no approval prerequisite, complete delivery and green checks can immediately select Ready. This does not meet the revised request. |
| Normal Approved-to-Ready transition | The writer deletes competing managed assignments, takes another evidence snapshot, then posts the new label. The PR can have no stage while those reads/API calls run, or remain unlabeled if addition fails. |
| Early invalidation, deferred capture, snapshot churn or evidence refusal | `dropReady` deletes Ready without first ensuring a replacement. The capture-unavailable cleanup path is another Ready-only remover. These paths can also leave an open PR without a stage. |
| External label exclusivity | The separate reconciliation routine only deletes losing assignments and retains a current winner; it does not itself need an empty intermediate state. |

Both stage continuity and review/rework handling needed code changes, not tests/docs alone. The table records the pre-change baseline; the approved outcomes below are now implemented.

## Unchanged Ready contract

Ready still means an open, non-draft, same-repository/default-target PR with complete delivery and GitHub's exact-head mergeability/state satisfying the existing policy, **with or without review**. Preserve PRs 59–61: protected GitHub-owned merge judgment, positively established zero-required-context fallback, immutable capture unavailable behavior, own-label immediate skips, coalescing, fresh snapshot guards, sanitized telemetry and credential boundaries. Do not change generated-documentation ancestry coverage or create a review requirement.

## Outcome 1: Open PR stage transitions retain a label throughout evaluation

Change the open-PR stage writer to validate and add the desired managed label before removing competing current/historical assignments. Preserve unrelated labels; do not replace the entire issue label set. Temporary overlap during the bounded transition is acceptable; successful settled state remains exclusive.

- Take coherent snapshots and validate the desired definition before adding. If addition fails, retain the previous stage and report the failure; never delete it first.
- After addition, recheck current facts before removing old stages. Existing own App label churn must not mint or revoke review evidence. Keep idempotent retry guards and the existing per-PR single-pending writer.
- Cover all open-PR Ready withdrawal paths, including synchronize, review dismissal/draft conversion, pending capture, changed snapshots, evidence unavailability and `READINESS_CLEANUP_ONLY` after capture failure. If no other stage remains, add a conservative Build replacement before removing stale Ready. Retain an existing Review/Approved/Build assignment where safe; never fabricate covered approval on unavailable evidence.
- Handle post-add changes with fresh recomputation/compensation without deleting the sole stage. Never use write credentials to certify readiness. A replacement failure remains visible, not a successful cleanup claim.
- Recheck closure and preserve all-role closed/merged cleanup: closed PRs intentionally have no stage. External writers and non-atomic GitHub APIs remain a documented limit; this is a no-empty-gap guarantee for our own successful open-PR transition sequence, not a cross-controller transaction.

Regression tests inspect labels after every fake API mutation, not just final state: Approved-to-Ready, Ready-to-Approved/Review/Build, initial assignment, alias transitions, add/remove failures, capture-unavailable cleanup, deferred evidence, head/body/review changes between writes, closure/reopen and unrelated labels. Addition must precede deletion on every open-PR replacement path. Own writes must still create no pending evaluator work.

## Outcome 2: Existing reviews and explicit rework veto Ready until resolved

Keep absence of review distinct from an outstanding review/rework obligation. Use the existing authorized review evidence, durable timeline and stable manifest roles rather than display-name literals or the current head's green checks.

- A still-active Review must not become Ready merely because a synchronize event or CI completion arrives. A later push does not resolve an in-progress review. A later approval ends it; a blocking verdict/rework changes the display to Build but retains the veto. Preserve existing explicit abandonment/cleanup behavior rather than inventing a crash lease or a permanent review requirement.
- Preserve native changes-requested resolution rules, comment-only handling and the existing Crew Review-to-Build veto. Native dismissal remains an explicit resolution, not a comment or push.
- Recognize an external Build following a Review, Approved or Ready lifecycle as explicit rework. Retain this obligation across pushes, CI completion and evaluator-generated label churn until a later authorized approval. A fresh initial Build with no prior review/rework lifecycle is not a request for changes and must retain the unreviewed Build-to-Ready path.
- An approval that resolves rework is still evaluated by the existing head-coverage rules for Approved; it must not manufacture current-head approval. No new approval record format or retrospective binding of naked Approved assignments is introduced. Ambiguous ordering or unavailable evidence fails closed, not Ready.
- A stale/uncovered approval alone, without active review, requested changes or explicit rework, does not become a new veto. The revised direction explicitly keeps readiness without review.

Table-driven policy/runner/timeline regressions cover no-review green Ready, no-review incomplete Build, active Review with green checks and a later push, native requests plus comments/other reviewers/dismissal, Crew Review-to-Build, Approved-to-Build and Ready-to-Build rework, same-head and new-head approval resolution, own App churn, aliases, equal-time ordering, reopening and unchanged delivery-App descendant coverage. Keep active Review display precedence while an older unresolved request continues to veto approval/readiness.

## Outcome 3: Published Ready guarantees explain review and GitHub limits

Update README and `docs/ready-label-rollout.md` with the one-paragraph unchanged readiness rule plus the table below. Align `docs/delivery-labels.md` and the repository's published `skills/change-delivery/SKILL.md` where the transition/rework wording would otherwise disagree. Historical plans remain historical; link this superseding plan where needed rather than rewriting old decisions as current instructions.

| Ready guarantees at the evaluated snapshot | Ready does not guarantee |
| --- | --- |
| Open, non-draft delivery with completed outcomes and existing finalization validation | No unpushed commits, dirty files or unfinished work exist in a worker's local checkout; GitHub cannot see that work |
| Existing GitHub merge-state/check policy qualifies for the evaluated head | Every possible test ran: a skipped non-required job does not block GitHub readiness; repositories should make must-run package tests required and design their required gate so skipped real tests cannot masquerade as success |
| No active review, unresolved changes-requested verdict or explicit rework obligation | A review occurred: Ready can be reached without review; Approved is the separate reviewed stage, backed by head-bound evidence, not a prerequisite for Ready |
| Existing bounded fresh-snapshot and label-writing safeguards | Merge permission, continuous real-time truth, guaranteed scheduling latency, or protection against a new event after the snapshot |

Explain that seeing Approved earlier is historical, not proof that arbitrary later commits were reviewed; inspect retained approval records/native review history and coverage when that distinction matters. Keep completion-only caller subscriptions and their same-head pending-rerun limitation explicit. Recommend required jobs; change no settings. No adopter needs a new variable, opt-in or caller edit for this change.

## Combined review-fix round

The fixed-head review found that nonempty older Approved/Ready history could bypass the empty-history-only Review guard and erase an undated current Review or Build. Readiness now defers until each assigned Review/Build has valid exact-name history ending in an addition; a last visible removal cannot date a later re-add. The same safety gate runs before exclusivity deletions, including legacy callers, so preliminary cleanup cannot erase a veto before readiness sees it. The ranking policy itself still ignores removals and ranks a lone missing addition oldest; ranking no longer authorizes deletion of an unproven veto. A proven initial Build still reaches review-free Ready.

The requested FOLLOW-UP is fixed in the same round: equal-second native lifecycle establishment is folded conservatively before label actions, while IDs order only events from the same endpoint. A first native approval plus external Build in that second therefore creates rework for either issue-event ID ordering, and needs later approval to resolve it. Regressions include nonempty older history, older native approval, delayed re-adds, aliases, preliminary runner/exclusivity paths, concurrent promotion and both first-approval/Build ID orders. Permission/timeline fixtures now emit their own actual label-write history rather than silently dropping it.

Combined-round validation passes 462 targeted tests across 19 files and all 1,832 tests across 63 files for each of the normal, generated snapshot-refresh and generated UI-rename manifests. The same canonical task-owned TEMP/TMP and 30-second test timeout are used; the unchanged generator's 180-second child budget still requires running its unmodified generated copies to completion separately. Both review findings are fixed in one publication; no settings, grants or external repositories are changed.

## Validation and publication

The initial handoff was plan-only; the coordinator subsequently approved implementation. Per that coordinator's explicit instruction, run the **full** `npm test` and `node test/generated-palettes.mjs` before publication; this intentionally overrides the older targeted-only instruction. Generated-manifest scratch/logs use `DELIVERY_PALETTE_OUTPUT=C:/Users/tprokopiev/.crew/tasks/ready-requires-approval/palettes`, outside the checkout. Repeat both full commands for the implemented head before publication, plus targeted regressions during development. The normal manifest and both generated copies after outcome 2 pass all 1,815 tests using a canonical task-owned TEMP/TMP and a 30-second test timeout for this Windows machine. The generator's unchanged 180-second subprocess budget is too short here; full runs of its untouched generated copies complete successfully with `npm --prefix <generated-copy> test -- --testTimeout=30000 --maxWorkers=4`. Do not weaken existing tests to fit policy.

Final implementation validation: the normal manifest and both generator-produced manifests each pass all 1,817 tests across 63 files with the same canonical task-owned TEMP/TMP and `--testTimeout=30000 --maxWorkers=4`. The unchanged generator's child timeout still requires completing its generated copies directly; no tests, fixtures or generator code were weakened. Targeted readiness/contract tests and final body/whitespace checks also pass. No settings, caller files, external repositories, permissions or live labels were changed.

Pre-implementation full-suite results: the normal manifest has 1,763 passing and 17 failing tests; generated snapshot-refresh has 1,766 passing and 14 failing; generated UI-rename-metadata has 1,768 passing and 12 failing (1,780 tests and 62 files in each completed run). Failures are Windows temporary-path short/long spelling assertions and bootstrap/managed-copy/worktree timeout/cleanup failures, with no executable changes in this plan. The generated-manifest helper itself hit its fixed 180-second child timeout; both generated copies were then run to completion with `npm --prefix <generated-copy> test`, without modifying their code or tests. Logs remain in the task folder. These failures are reported, not fixed or hidden by this scope.

Run `delivery check-body` and `git diff --check`, record one `delivery base-health --repo timurproko/MyWorkflows` snapshot, publish through the project workflow and open a draft titled `fix(labels): preserve stages and review vetoes`. Tick outcomes after publication, check the final body with Acceptance, write the complete current implementation report in the crew task folder and run `crew done ready-requires-approval`. Never manually mark the PR ready, arm auto-merge, merge, edit other repositories or send coordinator terminal notes. No app/server instance is needed.
