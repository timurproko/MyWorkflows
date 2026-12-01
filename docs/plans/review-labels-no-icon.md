# Plain-text review labels

## Goal

The three managed review labels drop the robot prefix on every repository that uses the shared delivery workflow:
`🤖 Review` becomes `Review`, `🤖 Approved` becomes `Approved`, `🤖 Build` becomes `Build`. Stable keys, colours
(`840479`, `1a7f37`, `9a6700`) and empty descriptions stay unchanged.

## Where the names live (audit)

Everything in MyWorkflows is already manifest-driven; no script hard-codes a display name or the prefix.

| Place | What it does with names |
| --- | --- |
| `labels/base.json` | The only definition: `name`, `color`, `description`, `previousNames`, `reference` per stable key |
| `scripts/repository-labels.mjs` (`Sync the base labels` job, `delivery labels`) | Creates, updates or renames definitions; matches `name` plus `previousNames`; PATCH `new_name` on rename |
| `scripts/review-label-cleanup.mjs` (`Clear the closed pull request's managed review labels` job) | Removes every current and previous name of all three roles on close |
| `scripts/review-label-reconciliation.mjs` (`review-labels.yml`) | Open-PR exclusivity across all current and previous names |
| `scripts/review-label-sweep.mjs` (`delivery labels-sweep`) | Manual closed-PR sweep over the same name set |
| `scripts/prune-default-labels.mjs` | Protects every current, previous and reference name from default pruning |
| `scripts/reference-labels.mjs` (`Reference labels` workflow) | Turns MyWorkflows Labels-page edits into a manifest-update bot PR |
| Readiness, promotion, finalization | Do not read review labels at all |
| `README.md`, `docs/delivery-labels.md`, `skills/change-delivery/SKILL.md` | Bootstrap tables showing the names |
| `test/label-renames.test.ts`, `test/reference-sync.test.ts`, `test/label-contract.test.ts` | Pin today's manifest names |

## Change

1. `labels/base.json`: set each `name` to the plain form and prepend the current icon name to `previousNames`:
   - `under-review`: `Review`, previous `🤖 Review`, `🤖 Under review`
   - `review-approved`: `Approved`, previous `🤖 Approved`
   - `review-changes-needed`: `Build`, previous `🤖 Build`, `🤖 Rework`, `🤖 Changes needed`

   `reference` snapshots stay as observed (`🤖 …`); the same pattern the earlier Under review → Review rename used.
2. Tests pin the plain names and cover: icon-only repository is renamed in place (same id, assignments kept);
   plain-only is unchanged; both present keeps the plain one and reports the icon one without deleting it;
   cleanup, reconciliation and sweep still match the icon names.
3. Docs and the skill table show the plain names with the icon names as previous names.

No sync, cleanup or matcher code changes: they already treat `previousNames` as aliases, so every matcher accepts
both forms from the moment the manifest merges.

## Migration and rollout

Sync renames rather than recreates: with exactly one previous definition present it PATCHes `new_name`, so the
GitHub label id and every open and closed PR assignment survive. It is idempotent: plain present means update or
no-op; old and new both present keeps the new, reports the old, deletes nothing; several old names present
refuses instead of guessing.

Rollout is automatic on each repository's next forwarded delivery event after merge (all track `main`, none has
`DELIVERY_LABELS_ENABLED=false`); idle repositories wait. No one-off command is required and none is run before
approval. Read-only snapshot (2026-11-30):

| Repository | Labels today | Next sync |
| --- | --- | --- |
| timurproko/MyWorkflows (reference) | 🤖 Review, 🤖 Approved, 🤖 Build | Rename in place via the reference guard; the `edited` events open a `chore/reference-labels-*` bot PR updating `reference` snapshots, which the person merges |
| timurproko/a1 | 🤖 Review, 🤖 Approved, 🤖 Build | Rename all three |
| timurproko/crew | 🤖 Review, 🤖 Approved, 🤖 Build | Rename all three |
| timurproko/herdr-app | 🤖 Review, 🤖 Approved, 🤖 Build | Rename all three |
| timurproko/xrbuild | 🤖 Review, 🤖 Approved, 🤖 Build | Rename all three |
| timurproko/.xrbuild | 🤖 Review, 🤖 Approved, 🤖 Build | Rename all three |
| timurproko/MyConfigs | 🤖 Review, 🤖 Approved, 🤖 Rework | Rename all three (Rework → Build) |
| timurproko/timurproko.com | none | Create the plain labels |

No repository has a plain `Review`, `Approved` or `Build` label today, so no collision. To migrate a quiet
repository sooner, the person can run the existing read-only report `delivery labels --repo owner/name` and,
with separate named-repository consent, `--apply`.

Known limit: in MyWorkflows the first rename's `edited` event can open the reference bot PR while the same sync is
still running; the guard then reports the remaining two as `reference-drift` and they rename on the first sync
after that bot PR merges. Consumers are unaffected.

## Consumers outside this repository (no change here)

- **timurproko/crew** (`crew.mjs` `REVIEW_ROLES`/`reviewLabels`, used by review start, verdict, rework and abandon
  hooks, and by `crew land` for plain tasks through `reviewLabels(..., 'check')` from `cmdLand`): fetches
  `labels/base.json` per hook and matches exact `name` plus `previousNames`, so it follows the new manifest with no
  change and still recognises and removes icon labels. Its built-in fallback (manifest read fails or exceeds 2 s)
  still uses `🤖 Review`, `🤖 Approved`, `🤖 Rework` with only the older icon aliases. It GETs a definition before
  adding it and warns on 404, so it does not recreate an icon label; the real risk is that while falling back it
  cannot recognise or clear plain-named assignments and cannot set a missing stage. Follow-up in crew: fallback names
  `Review`, `Approved`, `Build` with the icon names (including `🤖 Build`) as previous names, plus its test fixtures
  and README.
- **timurproko/herdr-app** (`src/plugins/git/mod/pulls.js` `MANAGED_STAGES`/`pullStage`/`stageLabels`, stage chip
  captions `Review`, `Approved`, `Build N` in `main.js`): hard-coded snapshot that matches each plain name and
  alias with or without the `🤖 ` prefix, so it keeps working and the stage chip already shows plain text; raw
  label pills show the GitHub name, which becomes plain. Optional follow-up: drop the prefix-tolerant branch once
  icon labels are gone, and update tests that use icon fixtures. Not required for correctness.

## When the old form can be dropped

Keep the icon names in `previousNames` until all of these hold: every repository above has synced (a read-only
`delivery labels --repo` report shows no `🤖` definition), the crew fallback follow-up has shipped, and no open PR
carries an icon label. Then a separate PR may remove them; keeping them costs nothing and also renames any icon
label recreated by an old client.
