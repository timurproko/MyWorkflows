# Lowercase managed stage labels

## Goal and merge blocker

Rename the three managed delivery stage labels from `Review`, `Approved`, `Build` to `review`, `approved`, `build`, following the manifest-driven in-place migration from PR #46 and reference reconciliation in PR #47. Keep stable role keys, colours, empty descriptions, reference identities and every PR assignment.

**Do not mark ready or merge until herdr-app PR #150 (`stage-labels-any-case`) is merged and released and the coordinator confirms it.** Its pre-change `src/plugins/git/mod/pulls.js` compares capitalised names exactly; publishing lowercase labels first would remove stages from the Herdr Git panel. Implementation approval does not authorize merge or live label writes.

Plan approved; all three outcomes are implemented. The manifest, fixed-fixture regressions and documentation are updated; no matcher/workflow changes were needed and no live label writes were run. This repository has no OpenSpec directory. The final PR checkbox is deliberately held until the coordinator confirms the Herdr release, because checking every outcome would automatically promote the draft.

## Implementation outcomes (in order)

### 1. Lowercase manifest and assignment-safe synchronization

- Set `labels/base.json` names to `review`, `approved`, `build`.
- Prepend `Review`, `Approved`, `Build` respectively to `previousNames`, ahead of all existing robot aliases; retain colours `840479`, `1a7f37`, `9a6700`, descriptions and reference snapshots unchanged.
- Exercise the existing PATCH `new_name` path for case-only aliases, retaining ids and assignments. Do not recreate or delete definitions.
- Cover capitalised-only, lowercase-only, robot-only and mixed repositories, repeat application, and genuine robot-plus-current coexistence. GitHub case-insensitive uniqueness means `Review` and `review` cannot be separate live definitions: a case-only alias must not be reported as two definitions, an ambiguous rename or a collision. Keep rejecting impossible duplicate listings.
- Fix synchronization only if regressions expose an actual skip, collision or loop; keep fail-closed behavior for unlisted case variants and cross-role collisions.

### 2. Compatible matchers and fixed-fixture regression coverage

- Add a lowercase migration suite in the style of `test/plain-review-labels.test.ts`, constructed from `test/fixtures/bootstrap-labels.json`, not the live `labels/base.json`. Model the intermediate capitalised names and capitalised reference snapshots explicitly.
- Audit `managedReviewNames`, closure cleanup, reconciliation, sweep, reference publication and prune. Cover lowercase, capitalised and robot forms and preserve unrelated labels. Preserve exact assigned-name history semantics in reconciliation; never borrow history from a distinct robot alias.
- Case-folded identity lookup must not erase the exact spelling comparison needed to issue a rename. Keep same-role case-only aliases legal and cross-role folded collisions illegal.
- Cover reference identity/metadata guards and the follow-up reference manifest reconciliation: capitalised aliases must survive publication, lowercase must not become its own alias, and repeated reconciliation must be unchanged. Cover cleanup/sweep retry termination and protected prune names.
- Use only targeted tests for affected label code; no full local suite and no live migration, pruning or sweep.

### 3. Published names and gated rollout documentation

- Update tables in `README.md`, `docs/delivery-labels.md` and `skills/change-delivery/SKILL.md` to show lowercase names followed by capitalised and robot previous names.
- Document case-only identity, exact spelling, collision behavior, consumer compatibility, rollout order and the prohibition on merging before Herdr is released. Retain the prior rename plan as historical context.
- Record Crew's exact name/alias comparisons and its current fallback limitation; leave the existing separate `crew-review-label-fallback` follow-up separate rather than editing another repository.

## Initial read-only audit

- `scripts/repository-labels.mjs` folds NFC/case for uniqueness and lookup but permits explicit exact same-role aliases. Its sync skips an alternate spelling while resolving a manifest spelling if that spelling appears explicitly elsewhere in the same role, so a capitalised definition resolves once as an old alias rather than both old and current. `test/label-renames.test.ts` already tests explicit case/Unicode-only rename and repeat no-op.
- `managedReviewNames` returns exact current plus previous spellings. Cleanup and reconciliation use exact `includes`; sweep delegates to cleanup. Listing actual assignments once prevents one label being removed separately for both case aliases. Prune folds current, previous and reference names. Reference publication deduplicates exact strings, preserving a capitalised previous name beside a lowercase current name. The fixed-fixture lowercase suite now verifies these properties, including cleanup rescan after a case-only rename and exact assignment-history isolation.
- Read-only inspection of Crew default-branch `crew.mjs` shows `reviewLabels` loads manifest names plus previous names and uses exact `includes`/equality for assignment detection/removal. All requested forms will be explicit aliases, so successful manifest reads follow the rename. Built-in fallback still uses robot Review/Approved/Rework and older robot aliases, not capitalised/lowercase names or robot Build. It does not fully recognize the new forms when the manifest fails; this is the existing `crew-review-label-fallback` gap, not evidence that fallback migration is complete.
- Read-only inspection of Herdr default-branch `src/plugins/git/mod/pulls.js` shows exact matching of `Build`, `Review`, `Approved` and historical names, optionally robot-prefixed. Lowercase names do not currently match. The separate any-case change must be released first.
- GitHub's update-label API uses PATCH `new_name`; the implementation models case-insensitive identity/uniqueness in its fake API and asserts case-only rename, preserved identity and idempotence. No live PATCH is authorized. Distinguish documented/API-model evidence from any live-server verification; do not claim a live case-only PATCH was performed.

## Rollout order

1. Merge and release Herdr's `stage-labels-any-case` change; record the release evidence before allowing this PR to merge. Coordinate the already separate Crew fallback follow-up; until it ships, manifest failures retain the known fallback limitation.
2. After plan approval, implement and push this draft PR with targeted tests and all three documentation tables updated. Keep the explicit Herdr merge blocker in the PR body. Never mark ready, arm auto-merge or merge as part of this task.
3. Only after the Herdr release, the maintainer may merge the lowercase manifest PR. Moving-main delivery consumers synchronize on their next forwarded delivery event; idle repositories wait, and pinned callers need aligned workflow/tools refs. Do not run a one-off migration against any repository.
4. MyWorkflows renames the recorded reference definitions through the existing guarded PATCH path. Label edited events open the bot's `chore/reference-labels-*` follow-up PR, updating reference snapshots to lowercase without rebinding ids. The maintainer reviews and merges that PR too.
5. A pending reference bot PR can defer remaining reference renames: the next sync after its merge finishes them and can produce another reference follow-up. Consumers retain all aliases throughout. Retain aliases rather than pruning old definitions automatically.

## Targeted validation

- `npx vitest run test/lowercase-review-labels.test.ts test/label-renames.test.ts test/plain-review-labels.test.ts` passed at the manifest outcome (31 tests).
- The expanded lowercase suite and affected cleanup, reconciliation, sweep, prune, reference, repository and contract suites passed at the consumer outcome (372 tests across nine files).
- Final targeted rerun of lowercase, label-contract, labels-cli, label-renames and plain-review-labels passed after the three tables were updated (72 tests across five files).
- Validate the draft PR body with `delivery check-body`; use `--final` only at implementation handoff after acceptance outcomes are written.
- No app/server, real-repository migration, label apply/prune, sweep or reference apply is part of this plan.
