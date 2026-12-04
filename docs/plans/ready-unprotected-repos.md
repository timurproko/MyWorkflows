# Ready for positively unprotected repositories

Status: approved and implemented, including the coordinator's advisory-403 scope extension. Outcome commits and targeted results are recorded in the PR and handoff report.

## Problem and evidence

Ready means finished delivery and green CI, not review approval. At MyWorkflows
`b7ff63358df6c68f78981c44802c59553e031f4c`, the proven-zero-required-context
fallback delegates to the success-only required-context policy. Intentionally
skipped jobs therefore prevent Ready indefinitely.

The saved read-only `.xrbuild` PR #34 replay identifies exactly three blockers:

- `delivery / Clear the closed pull request's managed review labels`
- `delivery / Delete the merged topic branch`
- `delivery / Refresh stale ready pull requests`

All three completed as `skipped`. The replay selects checks started before closure
at `2026-12-04T07:36:04Z`, on head
`0e709cb2b94a0c1910bb635df4e7dc9105caca9a`, excluding historical evaluator check
`144888144361`. PR #34 is already merged: this is a historical check-policy replay,
not permission to reopen/relabel/rerun it or a claim that its review/delivery state
was independently Ready at that instant.

Read-only GitHub evidence also verifies a genuine non-evaluator success:
`CI required` check/job `144894209111`, Actions run `47287661751`, attempt 1,
check suite `127880407108`, same repository/head, workflow
`.github/workflows/ci.yml`, no referenced reusable workflows. Its exact Actions
job/check URL, completed status and success conclusion agree. This supplies a
real CI success rather than relying on a successful readiness job.

Source evidence: crew tasks `xrbuild-private-review-labels` (`report.md`,
`readiness-proof.json`, `pr34-checks.b64`) and `workflows-consistency-audit`
(`report.md`, especially private evidence limits and section 6). Fixture files
will carry secret-free provenance and distinguish captured facts from generated
negative controls; tests must not depend on these machine-local task folders.

## Decision and limits

Change only the fallback after actual effective/classic discovery positively
establishes zero required contexts. Do not infer zero from a denied read, desired
protection declarations or repository visibility.

1. Preserve latest-attempt selection per check name/reporting App and legacy
   status context, including identity/order validation. Superseded failures stay
   superseded; retain checks from other Apps with the same name.
2. A completed check run is satisfied by `success` or `skipped`. Pending, queued,
   in-progress, failure, cancelled, timed_out, action_required, neutral, unknown
   and malformed results still block. This is not permission to discard a check
   because it has an advisory name. Legacy statuses remain success-only.
3. Require at least one latest completed **success** check from a positively
   identified non-evaluator GitHub Actions workflow. Skips, legacy statuses and
   evaluator-only successes cannot supply this witness. Other providers' checks
   remain gates but do not alone establish the workflow witness; this conservative
   limitation is explicit rather than treating unknown producer provenance as CI.
4. Identify that successful producer with read-only Actions run/attempt/jobs and
   check-suite evidence: same repository/head, exact check URL/id, GitHub Actions
   App identity, matching successful job, current run attempt, and workflow path/
   reusable references. Exclude the current evaluator run and graphs executing
   shared `delivery.yml` or `review-labels.yml` readiness. A name match or guessed
   workflow name is insufficient. Missing, denied, ambiguous or incomplete
   provenance cannot supply a witness. A separate verified CI producer can.
5. Keep the existing narrowly proven currently executing self-check exclusion.
   Do not extend it to other pending/failed advisory checks or entire workflows.
   Scope producer-evidence reads to zero-context evaluation; use bounded reads
   and deterministic diagnostics, without a write-token fallback or extra grants.
6. Leave `requiredChecksResult` and the nonempty-required-context caller path
   unchanged, including success-only handling of skipped required checks and
   App pins. No behavior changes for protected repositories.
7. Preserve complete non-draft/default-target delivery, current-head matching,
   review precedence/vetoes, approval coverage, closure cleanup, opt-out and
   coherent-snapshot guards. Change the fallback success explanation so it does
   not falsely claim every check succeeded when some were satisfied skips.

### Alternative considered

A stricter variant would accept skips only from provenance-verified shared
Delivery maintenance jobs, leaving all other skips blocking. It narrows the
exception but adds producer/job allowlisting, API failure modes and maintenance
cost; legitimate skipped product/matrix jobs would still strand unprotected
repositories. It would also require additional captured provenance for the three
maintenance jobs before claiming a verified replay. Prefer the brief's GitHub-like
completed-skip semantics with a separately verified real CI success witness.
This does not make an advisory Ready label an enforced merge gate on free-plan
private repositories, and cannot detect CI that never emitted any check.

## Implementation outcomes

### 1. Unprotected readiness accepts satisfied skips only alongside real successful CI

- Adjust `scripts/ready-label-policy.mjs` fallback decision without weakening or
  parameterizing the protected required-check policy.
- Add the narrow producer-proof helper beside `ready-label-self-check.mjs` and
  integrate it in `scripts/ready-label.mjs` only for proven zero contexts.
- Explain unsatisfied conclusions and absent/unproven real-success evidence.
- Add a committed fixture in `test/fixtures/ready-label/` from PR #34's open-head
  snapshot plus the captured CI producer evidence. Replay the three historical
  skips with evaluator exclusion and assert green under the proposed policy.
- Add policy/evaluator regressions: success plus skips, all-skipped, empty,
  status-only, evaluator-only success, forged/namesake producer, wrong head/App/
  suite/attempt/repository/URL, missing/denied evidence, all blocking conclusions,
  pending reruns, latest rerun supersession, foreign-App failure and strict legacy
  statuses. Keep positive and adversarial self-exclusion coverage.
- Exercise the evaluator with complete open delivery and the replayed checks to
  select Ready, and keep actual closed-PR cleanup dominant. Assert nonempty
  required contexts still reject skipped checks and never need producer reads.

### 2. Readiness guidance reflects the fallback and dated adoption reality

- Align `README.md`, `docs/ready-label-rollout.md`, `docs/delivery-labels.md` and
  the repository source `skills/change-delivery/SKILL.md` with the exact fallback,
  real-success witness, protected-path invariance and enforcement limits.
- Replace claims that herdr-app #163, crew #34, xrbuild #114 and MyConfigs #16
  are open/uninstalled with the audit's dated default-branch adoption snapshot.
- Distinguish installed expanded callers (herdr-app, crew, xrbuild, MyConfigs and
  the MyWorkflows self variant), missing a1/.xrbuild review callers, `.xrbuild`
  draft adoption PR #35, and xrbuild.dev's separate full bootstrap work. Attribute
  this to the 2026-12-04 audit, not a continuously current inventory.
- Record crew/herdr Actions policy repairs as completed; crew's post-repair
  execution evidence remains absent in that snapshot. Blue crew/MyConfigs
  Approved definitions await ordinary sync, not a live migration here.
- Keep source-reference #55/#56 ordering, earlier evidence and older-caller
  behavior explicitly historical/conditional rather than fresh merge directions.
  Explain the existing private fallback blocker and its replacement on merge;
  do not promise protection parity or caller adoption in other repositories.

### 3. Missing readiness evidence stays advisory without hiding real failures

Coordinator-approved scope extension during implementation: investigate `.xrbuild`
run `47292979129`, job `144905592735`, and MyConfigs for the red advisory symptom.
The cited job has only Contents/Metadata/PullRequests read. Protection REST errors
are already caught and alternative GraphQL absence proof exists; the first
uncaught CI read is the head check-runs listing, which requires Checks read.

- Capture the private protection REST 403 (gh-axi renders FORBIDDEN, not the raw
  entitlement message) and independent branch/GraphQL proof in a secret-free
  regression fixture. Do not equate any 403 with absent protection.
- Replay the limited-token boundary and report the exact trusted request path;
  historical logs omit request telemetry, so distinguish reconstruction from
  direct token replay. Existing expired job credentials cannot be recovered.
- Preserve the existing permission-safe zero-context proof and unknown handling.
  No caller permission escalation or write-credential evidence fallback.
- Classify forbidden check/status/Actions evidence reads as readiness unavailable,
  remove stale Ready through guarded cleanup-only App assignment reads/writes,
  never writer certification evidence, and finish the advisory runner successfully
  with a clear notice. Unproven evidence never grants Ready.
- Do not swallow App label-write failures, invalid inputs, malformed evidence or
  unexpected errors; keep their nonzero result and test those negative controls.
- Check MyConfigs' recent readiness jobs read-only and report actual evidence,
  including skipped/older runs rather than claiming current end-to-end recovery.

## Targeted validation after approval

Run only readiness-focused tests for changed logic, starting with:

```bash
npx vitest run test/ready-label-unprotected.test.ts test/ready-label-checks.test.ts test/ready-label.test.ts
```

Include any new focused producer-proof test file explicitly in that command.
Use `delivery check-body` and `git diff --check` before publication. No full local
suite, live Ready demonstration, settings writes, policy/permission changes,
label migrations, caller edits in other repositories, manual dispatches or reruns.

## Combined review correction

The coordinator requested one combined fix for the blocking delivery-reader bypass
and the producer-diagnostic follow-up. Delivery validation now uses the same
classified read GET as other readiness evidence, including the production plain/
OpenSpec reader. Producer discovery retains the first classified denial until all
bounded alternatives are exhausted, rethrowing it only when no producer qualifies.

`test/ready-label-permission-boundaries.test.ts` uses the default production
validator (no successful validation stub) and the committed replay. It covers
forbidden commit/file/content/tree and producer run/job reads, successful real
validation, a second qualifying producer, protected contexts, and true cleanup/
unexpected-error failures. Both fixes ship together without changing scope,
settings or delivery validation rules.

## Approval boundary

The initial draft published this plan with two unchecked outcomes. The coordinator
approved implementation, then explicitly added outcome 3 during implementation.
Implement and push each outcome with its tests before ticking it. Never mark the
PR ready or merge it. Report immediately after publication; do not wait for CI.
