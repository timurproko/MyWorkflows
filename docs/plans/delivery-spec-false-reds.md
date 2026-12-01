# Delivery OpenSpec false reds: complete plans and exact-head checks

Status: approved by the coordinator; implemented in PR #52. See `docs/delivery-status.md` for current behavior.

## Boundary

Fix ordinary draft waiting and self-healing snapshot races without weakening promotion, finalization or merge guards. A ready PR without a complete, strictly valid linked delivery must remain blocked. Never turn an arbitrary validation error, missing ready artifact, unknown reason or infrastructure error into success.

This repository has no `openspec/` directory. This plan lives in `docs/plans/` and its PR omits Automation. The initial publication contained only this plan. Subsequent approval authorized all four implementation outcomes, but no agent readiness mutation, merge, consumer edit or settings change.

## Investigation and evidence

Read the latest 40 failed xrbuild Delivery runs with `gh-axi run list --workflow Delivery --status failure --repo timurproko/xrbuild --limit 40` and `gh-axi run view <id> --repo timurproko/xrbuild --log-failed`. The sample spans 2026-11-29 through 2026-12-01 and multiple branches. Full logs, including early failed jobs omitted from the wrapper's displayed tail, were inspected. Counts below are runs containing each reason, not mutually exclusive totals: one run can fail both finalization and checking, and refresh failures can concern another PR.

### Important correction to the reported race

[Run 46731653400](https://github.com/timurproko/xrbuild/actions/runs/46731653400) is **not evidence of an archive-move race**:

- The expected head is `98e1825af4381e33a1bc005c89f9970ec7b84046`, the bot's 19:53:49Z finalization commit.
- At 19:54:46Z the finalizer reports `already-finalized`, the same head, no commits and `bodyUpdated: false`. At 19:55:02Z the required check reports `delivery-artifact-missing`.
- GitHub's immutable tree at that head contains proposal, design, tasks, deltas and acceptance under `openspec/changes/archive/2026-12-01-polish-panel-and-headset-setup/`, but **no `.openspec.yaml`**.
- PR #104 subsequently received author commit `bdf36db4f9910bc9ec7c43d4b7c20928197bf976` at 19:59:04Z, adding exactly that metadata file (`schema: spec-driven`, `created: 2026-12-01`), then bot refinalization `01a48d12d20c4de1f0aa0424ecba86a5153d7c9d` at 19:59:39Z. Its eventual recovery was not action-free.
- The same missing-metadata defect appears in all nine sampled failing **Delivery check** heads with `delivery-artifact-missing`, including [46487105716](https://github.com/timurproko/xrbuild/actions/runs/46487105716) (dev-worktree-panel), [46486528612](https://github.com/timurproko/xrbuild/actions/runs/46486528612) (ui-kit-glass-hardware-themes) and [46441346753](https://github.com/timurproko/xrbuild/actions/runs/46441346753) (update-auto-restart). The tenth occurrence is a refresh failure for PR #94 in [46481068571](https://github.com/timurproko/xrbuild/actions/runs/46481068571).

The local preflight invokes strict validation only. Draft preparation checks OpenSpec artifact status and strict validation, but neither establishes the mandatory metadata-file contract enforced by `inspectVersion3DeliverySnapshot`. `verifyPrepared` can accept the resulting self-consistent digests without requiring that file. Thus the bot can promote and finalize something its required gate correctly refuses. Waiting/retrying cannot repair immutable missing bytes.

The initial #104 draft head `7f97a62eea18b90e21fe2b569fa23f2259c01553` lacked **both design and metadata**. Its [19:49 run 46730778808](https://github.com/timurproko/xrbuild/actions/runs/46730778808) failed `draft-artifacts-incomplete`; author commit `4ff7fac762443e76e0fb6d2eb5a6107d694d4d27` added design before promotion. PR #105 likewise has separate plan (`746c357a7099e1441d428369bac26eb7bf6cb774`) and metadata (`db448838987b9d5c6a441afdbb38013ae3b1166d`) commits. Plans should publish their scaffold metadata and required artifacts together.

### Every distinct failure reason in the 40-run sample

Classes: **W** = expected draft waiting, green notice but no promotion; **S** = superseded/concurrent snapshot, no red on obsolete work and no certification of another head; **E** = actionable author/input error, remains red with a one-line fix.

| Reason / runs | Class and root cause | Evidence and intended result |
| --- | --- | --- |
| `draft-artifacts-incomplete` (3) | W. File-existence status finds a missing planning artifact while a draft is still being authored. #50 explicitly classified this as red, leaving the central complaint unfixed. | 46730778808; 46440102964; 46440097218. Green notice naming missing artifacts; leave the PR untouched and draft, even if its PR outcomes were prematurely ticked. |
| `delivery-artifact-missing` (10) | E on a stable ready head; preventable publication/promotion contract mismatch, not a transient condition in the checked examples. Missing `.openspec.yaml` is real. | 46731653400; 46487105716; 46486528612; 46482896356; 46482675878; 46482091146; 46481735375; 46481068571; 46479026515; 46441346753. Fix: restore the named required artifact and rerun trusted finalization. Reject this before promotion/publication instead of removing the archive guard. |
| `event-drift` (2) | S when a trusted read proves the same PR has advanced from the event head. `checkDelivery` currently reports a hard failure immediately on any mismatch. Identity mismatch or unknown evidence is still E. | 46625000904; 46622092157. Obsolete checks must be superseded, not fail a newer head or validate it under the old event. |
| `finalization-head-changed` (1) | S. Candidate ref advanced between PR read and Git fetch. The draft path translates this into `draft-head-changed`, but the ready path throws and fails. | 46481933304. Stop before writes and report a proven superseded snapshot without weakening leases. |
| `awaiting-finalization` (11) | Mixed. The check races the bot and has only a bounded retry for metadata lag; some sampled runs instead have a genuine finalizer refusal, so not every wait is self-healing. Never green a still-current unfinished ready head. | 46636679879 and 46302481457 accompany strict-validation failures; 46268291146 accompanies incomplete Implementation; 46246971746 accompanies open tasks. Order the check after finalization and distinguish supersession from persistent refusal. |
| `openspec-operation` (8) and `draft-openspec-operation` (1) | E unless subsequent investigation proves a narrowly identifiable snapshot race. Logs show `validate` failures, not ordinary open tasks. Historical logs often retained only the operation name, so they cannot establish the exact invalid requirement text. | 46636679879; 46633686677; 46302481457; 46273666926; 46255153740; 46255114197; 46249127679; 46249111475; draft 46477746760. Fix the retained pinned-validator diagnostic and rerun strict validation. Preserve safe diagnostic detail through refresh as well as finalization/check reporting. |
| `finalization-merge-conflict` (1) and `draft-finalization-merge-conflict` (2) | E. The data-only merge probe or required spec integration cannot merge; drafting is not an exemption from an actual conflict. | 46623949717 refreshes PR #98; 46475366784 and 46475349686 concern panel live-core work. Fix: resolve the real conflict and push; no provenance-only refresh or automatic settings change. |
| `draft-missing-implementation-association` (1) | E. An otherwise complete plain draft carries active OpenSpec work but has no valid Automation association. | 46618348631. Fix: link exactly the carried change and run `delivery check-body`. Do not treat malformed/absent association as a missing planning file. |
| `delivery-unexpected-openspec-path` (3) | E. The finalized candidate's diff includes a different change's archive, outside its allowed scope. | 46248750631; 46248257521; 46234387356 name `openspec/changes/archive/2026-11-28-app-build-pipeline/.openspec.yaml`. Fix: remove unrelated OpenSpec changes from the PR or split deliveries; keep scope/rename validation. |
| `implementation-progress-incomplete` (3) | E on the ready-side thrown path; W only for a draft with valid structured open counts. | 46273625665; 46268291146; 46251003974. Ready fix: finish the actual outcomes or return unfinished work to draft. Preserve #50's counted draft notices. |
| `tasks-incomplete` (5) | E on the ready-side thrown path; W only on drafts, as #50 already implements. | 46247976472 names 5.1–5.3; 46246971746 and 46246959898 name 4.1–4.2; 46246231245 names 3.1–3.3; 46245849397 names 2.1–2.2. Finish the real tasks before delivery; do not blindly tick them. |

Non-failing refresh reasons in these logs (`draft pull request`, `mergeability is not yet known; no refresh attempted`, `spec base invalidated` with a retry disposition) are not additional error classes. Keep their existing skip/defer/repair behavior.

## Implementation outcomes (approval scope)

### 1. Incomplete draft plans wait without promotion

- Introduce narrowly structured missing-planning-artifact results for drafts, covering required metadata, proposal, design, tasks and required deltas. Keep explicit repository-local spec-driven/schema checks; an unsupported schema or planning-home identity must not disappear behind the broad existing `artifacts-incomplete` code.
- Report expected missing files as a green notice naming the incomplete plan and missing paths; do not claim they are unchecked Implementation outcomes or synthesize counts.
- Preserve refusal and zero mutation: no ready call, push, archive or body edit for any incomplete draft, including a draft with all PR outcomes checked.
- Preserve red reporting for malformed artifacts, strict-validation errors, association errors, unsafe paths, unknown reasons and operational failures. Missing required files on a ready head remain red.
- Add classifier-to-reporter, summary and CLI regression cases, including missing design, metadata, tasks and specs individually; retain valid-complete promotion controls.

### 2. Published plans and promoted candidates satisfy one artifact contract

- Share the mandatory planning/archive artifact contract between pre-publication validation, draft preparation, finalization verification and remote finalized-snapshot inspection. Do not remove any artifact requirement presently enforced by the required check.
- Require `.openspec.yaml` explicitly before publication/promotion; strict validation and artifact status alone are insufficient. Preserve schema/metadata validation and the pinned tool as the authority for content validity.
- Ensure staged/published change content includes hidden scaffold metadata, not merely an untracked local file that the eventual commit omits. Keep untracked-plan authoring support, but make publication guidance/preflight expose absent or ignored required files rather than blessing an incomplete push.
- Reconcile generated propose guidance with shared delivery: upstream permits skipping a conditional design, whereas this delivery contract requires design. For linked delivery, create the full required repository-local set before the first plan push, using `delivery openspec new change` for metadata and staging the complete change directory, including dotfiles. Never fabricate metadata or archive success in CI.
- Change `scripts/openspec-skills.mjs` at the source, bump its guidance revision, and update `skills/change-delivery/SKILL.md` plus validation docs. Do not edit machine-level generated skills or consumers.
- Add real pinned-tool fixtures proving missing metadata/design cannot pass publication/promotion/finalization, and a complete valid plan passes on its first publication. Keep the archived integrity/digest guard red for genuine missing bytes, naming the exact file.

### 3. Exact-head checks cannot race or certify a replacement head

- Sequence the reusable workflow's required check after promotion/finalization. Explicitly handle failed and intentionally skipped finalization (including Dependabot) so dependency skipping cannot publish a successful required gate for an invalid current ready head.
- Validate an immutable coherent tuple of PR identity, head, body/Automation and target. Re-read before returning both success and failure; `validateVersion3Candidate` currently fetches the PR independently of the check's initial expected-head read.
- Retain bounded retries for a proven same-head push/body-publication window. Never retry indefinitely or turn `delivery-artifact-missing` green simply because it might heal.
- Supersede/cancel obsolete checking work when the same PR has advanced; do not return a deliverable pass for an event whose head was replaced. Preserve per-PR latest-check cancellation without interrupting trusted publication between push and body update. Handle ready-side `finalization-head-changed` consistently with draft snapshot races, before any write.
- A still-current ready head with unfinalized/invalid artifacts, failed finalization, exhausted unresolved evidence, or invalid identity remains blocked. Only a fully validated exact head can receive a deliverable success.
- Add deterministic race fixtures for head movement before/during validation, body lag, ready-event versus archive publication, superseded failures and successes, concurrent body edits, absent successor evidence, dependency failure/skip, and a permanently missing ready artifact. Include workflow assertions and no-stale-write controls.

### 4. Classification, repairs and rollout stay explicit

- Update `docs/delivery-status.md` and the executable classification table/tests associated with `docs/plans/delivery-draft-not-failure.md`; clearly supersede its missing-draft-artifact row without erasing history or weakening the unknown-reason fallback.
- Cover every reason above in regression tests with its actual context: draft versus ready, stable versus proven superseded, direct check versus refresh. Reuse/extend existing complete reason coverage rather than widening a prefix allowlist.
- Ready check and refresh refusals need sanitized one-line repair instructions and retained diagnostic detail, not only an opaque code. #50 mainly repaired promote/finalize reporting, leaving these other paths.
- Update the shared skill where agent behavior changes: complete metadata/artifacts before a first plan push, missing-plan notices versus repair errors, and no agent-driven readiness or manual archiving.
- Record evidence-based classification and known diagnostic limits. Do not claim every historical failure is a race, or that a green waiting notice permits merge.

## Verification after approval

Run focused tests as the relevant outcomes land. The coordinator's implementation approval explicitly requests one full repository suite before the final report, overriding the initial targeted-only local-test rule for this task.

- `npx vitest run test/delivery-status.test.ts test/delivery-status-reasons.test.ts test/publish-delivery-status.test.ts`
- `npx vitest run test/openspec-preflight.test.ts test/openspec-delivery-finalization.test.ts test/openspec-finalization-publication.test.ts`
- `npx vitest run test/delivery-check.test.ts test/delivery-workflow-events.test.ts test/ready-pull-request-refresh.test.ts`
- `npx vitest run test/openspec-skills.test.ts` and any focused new publication/race cases.
- Keep existing positive promotion/finalization, immutable-head/digest, association/path scope, infrastructure/unknown-failure and no-write controls. Add regressions with the pinned installed OpenSpec rather than only fabricated result objects.
- `delivery check-body --body-file <task-folder>/pr-body.md` before plan publication; final mode before the last implementation tick after approval. `git diff --check` for publications.
- No live consumer mutation, dispatch, protection/permission apply, readiness call, merge, server or browser is needed. Publish and hand off immediately, without waiting for CI.

## Consumer audit and delivery

Authenticated default-branch contents reads confirmed these four `.github/workflows/delivery.yml` callers use `timurproko/MyWorkflows/.github/workflows/delivery.yml@main`, omit `tools_ref` (therefore use tooling `main`), and forward opened, synchronize, ready_for_review, converted_to_draft, reopened, edited and closed:

| Consumer | Consumer file change required |
| --- | --- |
| `timurproko/xrbuild` | None for the shared workflow fix. |
| `timurproko/herdr-app` | None. |
| `timurproko/.xrbuild` | None. |
| `timurproko/crew` | None. |

They receive merged workflow/tooling changes on their next forwarded event; historical reds remain historical. Machines receive shared and regenerated OpenSpec skill guidance through `delivery update` or normal managed refresh. Pinned consumers must separately align workflow ref and `tools_ref`. Existing consumer PRs with genuinely missing files still require their author to restore those files; no consumer repair is bundled into this task. No settings, permissions, required check names, labels or test triggers need changing.

## Implemented choices and handoff

- Missing draft files use a structured `draft-artifacts-incomplete` result; unsupported schema/home and unstructured failures remain red. All such drafts retain zero mutation.
- Publication preflight rejects absent or ignored required artifacts and a partly staged/indexed plan. Promotion, local archive verification and remote verification share the mandatory-file contract; missing metadata is never synthesized by the bot.
- The required check depends on finalization with explicit status functions so failed/skipped finalization cannot skip the gate. It pins the validator's PR reads and re-reads both successful and refused snapshots. Proven replaced heads terminate as non-certifying `superseded` notices; current invalid ready heads stay red. Existing per-PR latest-check cancellation remains, without interrupting publication. Same-head drift/metadata lag and target movement receive bounded settling.
- Ready-side fetch races need a fresh same-PR/ref/repository replacement-head proof before returning retry. Missing proof stays red. Refresh retains diagnostics and repairs without changing existing refresh eligibility/write rules.
- Regression suites cover observed reason contexts, immutable missing metadata, source authoring guidance, staged-plan omissions, no-write controls, dependency failure/skip, concurrent snapshot changes, and command/summary output. Full-suite verification is requested once before final reporting.

The initial plan handoff stopped for approval. Implementation now follows the approved four outcomes, ticked in order as written and pushed. Agents never mark the PR ready or merge it; automatic bot readiness remains owned by the shared workflow. No consumer/settings mutation is part of this task.
