# Restore readiness and stabilize managed review stages

Status: approved for implementation, including the zero-required-context refinements. Outcomes below are delivered and ticked in the linked PR as they land.

## Evidence and root cause

The evaluator already reads effective rulesets; the failure is not missing ruleset support or a context-name mismatch.

- xrbuild run [47165696064](https://github.com/timurproko/xrbuild/actions/runs/47165696064) checked out MyWorkflows `771d117fb43fe89af237e3c9c09aea6594512197` and reported `review-approved (required checks unknown or non-default target)` for PR 117. The reconciliation job's GITHUB_TOKEN permissions were Actions, Checks, Contents, Metadata, PullRequests and Statuses read, without Administration.
- The same PR's Delivery run [47160021365](https://github.com/timurproko/xrbuild/actions/runs/47160021365), in its policy advisory job, prints effective ruleset 26798547, both required contexts, no drift, and exactly one unknown: `classic protection: HTTP 403: diagnostic read refused`. The effective-rules endpoint succeeded with a workflow token; classic protection did not.
- Read-only API responses confirm default branch `main`, PR base `main`, and required contexts `CI required` pinned to GitHub Actions App 15368 and unpinned `delivery / Delivery check`. The signed-in credential receives classic-protection REST 404; GraphQL `ref.branchProtectionRule` is null. Both required contexts have successful matching head check runs at the reported evaluation time.
- `fastMergeReport` records the classic REST 403 as unknown. `readinessProtection` then proves classic absence through GraphQL but leaves that unknown and the report's `status: unknown` intact. `reconcileReadyLabel` returns before checking the already-successful required contexts.
- An offline replay against the existing evaluator, using the real repository/rules/check/GraphQL responses and the classic 403 observed in the workflow log, reproduces `status: unknown` despite GraphQL null and green required checks. Substituting the signed-in credential's classic 404 produces `status: aligned` with identical requirements. Existing protection tests mock `fastMergeReport`, hiding this integration defect.

PR [xrbuild#117](https://github.com/timurproko/xrbuild/pull/117) was already merged at `2026-12-03T17:49:35Z` when inspected. Its head remains `8617133e57a2e826926e29cc35dc0048c43a51cf`. The newly fetched check-run listing includes post-merge skipped closure checks: fixtures must preserve timestamps and distinguish the reported pre-merge snapshot from those later checks. Never weaken skipped-check handling to make a closed PR Ready.

## Additional approval/review flapping evidence

The coordinator added xrbuild#118 and herdr-app#161 to this same unapproved plan. Read-only issue events, immutable approval comments, commit metadata and contemporaneous run logs establish three more defects:

| Transition (UTC, 2026-12-03) | Responsible run and evaluator result | Explanation |
| --- | --- | --- |
| xrbuild#118: Approved removed 17:40:56, Build added 17:41:01 | [47163523980](https://github.com/timurproko/xrbuild/actions/runs/47163523980), result at 17:41:06: review-changes-needed, required checks unknown | An older workflow-run reconciliation overtook the queued Approved webhook. The external Approved addition was 17:40:45, but its head-bound record was not persisted until 17:48:57. No record meant uncovered approval, so the protection blocker selected Build. |
| xrbuild#118: Approved restored 17:49:08 | [47165143616](https://github.com/timurproko/xrbuild/actions/runs/47165143616), result at 17:49:13: review-approved, required checks unknown | This queued Approved event finally captured the exact 17:40:45 addition and head 4bb257e7662a8602c3f74586d04d5d1dac53f439, then restored the already-existing review approval; it did not create an independent approval. The preceding queued unlabeled event [47165135288](https://github.com/timurproko/xrbuild/actions/runs/47165135288) still chose Build at 17:48:27. |
| xrbuild#118: Approved removed 17:52:27, Build added 17:52:35 | Delivery [47167187116](https://github.com/timurproko/xrbuild/actions/runs/47167187116), result at 17:52:44: review-changes-needed, required checks unknown | The approved head has three App-authored descendants: restore 16513fca, merge e6f96bff, refinalize d3d566d0. Coverage only recognizes finalize/refinalize single-parent subjects, not the shared finalizer's own `docs(openspec): restore path-free-native-artifacts for re-finalization` subject. An isolated real-response replay rejects that restoration even if clean-merge proof is assumed successful. |
| herdr-app#161: Review removed 17:46:03, Build added 17:46:06 | [47165601445](https://github.com/timurproko/herdr-app/actions/runs/47165601445), result at 17:46:08: review-changes-needed, outstanding changes requested | The previous Crew Review-to-Build verdict at 17:17:26 remains unresolved when a new review starts at 17:45:56. `snapshot` returns its changes-requested stage before considering the newly active Review stage, contradicting Review precedence. Later queued runs 47166138025 and 47166133378 repeat this blocker. |

Own-label webhook runs 47165180345, 47165198727, 47166724859 and 47166738682 explicitly log `own label write; no new review evidence`. That guard works in these samples: the flapping is caused by delayed other events and incomplete lineage recognition, not those own-write handlers minting approval.

Neither PR provides evidence of fabricated approval. Every first Approved addition is by timurproko (the coordinator identifies this credential as Crew's review identity): xrbuild at 17:40:45, herdr-app at 17:48:47. The only App-added Approved in these timelines restores the xrbuild approval captured from that exact external event. Both PRs have empty native GitHub review arrays, so remote API evidence confirms external verdict provenance, not the contents of a local Crew review report. Herdr's record was persisted at 17:49:19, and runs 47166671924/47166665259 report covered Approved afterward. Do not equate delayed record creation with a review that never approved.

## Implementation outcomes

### 1. Readiness certifies effective ruleset and classic requirements after successful permission-safe discovery

Implemented: independent effective discovery resolves classic REST uncertainty through proven GraphQL state without desired-settings coupling; real-response regression fixtures retain pins and attempt timestamps.

- Add secret-free API fixtures in the existing test tree, with endpoint, capture/provenance notes and explicit separation of actual responses from permission/error variants. Preserve context spelling, App pins, head identity and attempt timestamps. Include the relevant workflow diagnostic excerpt proving the real 403.
- Add an unmocked discovery regression exercising `readinessProtection` through `fastMergeReport` with effective rulesets, denied classic REST and successful GraphQL absence/presence. Confirm the current code fails it before repairing discovery.
- Use actual effective/inherited rules plus confirmed classic requirements for readiness, not desired protection declarations or configuration-drift proposals. Keep the settings diagnostic's separate meaning and read-only behavior intact.
- Resolve only the classic uncertainty proven by the GraphQL fallback; never clear denied effective rules, malformed responses, unknown classic evidence or other unresolved protection failures. Do not equate any arbitrary 403/404 with no requirements.
- Preserve union of required contexts and integration pins, current-head matching, latest-attempt/source handling and success-only conclusions. Cover pinned/wrong-App, missing, pending, failure, skipped, neutral, cancelled, inherited, classic-only, combined and partial/forbidden evidence cases.
- Preserve complete non-draft delivery, default-target, review vetoes, approval coverage, closure, opt-out and coherent-snapshot guards. No token widening or write-token certification fallback.

### 2. Readiness reports the exact unmet protection, target or check condition

Implemented: shared strict decision/blocker results identify contexts and App pins; target/protection reasons are distinct, and runner logs escape/bound untrusted text.

- Replace the combined unknown/non-default message with distinct default-target and protection-discovery reasons, including bounded endpoint/status details without credentials.
- Name each blocking required context, its expected App when pinned, and whether it is missing, pending or completed unsuccessfully; distinguish wrong-head and wrong-App evidence where applicable.
- Reuse the same check decision for the verdict and explanation so logs cannot contradict readiness. Keep deterministic ordering, bounded output and Actions annotation safety.
- Add evaluator and runner/log regressions proving the fixture's green ruleset checks qualify and individual blockers explain why they do not.

### 3. Active reviews and covered approvals survive queued recomputation and proven delivery-only descendants

Implemented: active Review precedes old veto display; uncaptured external Approved defers conflicting writes without creating coverage; exact App restore transforms preserve archived blob identities and reset canonical specs to the real merge-base. Actual xrbuild merge-tree recomputation equals its published tree 120ce78652d81d4646881e78e4239468b9c3125f. Real timeline/lineage regressions and malicious controls pass.

- Build secret-free regression fixtures from both real timelines, including issue-event IDs/timestamps/actors, approval comments and their later creation times, queued run results, and the xrbuild restoration/merge/refinalization chain.
- Give the latest genuinely active review precedence over a prior unresolved changes request in the displayed stage, while retaining that request as a veto against Approved/Ready until a decisive authorized verdict resolves it. Preserve cancellation/abandonment cleanup and newer-push guards.
- Prevent unrelated queued events from destructively replacing a fresh external Approved verdict while its exact immutable-head capture is still pending. Capture trusted Approved webhook evidence independently of slow readiness queue work, or explicitly defer conflicting recomputation until that event's capture is available. Never infer an approved head from a current label or issue-event timestamp; no historical naked-label backfill. Implementation must test the actual queue order and record delay, not just already-recorded approvals.
- Preserve immutable source-event approval across the App's generated stage churn and replayed own-label events; assert no second record, revocation, Build detour or false approval is introduced.
- Extend the narrow allowed descendant recognizer to the shared finalizer's exact restore-for-refinalization operation, using approved-snapshot change/capability paths, expected rename/deletion semantics, App author and committer, parent/head ancestry, and real clean-merge tree proof. Bot authorship or a matching subject alone is insufficient. Product edits, unrelated paths, forged actors, human commits, conflicting/manual merge trees and unknown evidence must still revoke/defer coverage.
- Exercise restore, clean merge and refinalize as intermediate and final snapshots, including approval recorded before or during this sequence. The implementation's independent real merge-tree recomputation equals the published tree; the earlier planning replay deliberately assumed that proof only to isolate the restoration rejection.
- Add diagnostic reasons separating missing/pending approval capture and rejected descendant coverage from protection/check blockers; the current generic CI/protection reason hides why the stage is Build rather than Approved.

### 4. Repositories without required contexts have an explicit conservative readiness policy

Approved by the coordinator, including both refinements below. Implemented: nonempty latest successful head evidence, strict other advisory checks/statuses, and exclusion of only the currently executing evaluator check after run/attempt/reusable-workflow/job/check URL/suite/head/App provenance agrees. MyConfigs-style forbidden REST can prove absence only via an unprotected named branch and a complete empty inherited GraphQL rulesets connection.

- After protection absence is positively established, propose Ready only when complete non-draft delivery targets the default branch and all latest head check attempts are successful, with none pending or non-successful. Also require any latest legacy status contexts to be successful; old failed attempts replaced by successful reruns do not block forever.
- Proposed empty-evidence policy: stay not Ready when no check/status evidence exists, avoiding a vacuous green certificate.
- Literal inclusion of the currently executing readiness job makes this policy impossible: that job itself is pending while evaluating. Accepted narrowly documented exception: exclude only the currently executing evaluator's own advisory check, identified by run/attempt/workflow/job/check/head/App provenance, not arbitrary name matches. Discovery and every other advisory check remain subject to strict success. All other check runs, including other advisory jobs, remain subject to strict success. Skipped/neutral/cancelled results do not count as success.
- Add regressions for proven-none versus unknown, empty evidence, pending/failing/successful checks, superseded attempts, statuses, and self-check exclusion/provenance. The coordinator explicitly accepted both refinements before implementation.
- Document the no-required-checks contract and its limits rather than silently injecting built-in desired contexts into the effective requirement set.

### 5. Adopters and no-push recomputation are documented without live mutations

Implemented: README, readiness/label guidance and the shared delivery skill describe effective discovery, zero-context policy, self-check provenance, stage stability and full-run recovery. The dated adopter audit and the fact that xrbuild#117 is already merged remain explicit; no live settings, labels, reruns or dispatches were changed.

Read-only adopter snapshot:

| Repository | Default | Classic protection | Effective ruleset checks |
| --- | --- | --- | --- |
| xrbuild | main | REST 404; GraphQL null | CI required, pinned App 15368; delivery / Delivery check |
| herdr-app | main | REST 404 | CI required; delivery / Delivery check |
| crew | main | REST 404 | CI required; delivery / Delivery check |
| MyWorkflows | main | REST 404 | Delivery tooling tests; delivery / Delivery check |
| MyConfigs | main | GraphQL null; REST forbidden | None: GraphQL rulesets nodes empty and branch protected false; effective-rules REST forbidden |

The first four use rulesets, not classic protection. MyConfigs is private and reports no configured protection via the available GraphQL/branch evidence; its REST protection reads remain permission-limited, which must not be presented as a successful effective-rules read. These configurations share the classic-token uncertainty path; this snapshot is not a claim that every adopter currently has a stuck green PR.

- Publish the diagnosis, caller permission explanation, no-required-check policy and exact recovery instructions in the existing readiness documentation. Callers tracking main receive the shared script repair on a later subscribed event; no repository settings or labels need manual editing.
- For an equivalent still-open PR with the existing xrbuild caller, rerun the previous Review labels workflow in full after the fix merges: `gh-axi run rerun 47165696064 --repo timurproko/xrbuild`. The caller has no workflow_dispatch, so do not prescribe `workflow run review-labels.yml`. A full rerun re-resolves moving-main reusable tooling; its checkout also reads tools_ref main. Fresh PR/head/check/delivery evidence must still qualify.
- The concrete PR 117 is now merged: do not run recovery against it or reopen it. Any next event/rerun must honor closure cleanup, not grant Ready. On another open PR use its own associated Review labels run ID. A normal subscribed CI/Delivery completion or relevant PR event also recomputes without pushing.
- Keep delivery/test graphs isolated from label triggers; do not generate skipped required checks as a recovery mechanism. No live dispatch, rerun, label change, settings change, merge or caller edit is part of this task.

## Validation and delivery after approval

Use targeted Vitest commands for protection discovery, readiness policy/evaluator, runner logs and event isolation as touched; no full local suite. The later Rules section of the task and current shared delivery skill override the brief's earlier full-suite request. Commit and publish each completed outcome, then tick its PR checkbox before moving on. Finish Acceptance and body validation before the last tick; never mark the PR ready or merge it.

Planning validation: the offline protection replay reproduces the stale unknown for 403 and passes for 404 with green ruleset requirements. The additional real-timeline replay demonstrates the missing-record window, active Review with retained changes-requested blocker, and restoration-lineage rejection independently of merge proof. `npm test -- test/ready-label-protection.test.ts` passes its existing two tests, showing the mocking coverage gap; `npm test -- test/ready-label.test.ts` passes its existing 59 tests, which do not cover these real orderings. No production implementation or committed test fixtures are included before approval. This repository has no OpenSpec directory, so the draft PR links this repository-local plan without an Automation section.
