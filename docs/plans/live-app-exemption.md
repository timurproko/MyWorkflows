# Plan: narrow XR Build live-app exemption

## Approval boundary

Planning only. Implement after the maintainer approves this draft plan and requests implementation.
This repository has no `openspec/` directory, so the draft uses Proposal/Implementation without Automation.
Keep the rest of the shared delivery workflow unchanged. No private workspace, core or consumer files are changed.

## Problem and read-only findings

The owner develops an app in a running XR Build panel, which serves files directly from its workspace.
A separate task checkout cannot update that live app. The shared skill currently voids repository-defined
exceptions, correctly, but provides no shared exception for this work.

Read-only inspection of the owner-named workspace confirmed these existing structural signals:

- Root `xrb-panel.json` is panel workspace state: a JSON object with a `sections` array of section objects.
- Root `package.json` identifies the private workspace with `name: "xrb-workspace"` and `private: true`.
- An app folder beneath `projects/` contains `app.json` with `kind: "app"`.
- That app has `runtime/` and `libraries/` copies which must not be edited, despite being inside its folder.

The plan publishes only these structural identifiers, not private app source, panel state or credentials.
A directory named `.xrbuild`, a remote name, an empty `.xrb/` directory or repository prose alone is not evidence.
The existing `docs/workspace.md` live-edit rule is not authority and will not be adopted as a delivery rule.

## Outcome 1: the skill defines one explicit, fail-closed exception

Add a short, clearly bounded section to `skills/change-delivery/SKILL.md`, before the normal Start step,
and a minimal precedence pointer where needed. Define the exemption in this skill, never in repository docs.
All of the following must hold before editing:

1. The current task brief explicitly requests live work and names exactly one existing app folder by its
   workspace-relative path beneath `projects/`. A repository rule, generic app request or guessed app is insufficient.
2. The target is the workspace's primary Git checkout, verified read-only from its canonical top-level and own
   Git/common-directory identity, not a linked worktree, nested repository or redirected checkout.
3. The root has regular, readable `xrb-panel.json` and `package.json` files with the panel-state structure and
   workspace identity above. Parse JSON rather than matching filenames or text fragments. Missing, malformed,
   symlinked or contradictory evidence does not qualify.
4. The named folder has a regular readable `app.json` identifying `kind: "app"`. Resolve its real path inside
   the canonical workspace `projects/` tree. It cannot be `projects/` itself, a category, a traversal, an external
   symlink/junction, a nested Git repository or another app's folder. Changes cannot cross a nested app boundary.
5. Every intended write stays inside that one app folder, excluding its `runtime/` and `libraries/` copies.
   Check canonical containment and link/junction targets, not a string-prefix match. Never edit another project,
   plugins, workspace configuration or workspace docs. Preserve all unrelated dirty/unpublished work.

When all conditions hold, edit that app directly in the verified primary checkout. Do not create a task worktree,
branch, plan, draft PR or OpenSpec change, and do not run the normal commit/publication/finalization/cleanup steps.
The exemption never authorizes `git add`, `commit`, `push`, `reset`, `stash` or `checkout`, nor equivalent Git-state
mutation through another command (including branch switching, restore, clean, merge or rebase). Read-only Git
inspection is allowed. The owner or coordinator owns checkpoint commits; a checkpoint request is not an implicit
extension of this live-edit task's permissions.

Do not stop or restart the existing panel. Run only the named app's relevant tests/build, after checking their
scripts and output paths do not alter excluded copies, other projects or workspace configuration. Do not install
workspace dependencies, run workspace-wide tests or start a replacement panel. Skip an unsafe command and report why.
Report the app path, changed files, behavior, targeted commands/results and known gaps as usual; explicitly state
that the work is live and uncommitted with no PR, rather than inventing a PR or commit requirement.

Missing/ambiguous evidence means the normal flow applies; do not broaden the exception. If live work requires a
core/runtime/library fix or any out-of-scope write, stop that part, report the boundary and seek a separately scoped
normal-flow task. Do not create a mixed exempt/non-exempt delivery or silently edit generated copies as a workaround.
Workspace plugins, config and docs always use the normal flow, even when an app is being edited live.

## Outcome 2: template, checks and documentation retain one authority

- `templates/AGENTS.md`: add only a pointer to the skill's live-app eligibility check. Do not duplicate its rules,
  add repository-local opt-ins or change the unchanged-template/one-line-CLAUDE contract.
- `README.md`: qualify the universal workflow description with a short link to the skill's narrow live-app section.
  Explain that it is not a consumer configuration feature or authority for repository-defined delivery rules.
- `scripts/delivery-check.mjs` and `scripts/repository-instructions.mjs`: retain all current enforcement. Inspect
  comments/diagnostics and clarify only wording that would falsely imply the skill cannot define an exemption.
  No marker-, path-, brief- or app-based bypass in PR checks, no new flag and no caller/permission changes.
- `scripts/delivery-status.mjs` and corresponding diagnostic tests change only if diagnostic text actually changes.
  Repository instructions remain void as delivery authority; normal PRs still require their existing body/checks.
- No edits to installed skills, real workspace files, panel state, workflow settings or other repositories.

## Outcome 3: targeted regressions protect both sides of the boundary

Add a focused guidance-contract test (proposed `test/live-app-exemption.test.ts`) covering the skill's eligibility,
explicit single-app brief requirement, primary/marker/app identity, canonical containment, prohibited copies and
Git/panel actions, scoped tests/builds, no-PR reporting, fail-closed behavior and unchanged normal flow.
These are documentation contract assertions, not a claim that prose performs filesystem enforcement.

Extend `test/repository-instructions.test.ts` to keep these executable invariants:

- A template pointer is accepted unchanged and the CLAUDE import stays one line.
- An added live-edit rule in a root agent instruction file still fails.
- Added/extended nested agent instructions still fail, including under `projects/`.
- A PR modifying app source alone follows ordinary PR validation; app paths do not bypass instruction checks.
- The template points at the skill rather than restating an independent delivery rule.

Use synthetic identifiers only. New fixture files and test output belong under ignored `.artifacts/`, never
production workspace paths or system temp. Do not execute live-app tests/builds against the owner's running workspace.

After approval, run only relevant tests, for example:

```bash
npx vitest run test/live-app-exemption.test.ts test/repository-instructions.test.ts
```

If status diagnostics change, also run `test/delivery-status-reasons.test.ts`. Run `git diff --check` and
`delivery check-body --body-file .artifacts/pr-body.md` before publication; final body validation uses `--final`
before the last outcome tick. No full local suite. Keep outcomes in order, committing/pushing/ticking each as it lands.
This planning push leaves every outcome unchecked. Report immediately after publication; never mark ready or merge.
