# Four distinct delivery stages, with green reserved for ready

Historical plan: its blue Approved and approval-required Ready semantics are superseded by [ready-label-semantics](ready-label-semantics.md), PR #56. The current contract uses lime Approved `7a9a01` and green Ready `1a7f37` as the finished/required-CI-successful end state, with or without review. Keep the evidence, migration and isolation findings below as history, not current stage instructions. See [the rollout](../ready-label-rollout.md) for reference PR #55 ordering and unchanged adoption callers.

Status: approved and implemented; all three outcomes delivered. Four-role palette and signed-App source bootstrap; durable exact-event-head/native approval; fail-closed required-check/delivery/ancestry snapshots; isolated review/check/lifecycle event wiring and per-repository rollout guidance are implemented. Targeted results and exact final head are recorded in the crew task report. No live label migration, policy apply or consumer edit performed.

This repository has no `openspec/` directory. This plan and a draft PR carry the proposal without an Automation block. Scope is MyWorkflows only; Herdr and Crew are read-only investigations and separate follow-ups. Never merge or manually mark the PR ready.

## Findings: definitions, writers and current state machine

`labels/base.json` is the version-1 palette. Stable keys, not display names or colours, identify roles. All descriptions are empty:

| Stable key | Current name | Colour | Historical assignments also managed |
| --- | --- | --- | --- |
| `review-changes-needed` | build | `9a6700` (ochre) | Build, 🤖 Build, 🤖 Rework, 🤖 Changes needed |
| `under-review` | review | `840479` (purple) | Review, 🤖 Review, 🤖 Under review |
| `review-approved` | approved | `1a7f37` (green) | Approved, 🤖 Approved |

There is no `ready` role today. GitHub's non-draft status, the CI job named Readiness, and the managed review labels are different mechanisms.

### Shared workflow responsibilities

- `.github/workflows/delivery.yml`, **Sync the base labels**, invokes `scripts/run-label-automation.mjs` (default operation `sync`) and `scripts/repository-labels.mjs::syncLabels`. It creates missing consumer definitions, updates colours/descriptions and renames one historical definition in place, preserving assignments. It does not choose PR stages. Existing/current and genuinely distinct historical definitions are retained/reported, never deleted. Source-reference id/snapshot/pending-PR guards protect unmerged UI changes.
- `.github/workflows/review-labels.yml`, **Reconcile managed review labels (advisory)**, invokes the same runner with `LABELS_OPERATION=reconcile`, then `scripts/review-label-reconciliation.mjs`. The separate caller currently forwards only `pull_request_target: labeled`. It never adds a stage or reads CI/review verdicts. For multiple current assignments it keeps the exact name with the latest exact-name `labeled` timestamp, then event id, and removes competitors. `unlabeled` events do not rank survivors; one missing addition is oldest; multiple missing additions warn without writes. A lone stale build or approved label is left alone.
- Delivery's **Promote or finalize the delivery** invokes `scripts/publish-openspec-finalization.mjs` and `scripts/openspec-finalization-publication.mjs`, with `scripts/plain-delivery.mjs` for unlinked PRs and the OpenSpec finalization modules for linked PRs. Completed valid outcomes promote a draft; linked plans additionally need complete tasks/artifacts and receive bot finalization. These scripts neither record code-review approval nor convert build to approved when checks finish. Required **Delivery check** is independent.
- Delivery's closed-PR cleanup and label reconciliation on late additions call `scripts/review-label-cleanup.mjs`, removing all three roles and aliases on merged or unmerged closure. `scripts/review-label-sweep.mjs` shares the core but historical sweeps are separately authorized/manual only. Reopening does not restore assignments.
- `.github/workflows/reference-labels.yml` and `scripts/reference-labels.mjs` publish accepted reference-UI edits through guarded manifest PRs. Created/unmanaged labels are not adopted by name; deleted identities warn rather than rebinding. Definition sync, reference publication, stage reconciliation and draft promotion must remain separate responsibilities.
- All automatic label writers are advisory, preserve unrelated labels, use separate scoped App tokens with existing Pull requests write, and honor case-insensitive, untrimmed `DELIVERY_LABELS_ENABLED=false` before token minting/API reads. Missing access warns independently of required checks. Manual dry runs remain read-only. Label-triggered workflow graphs must never contain even skipped delivery/test checks.

### Actual review-stage writer (Crew)

The requested `D:/Git/crew` checkout is old (`ec9fffba`, pre-standalone layout): `crew/crew.mjs` has no managed-label integration. The installed tool at `C:/Users/tprokopiev/.crew/core/crew.mjs` (`a3838255`) owns the observed transitions; its source and relevant task records were inspected read-only.

- `reviewLabels(..., 'start')` selects Review before launch and clears other recognised current/historical roles, even on a draft or pending CI.
- Exact first-line `APPROVE` in the review report invokes `recordReviewVerdict`: the reviewer has a fixed `reviewHead`; the ship and reviewer records receive `reviewVerdict` with verdict, head, currentHead, stale/needsReview, coverage, reviewer id, time and PR. `approvedHead` is retained independently of subsequent findings.
- An approval covering the observed head immediately selects Approved, **without checking CI**. `CHANGES NEEDED`, an uncovered descendant, or a requested follow-up selects Build. `tell`/relaunch set `needsReview: true, invalidated: true` even before another commit exists. Build means work/fixing remains, not necessarily a negative code-review verdict.
- `approvalCovers` accepts exact SHA equality; otherwise the approved SHA must be on the first-parent task lineage. It excludes only proven trusted delivery-App commits: both GitHub author and committer must match the configured App slug; single-parent finalize/refinalize commits must name this exact change and touch only its active/archive and affected canonical-spec prefixes. Two-parent base merges must have trusted App identity, second-parent ancestry into the target, and the exact clean merge-tree result. Test-only/human commits are **not** exempt. Rewritten history requires full review; ordinary uncovered descendants need delta review; unknown evidence cannot grant coverage.
- Plain `crew land` invokes a one-shot coverage/label check; workflow land records the existing PR rather than publishing a second one. Status/reported-task wait do not reconcile labels or wait for CI. A retained Approved label does not prove a later push was covered.
- Abandon/stop/death cleanup waits for the last local reviewer and can restore the saved prior verdict, or Build after a tell/relaunch. It must not invent a fresh verdict. Failed/malformed reports do not create approval; API/launch failures can leave a stale advisory assignment. There is no timer, lease or background expiry.

**Documentation drift:** `README.md`, `docs/delivery-labels.md` and `skills/change-delivery/SKILL.md` currently say Approved requires same-commit green CI and Review remains while waiting. The installed Crew implementation and its archived `review-before-ci` contract explicitly use immediate Approved. Fix the shared contract to distinguish Approved from Ready rather than asserting the old prose describes today's runtime.

## Why PR 160 was build and PR 159 approved

Read-only GitHub evidence: both PR bodies/heads/checks, paginated issue timelines, comments and native reviews; the exact last-commit diff; current effective branch rules. Both PRs have **zero native GitHub reviews and zero issue comments**. Their code reviews are Crew reports, not GitHub `APPROVED` reviews. A new workflow cannot discover those local reports by calling the reviews endpoint.

All following times are UTC. References: [PR 160](https://github.com/timurproko/herdr-app/pull/160), [PR 159](https://github.com/timurproko/herdr-app/pull/159).

| PR | Observed history and reason |
| --- | --- |
| 160 | Review added Dec 3 08:14:40, then Build 08:20:20; after `304899e`, Review 08:28:33 then Approved 08:30:14; another follow-up changes Approved to Build 09:06:50. After `4d259bd`, Review 09:20:16 then Approved 09:21:52 (event 38067022235). Crew report `palette-toggle-switch-inset-review-3/report.md` starts APPROVE for exactly `4d259bda06747d54b2b78c9a13ad0943e6be1079`. CI on that SHA subsequently failed (`CI required` at 09:57:19). The coordinator told the worker again at 09:57:38.533; Crew invalidated the verdict, removed Approved at 09:57:49 and added Build at 09:57:51 (event 38070708017), **before** the next commit. |
| 160, final head | `0887ca266c5ee8849dfa39fac329d5dea1779da5`, Dec 3 10:54:01, has parent `4d259bd` and one replacement line in `tests/sidebar-footer.test.mjs`, adding the missing `gpui-base.HoverCard` fixture export. It is a maintainer-authored test fix, not an allowed delivery-App finalization/base merge. No later Crew approval or Approved addition followed. The saved ship verdict still has `approvedHead=4d259bd`, `needsReview=true`, `invalidated=true`. Final-head `CI required` succeeded at 11:38:22, but neither check completion, definition sync nor exclusivity grants approval. Therefore Build persisted: stale/invalidated approval plus no CI-to-stage recomputation, not a colour-sync failure. Merely renaming Build to Ready would be unsafe. |
| 159 | Review Dec 2 20:01:49, Build 20:06:54; fix `33662a9f1129f15aed0e9eeb19e337dd19296369` then Review 20:21:15, Approved 20:23:19 (event 38005083143). `browser-plugin-review-2` approved that exact SHA at 20:23:07.378; ship record has `stale=false`, `needsReview=false`, no invalidation. Required CI finished later, at 21:05:50. Thus Approved was set from review alone, then simply persisted when CI turned green. |

The screenshot predates subsequent events. During this investigation PR 160 was already merged at Dec 3 12:08:41 and the bot removed Build at 12:09:03. PR 159 subsequently gained human/GitHub merge commit `f18bbacd` at 12:09:08; its tests were pending at the one-time snapshot, but Approved remained. That is further evidence that a retained label is not recomputed head/CI proof; do not claim that human merge satisfies Crew's App-only exception. No labels or PRs were modified during diagnosis.

Effective herdr-app rules currently require `CI required` and `delivery / Delivery check`, non-strict; classic protection reports 404 (rulesets provide the requirements). The screenshot's 12/12 or 13/13 is a display rollup, not the definition of required checks.

## Proposed outcomes

### 1. Four-role palette and automatic definition migration

Keep the existing three keys; add `merge-ready` with name `ready`, empty description and initially empty `previousNames`.

| Stage | Colour | Meaning |
| --- | --- | --- |
| build | `9a6700` ochre | Implementation/fix work, missing current-head approval or reopened outcomes |
| review | `840479` purple | Review in progress; no completed current review verdict |
| approved | `0969da` blue | Covered code-review approval; not a promise of green CI or merge readiness |
| ready | `1a7f37` green | Covered approval AND all required checks successful on the current head AND complete non-draft delivery |

Today's green Approved becomes blue in place, retaining its identity, aliases and assignments. Only Ready is green. These hues remain distinct in GitHub's light solid-pill and dark tinted/outlined label rendering; names convey meaning without relying on colour alone. Check both theme presentations with a disposable palette preview, without mutating live labels.

Use the existing base-label sync to create Ready and recolour Approved on the next forwarded delivery event. No manual `gh label`, apply, prune, sweep, permission or variable setup. Extend managed-name enumeration, exclusivity, closure, manual-sweep core, pruning protection and generated-palette tests to include the new role. Preserve aliases and unrelated assignments.

The source repository currently refuses sync entries without recorded reference ids. Add an explicit **new-role bootstrap** path: create only a manifest-declared new role lacking a reference, then publish its returned id/node id and observed metadata through the existing guarded reference-manifest PR path. Do not adopt a coincidental same-name existing source label, fabricate ids, silently rebind a deleted role, or remove drift/pending-PR guards. Reference reconciliation must handle an as-yet-unbound new role without blocking existing roles. Consumers do not use source ids. This bootstrap and bot follow-up must be automatic, not a maintainer label-creation instruction.

### 2. Durable, head-bound approval and a fail-closed readiness evaluator

Add a shared readiness module plus fake-API adapter, separate from promotion. Resolve one validated palette per operation. Keep exactly one visible managed stage; the durable review fact survives replacing Approved with Ready.

**Approval bridge, required for existing Crew:** on a trusted `approved` current/alias **labeled webhook**, capture the event's immutable `pull_request.head.sha`, event identity/order and actor, not whichever head happens to be current when the queued job runs. This is the existing signed-in runner's review assertion, not a native GitHub review. Validate repository/PR/head/event identity and the actor's repository write authority; do not accept arbitrary prose, a naked currently assigned Approved label, or CI success as approval. Store a versioned bot-owned PR comment recording repository, PR, approved SHA, source event and invalidation provenance using existing Pull requests write. Read only the expected App-authored record and revalidate source evidence; copied markers or user-authored comments confer nothing. Replayed/older events cannot replace a newer verdict. Manual Approved additions by authorized writers are explicit advisory approval assertions under this contract, never a protected merge permission.

Also accept authorized native submitted approvals tied to their `commit_id`; newer changes-requested/dismissed reviews, Review/Build additions or explicit approval removal invalidate readiness as appropriate. Distinguish the bot's own Approved-to-Ready cleanup from revocation so it cannot erase its own approval or loop. A later review start/rework must supersede an earlier approval even with unchanged SHA. No comment-based inference from Crew report wording and no access to the person's filesystem from Actions.

Existing pre-rollout Approved assignments have no reliable captured event head. Leave them Approved until fresh head-bound evidence arrives; **do not backfill approval from commit timestamps or assume today's head was the head at an old addition**. An optional later Crew protocol can publish structured verdicts directly; it is not required for fresh Approved webhook capture in this repository. Crew's local invalidated verdict remains local until a stage event is emitted; see the consumer follow-up below.

Readiness requires all of:

1. PR currently open, non-draft, into the repository's discovered default branch, with proven identity/head; no known merge conflict.
2. A valid latest non-invalidated approval for that head, or only already-allowed commits after its approved first-parent ancestor. Mirror the narrow App-identity/path/clean-tree exceptions above, never exempt all tests, docs, fixtures or all bot commits. Unknown ancestry, identity or truncated commit/file evidence cannot grant coverage. A human `0887ca2`-style commit requires a new delta approval.
3. All Implementation outcomes ticked and the existing plain/linked delivery validators satisfied; linked OpenSpec tasks/finalization must be valid at that exact head. Do not weaken or replace Delivery check, invent acceptance or make labels promotion prerequisites.
4. Discover actual effective required checks from inherited rulesets plus classic protection, including context/App pins; use managed expected gates as a floor, not the only source of requirements. Paginate exact-head check runs and commit statuses, select the newest attempt by context and reporting identity, and reject missing, pending, queued, in-progress, red, cancelled, timed-out, skipped or neutral required results. Only explicit required success is green; non-required advisory failures do not redefine the gate. If requirements or access cannot be proven, Ready is absent and the summary explains why. No waiting/polling, protection edits, bypass or auto-merge.

**Transitions:** work/revocation/uncovered push/open outcomes => Build; active review => Review; covered completed approval but readiness conditions unmet => blue Approved; all conditions above => green Ready. A draft can show approval but never Ready. A new push first removes Ready unconditionally; only a subsequent fresh snapshot can restore it after allowed coverage and exact-new-head required checks succeed. A required rerun becoming pending/red drops Ready to Approved while retaining valid review evidence; actual fixing/review events select Build/Review. Closure clears all four roles and readiness evidence is retired; reopening never resurrects an old Ready assignment. An externally hand-added Ready without valid evidence is removed.

Use the same per-repository/PR multi-pending advisory queue as exclusivity/closure. Re-read PR/head, review/invalidation facts, outcome body and required-check results immediately before adding Ready, and rescan afterwards; compensate a detected head/state change by removing Ready. Snapshot races/API outages can delay removal: GitHub has no atomic label-if-head/checks-unchanged API, so 'never Ready on pending/red/draft/open outcomes' is the evaluator invariant, not an impossible zero-latency guarantee during webhook delivery or service failure. Surface failures, do not claim absence on denied reads. Keep required branch protections authoritative.

### 3. Event delivery, safety contracts and consumer documentation

Keep the existing label workflow isolated from required checks. Extend its template and self-caller, not delivery/test label subscriptions, for:

- PR labeled/unlabeled (review/invalidation and external Ready guard), synchronize (immediate Ready removal), edited (outcome/body changes), converted_to_draft, ready_for_review, reopened and closed.
- `pull_request_review` submitted/dismissed for native review evidence.
- `workflow_run` requested/in_progress/completed for Actions CI (Actions-generated check events alone are insufficient), plus check_run/check_suite and commit-status changes for other CI providers as needed. Resolve affected PRs by paginated API with exact repository/head identity, not only webhook `pull_requests` arrays, which can be empty. Reconcile only the actual current head. Ignore the label workflow's own runs to prevent workflow_run recursion and don't subscribe tests/delivery to these advisory completions.

All privileged paths execute only trusted tooling, treat fork/PR content as data, and never install/run reviewed PR code. Do not use a privileged workflow_run checkout of its triggering branch or download/execute its artifacts. Preserve opt-out before token minting, separate existing App grants, read-only dry runs, bounded requests, warnings and independent required jobs. Both native-review and check events need explicit trusted event validation in `run-label-automation.mjs`.

**Rollout truth:** a reusable workflow cannot add event subscriptions to existing callers. Moving-main consumers automatically receive palette creation/recolour and updated scripts on their next already-forwarded event, with no manual label migration. Full continuous readiness requires adopting the expanded separate advisory caller (and separately authorizing its new events if a public Actions allowlist requires it); pinned consumers align both reusable ref and tools_ref. Publish exact caller diffs and deployment limitation. No external repositories or live Actions policies are changed in this task, and do not claim CI-finish recomputation is deployed in a repository whose caller still forwards only labeled. There is no automatic historical sweep or forced review of old PRs.

## Consumers needing follow-ups (not changed)

- **Herdr Git panel:** requested `D:/Git/herdr-app` is an old snapshot (`e3beda65`, no label-derived stage yet): `src/plugins/git/mod/pulls.js` reads native `reviewDecision`, and `main.js` renders its Approved badge. A read-only fetch of current GitHub default-branch files confirms the newer integration: `pulls.js::MANAGED_STAGES`, `pullStage` and `stageLabels` recognise only Build/Rework/Changes needed, Review/Under review, Approved (case-insensitive with optional robot prefix); `main.js::stageDescriptor`, `stageChip`, stage-width probes and agent-stage targeting special-case these roles and colour Approved green. Ready would be an ordinary label or fall through to a Build presentation/agent target, not a proper fourth stage. Follow-up: add Ready matching/caption/colour/precedence/width/action mapping and make Approved blue, keeping native review verdict separate; inspect aggregate/agent link consumers and badge tests too. Do not report the old disk checkout as the current deployed code.
- **Crew:** requested `D:/Git/crew` predates the integration, so use the installed standalone source to identify actual consumers: `REVIEW_ROLES`, `reviewLabels`, saved `reviewLabelBefore`, `recordReviewVerdict`, `approvalCovers`, `cmdLand` and `cmdStatus`. Only three manifest keys are projected; a ready-only assignment is invisible to old rework/abandon recognition, so a tell may invalidate local approval without emitting a remote Build. Follow-up: recognise Ready as managed, remove it before review/rework, restore only safe states, expose separate approval/readiness facts in land/status without CI polling or label mutation by status. Retain the independent warned-fallback alias gap. The shared workflow can process fresh stage webhooks now, but cannot observe a purely local tell that emitted none; do not promise otherwise.
- **MyWorkflows internal consumers:** `managedReviewNames`, reconciliation, cleanup/sweep and pruning; reference identity bootstrap; manifest fixtures/generated palettes; README, label docs and shared skill. These are in implementation scope. Existing three stable keys remain backward-compatible for external manifest readers; no name-based rename of Approved to Ready.
- **Other adopters:** a1, crew, herdr-app, xrbuild, .xrbuild and MyConfigs caller/event/pin adoption is a follow-up, not a source edit here. No evidence that their test gates read label names; preserve the label/test event isolation already repaired. No claim of an exhaustive external inventory beyond inspected sources.

## Targeted validation after approval

Use existing Vitest TypeScript tests with injected fake APIs and real YAML parsing; no full local suite and no live label writes.

- Palette/reference: extend repository-labels, reference-labels, label-contract, lowercase/rename and generated-palette cases for new role creation, source bootstrap identity capture, Approved recolour, aliases, pending-reference drift, retries/idempotence, closure/sweep and opt-out. Target only affected files/cases.
- Readiness fixtures: exact approval before/after CI, Crew-labeled webhook bridge with delayed delivery and bot-owned record, native approval/dismissal, build/review revocation, forged/copied records and actors, stale replay, allowed App finalize/clean merge, human fixture fix `4d259bd..0887ca2`, human merge, rewritten history, unknown/truncated ancestry, drafts/open outcomes/unfinalized tasks, red/pending/missing/skipped/neutral/cancelled required checks, App pins, duplicate attempts/statuses, pagination, unrelated labels and non-required checks.
- Races/events: every event ordering, new push clearing Ready before recomputation, same-head reruns, head/body/review changes during add, closed/reopened/late additions, API/404 access failures, repeated events, bounded churn, empty check-event PR lists, own-workflow completion recursion, no reads/token mint on opt-out, no writes on dry run.
- Extend `review-label-workflow-isolation`, delivery-event and self-caller contracts to prove no readiness/label event can publish even skipped required/test checks; preserve failed required conclusions and trusted-only checkout paths.
- Inspect a disposable four-colour palette on dark/light backgrounds; retain proof only in the crew task folder. Run `delivery check-body` for publication and list exact focused commands/results at implementation handoff. No final-head green CI claim before CI runs, and no foreground CI watcher.

## Approved decision and delivery

The coordinator approved the three outcomes above, including the head-bound approval bridge/bot record, blue Approved/green Ready semantics, automatic source-role bootstrap, and explicit caller/consumer rollout limitations. This proposal deliberately does **not** turn the screenshot's unreviewed fixture commit into Ready: it needs a new review, not a test-only exemption. Implementation remains in this branch and PR; external consumer adoption is separate work. The self-label caller uses the reviewed @main reusable graph rather than PR-local YAML, because native-review events can resolve local reusable files at a PR merge ref. See `docs/ready-label-rollout.md` for exact current caller content and pre-adoption behavior.
