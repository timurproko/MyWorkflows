# Keep authored Purpose on refinalize and stop red superseded label checks

Status: all three outcomes implemented in draft PR #64; scope pre-approved by the maintainer through the coordinator (plan as draft PR, then implementation without
waiting). No merge or manual PR-ready action is authorized.

This repository has no OpenSpec root. This document and the draft PR carry the plan without an Automation section.
Scope is MyWorkflows only: no consumer rollout, repository variables, permissions or live label changes.
Evidence was read only from `timurproko/xrbuild`.

## Defect 1: refinalize replaces an authored Purpose with the archive placeholder

Evidence: xrbuild PR #152 (change `azure-publisher`, new capabilities `azure-publisher` and `publisher-accounts`).
Bot commit 7da25975 `docs(openspec): refinalize azure-publisher` changed exactly one line in each new main spec,
`openspec/specs/<capability>/spec.md`, from the author's Purpose to
`TBD - created by archiving change azure-publisher. Update Purpose after archive.`; strict validation rejects that
placeholder, so the required OpenSpec check failed.

Root cause (`scripts/openspec-delivery-finalization.mjs`, `prepareSinglePrDelivery`): a finalized head whose record no
longer verifies (here because the author edited the synced main spec, changing `specDigest`) is re-finalized. The
refinalize path resets the sandbox's canonical specs to the target's (`resetCanonicalSpecs`) and re-runs the pinned
`openspec archive`. A new capability has no target spec, so the pinned tool (`buildSpecSkeleton` in
`@fission-ai/openspec` 2.2.0) builds the main spec from the delta: it copies a delta `## Purpose` when present and
otherwise writes the TBD placeholder. The delta had no Purpose, so the author's main-spec Purpose was discarded. The
author's workaround (adding `## Purpose` to the archived delta) matches the tool's designed place for it.

Fix: in refinalization only, after archive, for each capability whose canonical spec is new (absent from the target)
and whose generated Purpose is exactly the placeholder for this change, keep the Purpose section of the head's
existing main spec when that one is authored (present and not a placeholder). The archive and delta bytes are
unchanged; digests are computed over the preserved result, so the head verifies and does not loop. Initial finalize is
unchanged (its canonical specs must equal the target's, so no main spec can carry an authored Purpose yet). Guidance
in the change-delivery skill and in the delivery addendum of the generated OpenSpec skills says the Purpose of a new
capability belongs in its delta spec, `openspec/changes/<change>/specs/<capability>/spec.md`.

## Defect 2: "Reconcile managed review labels (advisory)" ends cancelled

Evidence: jobs 147855649710 (#152), 147845896493 (#154) and 148000614939 (#157) all completed with conclusion
`cancelled` about 15 s after creation, with no runner steps and no log. Each check-run carries one annotation:
`Canceling since a higher priority waiting request for delivery-review-label-reconciliation-timurproko/xrbuild-<pr> exists`.
The discover/capture jobs of the same runs succeeded.

Root cause (`.github/workflows/review-labels.yml`): the reconciliation job uses GitHub's native single-pending
concurrency (`cancel-in-progress: false`, no `queue`). When a newer wake-up for the same PR arrives while one is
pending, GitHub replaces the pending one and concludes it `cancelled`. That coalescing is intended, but every
replaced wake-up becomes a red cancelled check on the PR head. It is not a race, API error, label state or permission.

Fix: keep one running writer per PR, but queue wake-ups (`queue: max`, `cancel-in-progress: false`) so GitHub no
longer cancels them, and let each queued evaluator yield cheaply: before installing tooling or minting a token it reads
the caller workflow's unfinished runs (existing `actions: read`) and, when another unfinished reconciliation job for the
same PR exists, ends successfully as superseded. Because the group admits one running job, every other unfinished
same-PR job runs after the current one and reads fresh state, so skipping preserves the single-survivor semantics.
Any read failure or missing permission falls back to a full evaluation. Platform limits (more than 100 pending,
manual cancellation) remain.

## Outcome 1: Refinalization keeps the authored Purpose of a new capability's main spec

Code in `prepareSinglePrDelivery`, tests in `test/openspec-delivery-finalization.test.ts` reproducing the xrbuild #152
sequence (finalize, edit Purpose in the synced main spec, refinalize) and the no-authored-Purpose case.

## Outcome 2: Delivery guidance says where the Purpose of a new capability is written

`skills/change-delivery/SKILL.md` and the generated-skill addendum in `scripts/openspec-skills.mjs` (guidance revision
bumped so installed copies regenerate), with their tests.

## Outcome 3: A superseded review-label reconciliation wake-up ends successfully instead of cancelled

`review-labels.yml` concurrency, a new yield step backed by a small script with unit tests, the coalescing workflow test
and the label docs/README/skill paragraph describing the queue.

## Rollout left for the maintainer

Consumers whose callers track `main` receive all three on their next event; pinned callers align `uses` and
`tools_ref`. No caller edit, variable or permission change is needed (`actions: read` is already granted by the
expanded caller; legacy callers without it fall back to full evaluation). Already-cancelled historical checks stay as
they are; a later event replaces them on the current head.
