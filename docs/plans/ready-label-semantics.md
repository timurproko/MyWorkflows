# Lime Approved; green Ready is the merge-ready end state

Status: proposed implementation plan, draft PR [#56](https://github.com/timurproko/MyWorkflows/pull/56); implementation waits for plan approval. **This is the person's FINAL model relayed by the coordinator.** It supersedes the earlier no-review-only Ready interpretation and the subsequently withdrawn CI-independent Ready instruction. Neither obsolete model is implementation scope. The person's subsequent colour decision also supersedes equal-green labels: Approved is lime `7a9a01`, not blue or Ready green.

This supersedes the stage/colour decisions in `docs/plans/ready-label.md` (PR #53, `69c070d`), not its strict required-check, approval-evidence, identity or workflow-isolation safeguards. There is no `openspec/` directory; this document and the draft PR carry the plan without Automation. No runtime, palette or caller implementation is included in the planning commits.

## Final contract and precedence

| Stable key | Name | Colour | Meaning |
| --- | --- | --- | --- |
| `review-changes-needed` | build | `9a6700` | Development incomplete/draft, or finished but neither covered approval nor green required CI; also unresolved blocking changes requested |
| `under-review` | review | `840479` | Review is actively in progress |
| `review-approved` | approved | `7a9a01` | Approval covers the head; Ready's delivery/check conditions are not yet all satisfied |
| `merge-ready` | ready | `1a7f37` | Finished, open non-draft complete/finalized delivery and successful required checks on the head, with OR without review |

Approved uses exact lime/yellow-green `7a9a01`; Ready keeps the original green `1a7f37`. This separates ochre Build, lime Approved and green Ready in both GitHub themes; names also distinguish stages without relying only on colour. The earlier equal-green request is superseded. Keys, version 1, names, aliases, descriptions and GitHub identities remain stable. Labels remain mutually exclusive and advisory, never merge authority, required checks, approval substitutes or draft-promotion inputs. CI remains an independent merge gate even when Approved is displayed.

Proposed combined-case precedence, using fresh evidence rather than the spelling of an assigned label:

1. Closed/merged: remove every managed role and alias; preserve unrelated labels. Reopening does not restore prior-lifecycle review approval.
2. An unresolved authorized changes-requested verdict: Build, never Ready/Approved. A comment-only review neither clears changes requested nor erases an earlier decisive approval. Another reviewer's approval does not clear an outstanding native request. Distinguish an actual blocking review verdict from a plain Build work/invalidation event; otherwise completed unreviewed work would be stuck forever.
3. Current active review: Review, even while delivery/checks are complete. A subsequent verdict ends that review. Distinguish current review/work lifecycle from old historical additions and from the evaluator's own generated stage churn, so a pushed, completed implementation cannot be trapped by obsolete review history.
4. Finished delivery plus green current-head required checks: Ready, **regardless of approval**. This is the single end state and replaces Approved when CI finishes successfully.
5. Otherwise, approval covering the head: Approved (lime), immediately even with pending/failing CI. A later review-start/rework event may invalidate approval at the same SHA, as today. Draft/open-outcome/incomplete finalization cannot grant Ready; valid covered approval can remain Approved until those conditions are also satisfied.
6. Otherwise: Build.

Ready preserves the existing open/non-draft, repository/default-target/conflict, body/outcomes, plain/linked delivery and task/finalization checks, except that approval is no longer a prerequisite. It retains effective inherited/classic required checks, managed gate floors, App pins, pagination and newest-attempt/status selection. Pending, missing, skipped, neutral, cancelled, red, timed-out or unknown/inaccessible required evidence never counts as success. Non-required advisory failures do not redefine the gate. No protection changes, bypasses, check weakening or CI polling.

**Final case (a):** approved head with pending/red CI => Approved; completed delivery plus green CI => Ready, not Approved. No alternative decision is needed.

**Final push case (b):** synchronize clears Ready before fresh recomputation. An uncovered push with pending CI => Build; an allowed proven delivery-App descendant retaining approval with pending CI => Approved. Either can become Ready once the new-head required checks succeed and delivery is complete. A human fixture fix such as herdr-app #160's `4d259bd..0887ca2` is not approved by an ancestry exemption, but complete delivery plus green checks must now show Ready without another review.

**Final case (c):** unresolved changes requested vetoes Ready/Approved, including after a push and despite another reviewer's approval. Retain the decisive-per-reviewer/comment-only rules fixed in PR #53. Missing, stale, dismissed or invalidated approval is not automatically an unresolved changes-requested verdict. Plain Build is not permanent negative-review evidence.

**Required rerun/regression:** Ready plus a required check becoming pending/red => Approved if approval still covers the head, otherwise Build. Green again plus completed delivery => Ready. All four stages are event-driven evaluator decisions, not zero-latency transactions: webhook delay, missing subscriptions, denied reads, failed writes and GitHub's non-atomic APIs remain limits. Keep bounded before/after head/body/review/check snapshots, compensation, per-PR serialization and no timer/historical sweep.

## Where review information remains visible on Ready

Do not add a fifth label. A Ready label intentionally cannot tell whether the head was reviewed. Preserve the App-authored immutable `delivery-review-v1` approval comment containing repository, PR, source event/actor and approved SHA, and GitHub's native review history/commit id. These remain inspectable after Approved is replaced with Ready. A retained old comment is historical evidence, **not automatically current-head coverage**: the evaluator still checks invalidation and exact-head/narrow allowed-descendant coverage. Unreviewed Ready must never synthesize an approval comment or native approval. The rollout docs must state this limitation plainly; no new visible badge or review-record format is required.

## Implementation outcomes (in PR order)

### 1. Finished delivery becomes Ready with or without review, while approval remains head-bound

Refactor `scripts/ready-label.mjs` and `scripts/ready-label-policy.mjs` so review state and completion/check state are separate inputs. Preserve head-bound Crew webhook capture, immutable App-authored records, authorized native reviews, decisive comment-only handling, narrow delivery-only ancestry proof and stale/replayed event validation. Expose unresolved changes-requested and active-review state separately from missing/stale approval. Avoid evaluator-generated Build events permanently revoking or blocking Ready. Evaluate completion/checks even without approval; select Ready on success and otherwise Approved only for covered review, then Build/Review according to the precedence above.

Keep the strict required-check/protection functions and check/workflow event handling from PR #53: they are necessary under the final model. Do not implement the withdrawn proposal to delete CI plumbing. Old naked Approved labels cannot establish covered approval; recompute their actual stage without fabricating evidence. Adding Ready manually does not waive validation.

Update focused tests for: unreviewed complete/green => Ready; exact/native/Crew approval plus pending/red CI => Approved; Approved plus green CI => Ready; no-approval draft/open outcomes/unfinalized delivery/conflict/unknown or non-success CI => Build; active Review precedence; blocking changes requests including later comments and another author's approval; uncovered human pushes => Build then Ready after green CI; allowed delivery descendants => Approved while pending then Ready when green; synchronize clears Ready before evidence/check reads; Ready reruns/regressions => Approved if covered, otherwise Build; review information survives Ready without fabricating approval for unreviewed work. Retain strict missing/skipped/neutral/cancelled/App-pin/latest-attempt/status tests, legacy/copy-forgery evidence, closure/reopen, alias, opt-out, unrelated-label and write-race coverage.

### 2. Lime Approved migrates safely from blue or green

Change desired Approved colour in `labels/base.json` to `7a9a01`; Ready remains `1a7f37`. Keep recorded reference snapshots as observations, not invented desired state. Update palette fixtures/contracts, generated examples and reference/sync tests for distinct ochre/purple/lime/green colours.

Read-only snapshot: live source Approved id `13192323713` is blue `0969da`, while accepted main records its earlier green observation. Open bot PR [#55](https://github.com/timurproko/MyWorkflows/pull/55) records the blue observation and Ready's signed-created identity `13328475975`. **The coordinator must account for #55 before rollout:** the safe default is to accept its already-validated identity observations through the normal maintainer merge, then apply this change; no merge is performed by this task. A pending reconciliation may defer source sync. Do not copy its ids into this plan's implementation as fabricated observations, bypass pending-PR/UI-drift guards, silently rebind, or force blue-to-lime over unaccepted UI drift. Recheck accepted main/reference state when implementation is approved.

Test old-green -> blue -> accepted-blue -> desired-lime -> accepted-lime on the same Approved id, retries/idempotence, consumers already blue (including xrbuild) and consumers still green both recolouring to lime, pending #55-equivalent drift, Ready's still-unbound/bound bootstrap and signed creation, and preservation of assignments/aliases. Normal forwarded delivery events recolour consumers; normal source edited events publish follow-up observation PRs. No agent runs label apply/prune/sweep, modifies a live label or merges the reference PR.

### 3. Shared readiness reads have the existing Pull requests permission without broadening adopter contracts

The read-only MyConfigs diagnosis below identifies a shared workflow omission, not missing App installation/secrets. Declare `contents: read` and `pull-requests: read` on the isolated delivery readiness job, within existing delivery callers' ceilings. Add a focused YAML permission contract so the job cannot regress to Contents-only. Do not add Actions/checks/statuses read requests to legacy delivery reusable jobs if their callers cannot grant them: that can reject the entire workflow before execution. Preserve fail-closed advisory behavior when a legacy caller cannot read further check/protection evidence, with no fallback to the write credential for certification.

Full event-driven required-CI evidence continues through the already documented expanded separate review-label caller, which has read-only Actions/checks/statuses permissions. The exact `templates/review-labels-caller.yml` file adopted by herdr-app #163, crew #34, xrbuild #114 and MyConfigs #16 stays unchanged; no new event, secret, grant, caller filename, reusable input or required check. If implementation reveals that this guarantee cannot hold, stop and flag a required caller change loudly rather than silently expanding those four adoption PRs.

Keep check_run/check_suite/status/workflow_run subscriptions, direct/native-review and lifecycle subscriptions, empty-check-PR-array discovery, trusted default-branch tooling, App-only writes, opt-out before reads/token minting, per-PR multi-pending queue, closure/late-addition cleanup and advisory workflow isolation. Never forward label actions into delivery/test graphs, even behind skipped jobs. Retain focused event/workflow-isolation contracts and the strict readiness protection/check tests.

### 4. Published documentation agrees on one Ready end state and unchanged caller adoption

Update README, `skills/change-delivery/SKILL.md`, `docs/delivery-labels.md`, `docs/ready-label-rollout.md`, and mark `docs/plans/ready-label.md`'s old semantics superseded. Describe lime Approved and green Ready, precedence, reviewed/unreviewed Ready, pending/red Approved, stale-head Build-to-Ready progression, changes-requested veto, required rerun regression, retained review comments/history and the second recolour/reference follow-up. Keep bootstrap/migration, closure, opt-out, App-only delivery exceptions and isolated subscriptions intact. Keep the rollout caller block byte-for-byte unchanged and distinguish the delivery-job permission correction from adoption of that separate caller. External Herdr/Crew integration remains separate; do not repeat the obsolete instruction to make Approved blue.

## Palette proof and exact lime decision

Final Approved hex: **`7a9a01`**. A local DOM-only preview cloned GitHub's actual native label components and retained the live GitHub CSS, replaced only Approved's RGB/HSL custom properties, and placed Build/Review/Approved/Ready side by side. Both themes were rendered with GitHub's own `data-color-mode` theme selection; no live label or setting was changed. Proof lives outside the checkout:

- `C:/Users/tprokopiev/.crew/tasks/ready-label-semantics/palette-light.png`
- `C:/Users/tprokopiev/.crew/tasks/ready-label-semantics/palette-dark.png`
- `palette-light-computed.txt`, `palette-dark-computed.txt`, `palette-contrast.txt` in the same folder retain computed foreground/background/border and composited contrast measurements.

Visual inspection shows lime distinct from ochre and Ready green in both themes. GitHub Light renders Approved black on `rgb(122,154,1)`, text contrast **6.45:1**. Dark renders `rgb(146,186,1)` text on an 18%-alpha lime tint, composited background approximately `rgb(33,42,19)`, contrast **6.61:1**. The four labels' measured text contrast ranges are 4.87–9.23:1 (light), 6.61–8.22:1 (dark). These are native browser-rendered styles, not a hex-distance-only assessment or a promise that colour alone suffices for every viewer. The dedicated preview browser session was stopped after screenshots.

## Caller confirmation and external follow-ups

**No caller reduction or change is needed under the final model.** The exact complete YAML remains `templates/review-labels-caller.yml` and the matching block in `docs/ready-label-rollout.md`: PR label/unlabel/push/body/draft/lifecycle events, native review submitted/dismissed, Actions `workflow_run` requested/in_progress/completed with explicit `[CI, Delivery]`, other-provider check_run/check_suite/status events; read-only contents, pull-requests, actions, checks and statuses; existing App variable/secret names. Do not replace it with a review-only minimal caller from the withdrawn intermediate instruction.

Read-only API inspection of each open PR's head confirmed that herdr-app **#163**, crew **#34**, xrbuild **#114** and MyConfigs **#16** contain the same expanded `.github/workflows/review-labels.yml` as the documented template. Their caller files remain correct as they are; those adoption PRs are still needed for continuous readiness and native/Crew review updates. No external files or PRs were modified. `workflow_run` is necessary because Actions-created checks do not start check_run/check_suite workflows; pending/rerun events are necessary to remove stale Ready. Explicit workflow names exclude Review labels to prevent recursion. Existing delivery events alone cannot wake on CI completion or same-head reruns. Continue the documented policy-path/event prerequisites with separately authorized live apply; do not alter settings here.

Moving-main consumers receive definition recolours and shared evaluator changes on their next forwarded event, but full CI-driven readiness still requires the separate caller. Limited legacy delivery read permissions cannot certify unavailable check/protection evidence; warn/fail closed. Pinned installations align reusable `uses` and `tools_ref`. The self-caller retains the trusted fixed `@main` reusable, never a PR-local graph.

## MyConfigs #16 HTTP 403: read-only diagnosis

Evidence: [run 47124908395](https://github.com/timurproko/MyConfigs/actions/runs/47124908395), readiness job [144318504932](https://github.com/timurproko/MyConfigs/actions/runs/47124908395/job/144318504932), using MyWorkflows `69c070d`. Its setup log explicitly lists only `Contents: read` and `Metadata: read` under `GITHUB_TOKEN Permissions`. The repository-scoped App-token step **succeeded**, requested `permission-pull-requests: write`, produced slug `openspec-ci`, and successfully revoked the token afterwards. The private-key secret also exists. This rules out the suggested missing installation, missing secret and missing App Pull requests write grant for this run.

The missing permission is **Pull requests read on the readiness job's evidence GITHUB_TOKEN**. `.github/workflows/delivery.yml` sets workflow permissions to Contents read; its readiness job, unlike the other PR-reading jobs, has no job-level permissions. GitHub zeros unspecified scopes. `READINESS_READ_TOKEN` is that restricted `github.token`, and `reconcileReadyLabel`'s first evidence request is `GET /repos/timurproko/MyConfigs/pulls/16`; the failure path also reads labels using that token. MyConfigs' delivery caller already grants Pull requests read, but the reusable workflow reduces it. The generic caught warning does not log the denied endpoint, so do not claim a server trace proves the exact failing request; the permissions log and code establish the missing capability.

**What the person must do:** no App reinstall, secret rotation, repository setting change or Issues grant. Approve/ship the shared job-level permission correction in this plan, then let a fresh normal delivery event use it. Complete MyConfigs #16's existing expanded advisory caller adoption unchanged for Actions/checks/statuses reads and continuous CI recomputation; that separate job does not retroactively grant the other delivery job permissions. Additional legacy check/protection access may still be unknown, never grounds to grant Ready. No settings, workflows, labels, secrets or installations in MyConfigs were changed during investigation.

## Validation and handoff

This is a plan-only handoff: run `delivery check-body` and whitespace checks, not implementation tests or the full suite. After approval, use targeted Vitest commands for touched readiness/palette/reference/event/isolation/permission contracts. The brief's opening full-suite request conflicts with its later explicit targeted-only rule and the shared skill; follow the later rule, **do not run the full local suite**, and report exact targeted commands/results. CI owns the integration suite.

The one `delivery base-health --repo timurproko/MyWorkflows` publication snapshot reports main `5b6f874e637331a293937a04e68d86ba2641791c`, passing Delivery tooling tests, [run 47126753465](https://github.com/timurproko/MyWorkflows/actions/runs/47126753465). Commit/push the plan on `fix/ready-label-semantics`, keep every implementation outcome unchecked, update the draft PR body, report immediately and stop for approval. Never manually mark ready, merge, alter live settings or write external consumer code. No servers or disposable app instances are needed.
