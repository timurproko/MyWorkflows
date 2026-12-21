# Pinned OpenSpec validation

The single version source is `package.json`'s exact `@fission-ai/openspec` dependency. The shared action, finalizer,
local preflight and `delivery openspec` follow that pin. Do not copy its current number into worker guidance or
regression expectations. Never validate with the bare global command: it can be older and accept a plan CI refuses.

## Before publication

```bash
delivery openspec status --change <change>
delivery openspec validate <change> --type change --strict --no-interactive
delivery check-body --body-file <path>
```

Create a change with `delivery openspec new change <change-id>` and publish `.openspec.yaml`, proposal, design, tasks
and required deltas together. Shared delivery requires design even if upstream describes it as conditional. Specs may
be omitted only when the pinned tool explicitly reports them skipped. Status and strict validation alone do not
establish this complete-file contract; preflight and promotion check it explicitly, and the archive gate retains it.

Stage the complete change directory (including hidden metadata), then run the body check before committing/pushing a
plan. Untracked authoring is supported, but ignored required files and partially staged plans are rejected with named
paths. Do not repair authoring order by synthesizing metadata in CI. Before completing implementation, add `--final`; it checks Acceptance
as if the last outcome were ticked. Body-file mode validates the local worktree, including untracked plan files,
against the merge base with the repository's fetched default branch. Missing comparison/tool evidence fails,
not silently skips. Keep that remote-tracking ref available. `--pr <number>` instead reads the PR's body, complete
file listing and immutable head snapshot through the signed-in GitHub credential, and refuses snapshot drift.
Neither mode archives a plan or changes source files. Existing finalized bodies receive archive-integrity verification
rather than an invalid attempt to validate a nonexistent active change.

A PR carrying active OpenSpec work must carry **exactly one active OpenSpec change**, matching its Automation association.
Changed paths include both sides of renames so adding or renaming an active change cannot hide a second change.
Historical edits under `openspec/changes/archive/<YYYY-MM-DD>-<change>/` do not count and may accompany one active
change. Archive-only PRs are ordinary deliveries without Automation. Multiple active changes fail with
`delivery-change-count`, naming the changes and asking for separate PRs. The bot's linked finalization archive
stands in for its active change after the move and retains full archive-integrity checks; it is not counted twice.
Unrelated active plans inherited from the base do not count. Existing plain deliveries retain their association
policy; adding an active plan without Automation is refused. Archive-path restrictions apply to OpenSpec change artifacts, not unrelated repository
filenames such as `public/100%.png` or `docs/coverage-100%.md`. Repositories without OpenSpec retain plain body checking.
Linked delivery requires repository-local, `spec-driven` planning. Trusted preflight and finalization reject a
project's preset links (`presets` in `openspec/config.yaml` or `.yml`) and a change's `preset` selection before
running OpenSpec on the snapshot. Otherwise even status could fetch a collection or read a machine-local folder.
Keep the required planning files in the repository instead. This restriction does not change ordinary `delivery openspec`
passthrough. Do not bind a dedicated store for a linked delivery.

The local check and trusted promotion/finalization invoke the same strict pinned validator. A validator refusal
includes its actionable output in `detail`, not merely `draft-openspec-operation`, and fails the delivery check
with a one-line repair (see `docs/delivery-status.md`). This is a pre-publication check,
not a replacement for required CI or finalized-head verification. Bootstrap remains non-blocking; it is not itself
a validation gate. Ordinary CLI starts probe the global version with a short timeout and warn once on stderr if
it differs, naming the pinned alternative. Resolution uses absolute PATH entries only and excludes cwd/repository
locations, including resolved links. The resolved target runs from its own non-checkout directory with a filtered
PATH and minimal environment, so Windows cwd shims, checkout-owned helpers and inherited code-loading flags or
credentials cannot participate. Windows command shims use the absolute system interpreter, never cwd lookup or
an inherited ComSpec override. Missing/unsafe/unprobeable commands do not break delivery. The pre-command guard
is deliberately process-free and does not probe. The global installation is never changed.

## Authoring limits and compatibility findings

Keep requirement introductions within **500 characters**. These are the text before scenario sections, not the
whole requirement block. Strict validation fails on warnings as well as errors:

- ADDED introductions over the limit warn. Move examples and edge cases into scenarios or split behaviors.
- MODIFIED introductions warn when over the limit **and growing beyond the current introduction**. Shortening an
  inherited long introduction is not unconditionally rejected by that growth rule.
- A scenario needs a WHEN/GIVEN trigger and a THEN outcome. Nonempty prose alone is not sufficient.
- Prose outside requirement blocks can be discarded by archive; put it in a requirement, proposal or design.
- MODIFIED replaces a whole block: preserve its existing scenarios. Empty scenario bodies, duplicate task numbers,
  missing task checkboxes, orphaned requirements and unpaired rename instructions can also fail strict validation.

A disposable comparison against legacy 1.14.1 used the same change files and strict CLI arguments for both tools.
The manifest-pinned validator rejected growing overlong MODIFIED introductions, missing scenario triggers,
missing outcomes and unapplied prose that the legacy validator accepted. A valid control passed both. Empty
scenarios, dropped existing scenarios, duplicate task numbers, missing checkboxes, orphaned requirements and
unpaired renames already failed both; do not describe all those rules as newly introduced. This is a focused
compatibility sample, not a complete validator release diff or a reason to maintain a second validation algorithm.
The pinned tool remains authoritative as the pin advances. The shared `actions/openspec` action defaults to
`validate --all --strict --no-interactive`; that command checks repository-local `lifecycle` config as well as the
specs and changes. Delivery's strict single-change check is not a substitute for that whole-project config check.

## How instructions reach other repositories

`change-delivery` and generated OpenSpec skills are linked from `~/.workflow` into the user-level `.agents/skills`
and `.claude/skills` folders. They are not copied into consumer repositories. The shared skill follows managed-copy
updates directly. Generated upstream skills are normalized to the delivery wrapper and cached by **package pin
plus guidance revision**, allowing a wording fix to invalidate an unchanged-version cache. Explicit `delivery update`
and hourly managed refresh refresh/link these skills; bootstrap and install also do so. Offline/generation failures
are reported and preserve the previous generated skills. Existing real directories are deliberately not overwritten:
the owner must reconcile those instead of assuming they updated. No global OpenSpec installation is upgraded. Delivery's own `update` refreshes its managed checkout and generates
skills with `init --scope project` in a temporary project; it does not run or parse upstream `openspec update`.
The saved `skillsScope: project` is the upstream **Keep in this project** choice. It stays in the temporary
project for delivery-generated skills. For a project that manages its own skills, commit that setting if the team
wants to keep the skills in the repo. Upstream `delivery openspec update --dry-run --json` reports `asks` and may
list `globalSkills` changes separately from project changes. Non-interactive upstream updates refuse to discard
edited or unverifiable global files unless forced; delivery does not force that overwrite.

After a pin bump, `delivery update` may leave the managed checkout's installed dependency at the old version.
The CLI wrapper and skill generation use the new pin, but linked `delivery check-body` checks the installed tool
and refuses with `draft-openspec-version` until it matches. Run `delivery install` to install the pinned dependency
from the managed lockfile if it is missing or stale, then retry `delivery check-body`. Do not repair the mismatch
by changing the global OpenSpec installation. For this upgrade, run `delivery update` before `delivery install`.
If you run `delivery install` directly from the older managed CLI, that first call can update the checkout while
still running the old installer. If preflight still reports `draft-openspec-version`, run `delivery install` once
more so the updated installer can repair the dependency.

Shared workflow consumers tracking main receive tooling on their next forwarded event after merge; idle consumers
wait. A pinned caller needs its reusable-workflow reference and matching tooling reference aligned separately.
No automatic consumer edits or settings changes are authorized by this change.

## Read-only consumer audit and follow-ups

Audit scope: GitHub default-branch AGENTS.md/CLAUDE.md and validation/CI documentation in `timurproko/a1`,
`timurproko/herdr-app`, and `timurproko/xrbuild`, plus indexed owner-wide code searches. All three inspected
AGENTS files match the shared template and CLAUDE files prescribe no bare validation/status command.

| Repository and path | Finding / follow-up |
| --- | --- |
| a1, `docs/validation.md:34` | Unpinned npx-based validation example; replace separately with `delivery openspec validate <change> --strict`. The same document's later preflight description already says it uses the workflow pin. |
| a1, `docs/ci-release-runbook.md` | No bare validation/status instruction found. |
| herdr-app, `docs/TESTING.md:2027` | Already prescribes `delivery openspec validate <change> --type change --strict --no-interactive` and warns about older global validation. |
| herdr-app, `docs/VALIDATION.md`, `docs/GIT-CI-FIX.md` | No bare validation/status instruction found. |
| xrbuild, `docs/ci-build-gates.md` | No bare validation/status instruction found. |

No consumer file was changed. Search indexing and this bounded scope do not prove every private repository,
branch, historical document or locally customized skill is clean; those remain audit follow-ups rather than
silent cross-repository edits. Upstream command hints may still say to use the global tool: generated guidance
explicitly tells workers to translate them to the delivery wrapper.
