# Finished is Ready; reviewed is Approved

Status: proposed; implementation waits for coordinator approval. This supersedes the stage/colour decisions in `docs/plans/ready-label.md` (PR #53, `69c070d`), not its evidence, event-isolation or identity safeguards. There is no `openspec/` directory; this document and a draft PR carry the plan, without Automation. No runtime, palette or caller implementation is included in the planning commit.

## Requested contract

| Stable key | Name | Colour | Meaning |
| --- | --- | --- | --- |
| `review-changes-needed` | build | `9a6700` | Work/outcomes incomplete, draft, or required CI not proven green; also unresolved changes requested |
| `merge-ready` | ready | `1a7f37` | Finished, mergeable delivery with successful current-head required checks, without approval covering the head |
| `under-review` | review | `840479` | Review is actively in progress |
| `review-approved` | approved | `1a7f37` | Head covered by an authorized review approval, independently of CI |

Both green labels deliberately have exactly the pre-PR-53 Approved green. Names, not different colours, distinguish finished-without-review from reviewed. Keys, version 1, names, aliases, descriptions and GitHub identities remain stable. Labels remain mutually exclusive and advisory, never merge gates, approval substitutes or draft-promotion inputs.

Ready requires an open non-draft PR, the existing target/repository/conflict safety conditions, every Implementation outcome ticked, valid delivery (including linked tasks/finalization), and explicit success for all effective required checks on the current head. Keep inherited/classic requirements, managed gate floors, App pins, pagination and newest-attempt/status selection. Red, pending, missing, skipped, neutral, cancelled, timed-out, inaccessible or unknown requirements/results cannot qualify. Ready does **not** require any previous review, approval comment or Approved assignment.

## Precedence decisions

The coordinator relayed the person's confirmed case (a): Approved is review-only and shows immediately after approval covering the head, independently of running or failing CI. The remaining implementation plan still awaits approval. Order, using fresh evidence rather than the spelling of an assigned label:

1. Closed/merged: remove every managed role and alias; preserve unrelated labels. Reopening does not restore prior-lifecycle review approval.
2. An unresolved authorized native changes-requested verdict or current blocking Crew verdict: Build, never Ready/Approved. A comment-only review neither clears changes requested nor erases an earlier decisive approval. A later valid decisive resolution is necessary. A plain Build work/invalidation event is not itself a permanent changes-requested verdict: once work and CI finish it may become Ready without another review.
3. Current active review: Review, even while CI is green or the PR is draft. A subsequent verdict ends that review; a new implementation push must not let obsolete review history trap a finished PR on Review. Distinguish current review/work lifecycle from old historical additions and from the evaluator's own generated Build/Review churn.
4. Approval covering the head: Approved (green), even with red/pending CI, draft status or reopened outcomes. This preserves the pre-PR-53 review-first meaning; required checks and draft status still independently prevent merging. A later review-start/rework event can invalidate that approval at the same SHA, as today.
5. No covering approval and no blocking changes-requested/active-review state: Ready if all completion/required-CI conditions hold; otherwise Build.

**Confirmed decision (a): immediate Approved on covered approval, regardless of CI**, matching “same as it was.” The person reads CI separately; running or failing required checks must not withhold or replace Approved. No alternative decision is needed.

**Decision (b): uncovered push after approval:** immediately clear Ready; approval no longer covers the head. Build while new-head CI/work is incomplete, then Ready once it succeeds and outcomes/finalization are complete, even without delta review. This is not a test-only exemption or approval: herdr-app #160's human fixture fix `4d259bd..0887ca2` remains unreviewed but must become Ready under the new contract. Only proven existing delivery-App descendants retain approval and therefore Approved.

**Decision (c): unresolved changes requested always vetoes Ready/Approved**, including after a push and despite another reviewer's approval. Retain the decisive-per-reviewer/comment-only rules fixed in PR #53. Mere absence, dismissal, invalidation or uncovered approval is not automatically an unresolved changes-requested verdict; represent these facts separately so the new unreviewed-ready path is reachable.

Synchronize removes Ready before evidence/check reads, then recomputes from the new head. Same-head CI reruns drop unreviewed Ready to Build when pending/red; reviewed Approved remains Approved. Revalidate before/after writes and compensate changed snapshots. No zero-latency claim across webhook/API delays, no timer or historical sweep. Old naked Approved labels cannot establish covered approval; recompute their actual stage without fabricating evidence. Adding Ready manually does not waive validation.

## Implementation outcomes (in PR order)

### 1. Finished unreviewed work becomes Ready, while covered approval remains Approved

Refactor `scripts/ready-label.mjs` and `scripts/ready-label-policy.mjs` so review state and completion/check state are separate inputs. Preserve head-bound Crew webhook capture, immutable App-authored records, authorized native reviews, decisive comment-only handling, narrow delivery-only ancestry proof and stale/replayed event validation. Expose unresolved changes-requested and active-review state separately from missing/stale approval. Avoid self-generated stage events permanently revoking or blocking Ready. Evaluate completion/checks without an approval; select Approved directly for covered review according to the precedence above.

Update `test/ready-label.test.ts` and related focused policy/protection/event tests for: no reviews plus finished/green => Ready; exact/native/Crew approval => Approved before and after CI; no-approval draft/open outcomes/unfinalized delivery/conflict/unknown or non-success CI => Build; active Review precedence; blocking changes requests including later comments and another author's approval; uncovered human pushes => Build then Ready; allowed delivery descendants retain Approved; synchronize clears Ready before recomputation; same-head reruns; legacy assignments; copied evidence; closure/reopen, aliases, opt-out and unrelated labels. Retain required-check strictness, write-race, permission and workflow-isolation coverage.

### 2. Both green definitions migrate safely, including repositories already using blue

Change desired Approved colour in `labels/base.json` back to `1a7f37`; Ready already has that colour. Keep recorded reference snapshots as observations, not invented desired state. Update palette fixtures/contracts, generated examples and reference/sync tests, including two distinct role keys with equal colours.

Read-only snapshot: live source Approved id `13192323713` is blue `0969da`, while accepted main records its earlier green observation. Open bot PR [#55](https://github.com/timurproko/MyWorkflows/pull/55) records the blue observation and Ready's signed-created identity `13328475975`. **The coordinator must account for #55 before rollout:** the safe default is to accept its already-validated identity observations through the normal maintainer merge, then apply this change; no merge is performed by this task. A pending reconciliation may defer source sync. Do not copy its ids into this plan's implementation as fabricated observations, bypass pending-PR/UI-drift guards, silently rebind, or force blue-to-green over unaccepted UI drift. Recheck accepted main/reference state when implementation is approved.

Test old-green -> blue -> accepted-blue -> desired-green -> accepted-green on the same Approved id, retries/idempotence, consumers already blue and consumers still green, pending #55-equivalent drift, Ready's still-unbound/bound bootstrap and signed creation, and preservation of assignments/aliases. Normal forwarded delivery events recolour consumers; normal source edited events publish follow-up observation PRs. No agent runs label apply/prune/sweep, modifies a live label or merges the reference PR.

### 3. Shared readiness reads have the existing Pull requests permission without broadening adopter contracts

The read-only MyConfigs diagnosis below identifies a shared workflow omission, not missing App installation/secrets. Declare `contents: read` and `pull-requests: read` on the isolated delivery readiness job, within existing delivery callers' ceilings. Add a focused YAML permission contract so the job cannot regress to Contents-only. Do not add Actions/checks/statuses read requests to legacy delivery reusable jobs if their callers cannot grant them: that can reject the entire workflow before execution. Preserve fail-closed advisory behavior when a legacy caller cannot read further evidence, with no fallback to the write credential for certification.

Full event-driven required-CI evidence continues through the already documented expanded separate review-label caller, which has read-only Actions/checks/statuses permissions. The exact `templates/review-labels-caller.yml` file adopted by herdr-app #163, crew #34, xrbuild #114 and MyConfigs #16 stays unchanged; no new event, secret, grant, caller filename, reusable input or required check. If implementation reveals that this guarantee cannot hold, stop and flag a required caller change loudly rather than silently expanding those four adoption PRs.

### 4. Published documentation consistently describes finished versus reviewed

Update README, `skills/change-delivery/SKILL.md`, `docs/delivery-labels.md`, `docs/ready-label-rollout.md`, and mark `docs/plans/ready-label.md`'s old semantics superseded. Describe equal greens, precedence, no-review Ready, CI-independent Approved, stale-head Build-to-Ready progression, changes-requested veto, strict checks and the second recolour/reference follow-up. Keep bootstrap/migration, closure, opt-out, App-only delivery exceptions and isolated subscriptions intact. Keep the rollout caller block byte-for-byte unchanged and distinguish the delivery-job permission correction from adoption of that separate caller. External Herdr/Crew integration remains separate; do not repeat the obsolete instruction to make Approved blue.

## MyConfigs #16 HTTP 403: read-only diagnosis

Evidence: [run 47124908395](https://github.com/timurproko/MyConfigs/actions/runs/47124908395), readiness job [144318504932](https://github.com/timurproko/MyConfigs/actions/runs/47124908395/job/144318504932), using MyWorkflows `69c070d`. Its setup log explicitly lists only `Contents: read` and `Metadata: read` under `GITHUB_TOKEN Permissions`. The repository-scoped App-token step **succeeded**, requested `permission-pull-requests: write`, produced slug `openspec-ci`, and successfully revoked the token afterwards. The private-key secret also exists. This rules out the suggested missing installation, missing secret and missing App Pull requests write grant for this run.

The missing permission is **Pull requests read on the readiness job's evidence GITHUB_TOKEN**. `.github/workflows/delivery.yml` sets workflow permissions to Contents read; its readiness job, unlike the other PR-reading jobs, has no job-level permissions. GitHub zeros unspecified scopes. `READINESS_READ_TOKEN` is that restricted `github.token`, and `reconcileReadyLabel`'s first evidence request is `GET /repos/timurproko/MyConfigs/pulls/16`; the failure path also reads labels using that token. MyConfigs' delivery caller already grants Pull requests read, but the reusable workflow reduces it. The generic caught warning does not log the denied endpoint, so do not claim a server trace proves the exact failing request; the permissions log and code establish the missing capability.

**What the person must do:** no App reinstall, secret rotation, repository setting change or Issues grant. Approve/ship the shared job-level permission correction above through this PR, then let a fresh normal delivery event use it. Complete the existing separate caller adoption in MyConfigs #16 for Actions/checks/statuses reads and continuous CI recomputation; it does not retroactively grant the other delivery job permissions. Limited old delivery callers still cannot certify unavailable check/protection evidence and must warn/fail closed. No settings, workflows, labels, secrets or installations in MyConfigs were changed during investigation.

## Validation and handoff

This is a plan-only handoff: run `delivery check-body` and whitespace checks, not implementation tests or the full suite. After approval, use targeted Vitest commands for touched readiness/palette/reference/isolation/permission contracts. The brief's opening full-suite request conflicts with its later explicit targeted-only rule and the shared skill; follow the later rule, **do not run the full local suite**, and report exact targeted commands/results. CI owns the integration suite.

Read `delivery base-health --repo timurproko/MyWorkflows` once before publication and report that exact default-head snapshot. Commit/push the plan on `fix/ready-label-semantics`, open a draft PR with all outcomes unchecked, report immediately and stop for approval. Never manually mark ready, merge, alter live settings or write external consumer code. No servers or disposable app instances are needed.
