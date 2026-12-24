---
name: change-delivery
description: How to deliver any change to a repository through its pull-request flow - own worktree and branch, plan first as a draft PR or as a recorded approval where the repository selects it, implementation after approval, ticking outcomes as they land, automatic readiness and OpenSpec finalization, handoff, merge rules and local cleanup. Use whenever asked to make, fix, plan or ship a change in a repository (code, docs, specs or CI), and before opening, updating, merging or cleaning up after a pull request.
---

# Change delivery

One shared workflow. This skill defines the delivery rules and the policy points a repository may select.

## What a repository holds

- `AGENTS.md` is the shared template, unchanged, and `CLAUDE.md` contains only `@AGENTS.md`. No other native agent
  instruction file replaces them. `delivery instructions` checks the candidate files and repository policy;
  `delivery instructions --apply` writes only the two managed files.
- `README.md` holds the most important things to know about the repository, for people first and for agents too.
  `docs/` holds the detail its owner maintains: how to build, run and test it, and what must stay private.
  `openspec/specs/` is written by agents for agents and records what the product does; the owner does not read it.
- The optional `.delivery/repo.json` (schema version 1) can set only `live.agentCommits`, `live.defaultFolders`,
  `planning.review` and `smallChanges`; no repository prose can override delivery. It may also list project-only skills under
  `.delivery/skills/`. Propose new policy points in `timurproko/MyWorkflows`.
- Before adopting repo rules, the maintainer must verify that GitHub's repository setting **Allow auto-merge** is
  off, and keep it off while the layer is in use. If it is on or unknown, stop the opt-in. Do not change settings
  without separate named-repository approval. The enable-event check only detects arming; it cannot stop a merge
  already in flight.
- The `Delivery check` validates changes to the repo layer, including drafts. It still rejects edits away from the
  template and new or extended native instruction files; such other files may only be deleted or reduced.

## Resolve repository policy before choosing a delivery path

Run `delivery repo-rules --json` from the current repository. It identifies the Git root and reads the accepted
manifest at the verified `origin` default-branch commit, not the current branch or dirty/untracked files. Do not
inherit policy across checkouts or nested repositories. An absent manifest uses shared defaults. If policy is
invalid, changed or unavailable (including a checkout without `origin`), report it and withhold only repo-granted
app inference, live commits, batching and recorded plan approval. An explicit live-folder request still uses the shared Live folders flow
and its receipt checks; otherwise use ordinary delivery where safe. Fetch a missing default commit outside live work. The exception is a
planned change whose agent host expects recorded plan approval: if policy cannot be verified, stop that delivery and
report it; never fall back to the draft route on your own; a draft opens only by the maintainer's choice or a `"draft-pr"` repository. A verified absent manifest still uses the defaults.

Precedence: **shared defaults → validated named repository overrides → the person's explicit instruction in this
session**. For example, respect a request for no commits, no default live folder, or a separate PR. Scope checks,
maintainer permissions, publication invariants, and required checks still apply; prose cannot invent an override.
For additional project guidance use relevant catalog entries: `delivery repo-rules --skill <name> --at <source.head>`
reads the named skill at the same accepted snapshot. If it changed, resolve the policy again. These skills may
extend development, build and test guidance, not delivery. See `docs/delivery-repo-rules.md` in MyWorkflows for the
schema and rollout.

This skill and the `delivery` command are read from one managed copy at `~/.workflow`, which
updates itself at most hourly whenever `delivery` runs, including read-like commands. That update can fetch and
hard-reset this managed mirror: it is an input tool checkout, never an adopter's output or a development workspace.
Hook/cross-repository callers must clear repository-local Git variables when launching the managed CLI; use the
current `templates/workflow-bootstrap.mjs`, which clears them for both download and bootstrap. Managed-copy Git
also clears repository selectors, index/object/shallow overrides and config injection (including indexed
`GIT_CONFIG_*` entries), while preserving SSH/agent/askpass settings and normal user Git configuration discovery.
Before reset it requires the managed root's canonical worktree and own Git metadata; a matching cwd alone is not safe.
Integration tests need disposable repositories and an isolated home, never a destructive reproduction against the
real `~/.workflow`. Relocating production home does not fix leaked Git identity. Run `delivery update` once before
starting a task so the rules you follow are current. The command works in any repository: `delivery check-body`,
`delivery cleanup`. The target branch is always the repository's default branch
(`gh repo view --json defaultBranchRef --jq .defaultBranchRef.name`); never assume its name.

## Who does what

| Step | Owner |
| --- | --- |
| Plan, code, tests, ticking outcomes, pushing | Agent |
| Marking a linked PR ready, finalizing its OpenSpec change, refreshing ready PRs, deleting merged branches | Delivery bot |
| Approving the plan, merging or arming auto-merge | Maintainer |

Never mark a PR ready yourself. Never arm auto-merge. Never push to the default
branch. Implementation approval is not merge permission.

## Live folders

Before `delivery start`, check whether the current brief explicitly says **live** and names one exact folder in
its primary checkout. Attempt to resolve repo policy, but an unavailable policy does not cancel that explicit
authorization or waive any receipt checks. Only the person's request (direct or relayed) authorizes live
work, including the app shorthand below when enabled. `delivery live on <folder> [--for 8h]` creates an ignored
`.delivery-live` marker and matching receipt; default 8 hours, maximum 24. First inspect `delivery live status
<folder> --json`. For an authorized new request, enable only when `off` (no marker or receipt), then recheck.
Status must report **active** with the correct canonical folder, owner and expiry before any edit. A found marker
alone grants nothing; an expired, missing, unexplained, redirected or mismatched receipt means no live
work. Never renew a stale request or recreate a revoked scope to skip normal delivery.

**`live.defaultFolders` (default `[]`).** When the person asks to work on one identifiable app (for example,
“We work on example-app”), use `delivery live app <app> --json` from that repository's verified primary checkout.
Use the exact app folder segment, not a guessed alias, display name, path or glob. Only a single `matched` result
on accepted policy counts as the person's request for that exact folder, with `delivery live on <folder> --for 8h`
if off. The resolver is read-only. Reuse an active receipt without renewing. If disabled, missing, ambiguous or
unsafe, use ordinary delivery unless the person explicitly names a live folder. An explicit request for normal
delivery wins; a different folder or a mixed-scope task does not inherit app authorization.

Fresh or parallel workers authorized for that exact folder may share the receipt until expiry or `delivery live off
<folder>`; no agent-session token or reactivation is needed. For that subtree only, this section replaces steps 1–7:
edit in the verified primary checkout with **no task worktree, branch, plan, PR or OpenSpec change**. Outside it,
normal delivery still applies; split mixed work. Recheck active status and canonical path-component containment
before edits/commands; never cross links, nested repositories or brief exclusions. Keep tests/builds and scratch
inside the allowed subtree; preserve unrelated work. Do not stop/restart an existing live server/panel without
separate explicit permission.

**`live.agentCommits` (default `false`).** By default the live agent does not stage or commit; the person handles
checkpoints. If `true`, commit your own completed edits on the current branch unless the person says **no commits**
for the task or session. Record starting worktree/index state, branch and file ownership before edits. If another
worker has uncommitted edits in a file, or ownership or current contents are uncertain, leave that file alone at
commit time and report it; never stage mixed hunks. Before staging and again before committing, check active scope,
canonical containment of each path, the same branch and expected worktree/index state. Name only explicit literal
file paths, never directories, globs or `git add -A`. From the primary root, use
`git --literal-pathspecs add -- <new-owned-files>` only for owned new files that need staging, then
`git --literal-pathspecs commit --only -m "type(scope): subject" -- <owned-files>` (never a bare commit), preserving
unrelated staged work. Refuse if hooks or concurrent work could broaden scope; do not disable hooks to get through.
Inspect the resulting commit's paths. Do not stage or commit the marker. No `push`, `reset`, `stash`, `checkout`,
rebase or equivalent switch/restore/clean/merge/ref/index mutation outside those specific staging/commit steps
and the live marker lifecycle. Pushing remains the person's call; the live agent does not push.

Report **live**, the exact folder, changed files, behavior, commands/results, the commit SHA if any, and uncommitted
state and gaps. Expiry ends permission immediately; stale files are removed by a later live mutation or cleanup apply.
`delivery cleanup` previews revocation; `--apply` revokes owned markers (even active ones), never source. Report
out-of-scope dependencies instead of editing them. The ban on published markers and other shared safeguards remain.

## 1. Start

- Keep the primary checkout on the default branch. Do the work in its own worktree and branch:
  in an A1 session use `a1 worktree enter <branch>`; otherwise run `delivery start <type>/<short-name>` from
  the repository and work in the folder it prints. Never create the worktree with Git yourself: `delivery`
  names a worktree made any other way until it is replaced, and where the agent has a pre-command hook
  `delivery guard` refuses the Git command outright.
- `delivery start` cuts the branch from the latest default branch of `origin`. The folder is
  `.worktrees/<short-name>`, or a numbered slot of the treehouse pool on a machine where pooled worktrees are
  on (`delivery pool` says which). A slot keeps installed dependencies and build output from earlier tasks;
  if a result looks stale, rebuild before trusting it. Running `delivery start` again for the same branch
  prints the same folder, so use it to find a task's folder; never guess the path.
- Branches are `type/short-description` with `feature`, `fix`, `refactor`, `docs`, `test`, `chore` or `style`.
  Commits and PR titles are `type(scope): subject`; the PR title becomes the squash commit.
- Scratch files (PR bodies, logs, patches) go in the worktree's ignored `.artifacts/`, never the system temp
  folder, the home folder or another checkout.
- With accepted `planning.review: "recorded-approval"`, an agent host that records plan approval (such as
  Infinitary) may create the task's worktree and branch. Work in that checkout: do not also run `delivery start`
  or create a second worktree, and do not remove it because `delivery` lists it outside the managed places. Name
  the branch by the rule below when it is created; never rename a published branch.
- Continue an existing task in its existing worktree, branch and PR. One concern per pull request; unrelated
  changes and non-blocking follow-ups belong in separate work, except for the opted-in small-change batch below.

## Small-change batch

**`smallChanges` defaults to `separate`.** With accepted `batch`, use one cumulative PR for independent small
fixes that need no plan. One change, one commit. Larger work, new behavior, active OpenSpec work, policy or
managed-instruction adoption, and explicitly separate requests use their own PRs. Live work never rides a batch.

- Find the one open same-repository batch into the default branch by the reserved branch name
  `chore/small-batch-<YYYYMMDD>-<n>` (UTC, positive sequence), not by title or label. With none, create a new
  named managed worktree from the default branch; open the draft with the first small change and title
  `chore(delivery): batch small changes (<YYYYMMDD>-<n>)`. Use a new ID after closure; check for existing branches
  and closed PRs so neither a retired ID nor an orphan is reused. Resume the same worktree. On another machine
  use `delivery start <verified-batch-branch> --base <verified-batch-branch>` to start from the verified remote topic,
  then confirm it is on the expected branch and published head before editing. If multiple batches exist, branch/body
  state is unknown, or the branch is dirty, orphaned or divergent, stop and report instead of overwriting or opening another.
- Serialize appenders: one worker owns the batch worktree and PR body at a time; don't assume that no Git lock
  means no worker. Keep the cumulative Proposal and prior outcomes. For an existing draft with no Acceptance, add
  one unchecked Implementation outcome before work. For a new batch, prepare that body before work and use it to
  open the PR once its first commit is published. Make one scoped commit with the item and its tests; run targeted
  tests and `delivery check-body --body-file <path>`. Verify the expected remote head, body, open/draft state, target,
  and ownership before updating. Push without force, check that only your expected head/body is current, then tick
  just your item and report its commit and PR head. Reconcile a partial write or changed snapshot before continuing.
- Until the person explicitly says **seal**, leave out `## Acceptance` and `## Automation` entirely; never add a
  placeholder checkbox or keep a completed item unticked. Even with all items checked, the batch stays draft.
  CI runs as usual per push. Review can cover the item delta or the complete current head; an older approval is not
  evidence of coverage for a new item. A waiting Delivery check on an accumulating draft is not Ready or a
  deliverability pass, and demoting it to an ordinary non-draft is not a way to make it mergeable.
- On the person's **seal** request, stop appending. Finish all existing items, prepare the normal 1–10 Acceptance
  bullets, and run `delivery check-body --body-file <path> --final` on the exact final head before publishing the
  body. If plain promotion requires integration of a newer default head, ask for a deliberate non-rewriting branch
  update and recheck the resulting head. The bot alone promotes; final review and required CI use the exact head;
  the maintainer alone merges. Do not start another batch or append to a sealed one while it is open. Wait for
  closure or get separate-PR direction. Standard cleanup retires the branch. Drain or close a batch before removing
  the opt-in. No new settings or permissions are needed.

## OpenSpec: use the shared pin

Always use `delivery openspec <arguments>`, including `delivery openspec status --change <change>` and
`delivery openspec validate <change> --type change --strict --no-interactive`. Never use the bare global
command for validation: its version is not the shared workflow's pinned version, even if it reports success.
Translate bare command hints printed by upstream into the delivery wrapper. A startup warning names global
version drift; it does not change the global installation.

A pull request carrying active OpenSpec work must carry **exactly one active OpenSpec change** and link that change in
Automation. Split multiple active changes into separate PRs; unrelated active changes inherited from the base do not count.
Historical edits under `openspec/changes/archive/` do not count and may accompany one active change. Archive-only PRs
omit Automation like ordinary PRs. The bot's linked finalization archive preserves the association after moving the active change.
Keep requirement introductions within **500 characters** and move examples/edge cases into scenarios or split
behaviors. Strict validation rejects overlong ADDED introductions and MODIFIED introductions that exceed the limit
and grow beyond the existing text. Preserve existing scenarios in MODIFIED replacements, and give each scenario
a WHEN/GIVEN trigger and a THEN outcome.
A new capability's `## Purpose` belongs in its delta spec, `openspec/changes/<change>/specs/<capability>/spec.md`:
finalization copies it into the new main spec; without it the archive writes a TBD placeholder that strict validation
rejects. Re-finalization keeps a Purpose already written in that new main spec. `delivery check-body` runs pinned
validation and enforces change scope, not just body formatting; never substitute global validation for this
pre-publication check.

## 2. Plan before code

A change that needs a plan (new behaviour, a spec change, anything beyond a small fix) starts as an OpenSpec change
in `openspec/changes/<change-id>/` when the repository has an `openspec/` folder. Write `tasks.md` as one task
group per Implementation outcome, in the same order.

Create the linked change with `delivery openspec new change <change-id>` so `.openspec.yaml` exists. Shared delivery
requires that metadata plus `proposal.md`, `design.md`, `tasks.md` and required deltas (unless the tool explicitly reports
specs skipped). Include design even when upstream calls it conditional. Finish that whole repository-local set before
its first push; never publish Markdown first and add metadata in a repair push.

Prepare the body in a file using the format below. Stage the complete change directory, including dotfiles
(`git add -- openspec/changes/<change-id>`), then run `delivery check-body --body-file .artifacts/pr-body.md` from its
task worktree. It supports untracked authoring, but refuses missing/ignored artifacts and partially staged plans.
A draft is never required. With the default `planning.review: "recorded-approval"`, open no PR: the plan is approved in the agent host, then only the branch is pushed. Only where the repository selects `"draft-pr"`, or the maintainer asks for a draft on this work, commit the plan, push, and open a **draft** PR to the default
branch (`gh pr create --draft --body-file .artifacts/pr-body.md`).
Both use this body:

````markdown
## Proposal

One or two sentences: what changes and why.

## Implementation

- [ ] First delivered outcome, written as a result.
- [ ] Second delivered outcome, written as a result.

## Automation

<details>
<summary>Used by CI to link this PR to its OpenSpec change</summary>

```openspec-implementation
{
  "version": 3,
  "change": "<change-id>"
}
```

</details>
````

Body rules, enforced by the bot:

- `## Proposal` is the first line. Sections appear in exactly this order; `## Acceptance` is added later.
- Proposal: one or two sentences, no bullets or headings.
- Implementation: at least one checkbox, each one line of 20 to 300 bytes naming a delivered code outcome.
  No duplicates, URLs, `@` mentions, HTML or angle-bracket placeholders. No generic items (CI, review, merge).
  No item that starts with Manually, Validate, Verify, Confirm, Prove, Run or Test, or that is about evidence
  or manual testing.
- The Automation block keeps that exact summary line and only `version` and `change`. A repository without
  OpenSpec, or a PR that implements no change, omits the whole Automation section.
- The bot never edits the description. The finalized branch is the finalization record: the change's dated
  archive folder and its `acceptance.md`. A description republished from any saved copy therefore needs no repair.
  An older description may still carry `archive`, `acceptanceManifest` or `finalizedHead` in Automation; it keeps
  passing, each such line must still be valid, and none of them decides whether the change is finalized.
- A description Infinitary publishes as a story is also accepted. Its `## Why`, `## What changed`,
  `## Before and after` and `## Checked` sections come first, these sections follow as the story's own `##`
  sections with each line escaped, and `### Risk` closes it. The bot reads only these sections, unescaped, under the
  same rules. A story that repeats one of these headings anywhere else is read as written and refused.

Then hand off and **stop**. Implement only after the maintainer approves the plan and asks for the
implementation. One explicit instruction can do both for a plan already presented; ask only about a decision
that is really missing. With accepted `planning.review: "recorded-approval"`, open no draft: present the checked
plan in the agent host, whose recorded approval of that exact revision and the maintainer's answers is the gate
before code. Once approved, push the branch without a PR so GitHub keeps the plan for another agent to continue.
The builder starts from those approved files and answers.

## 3. Implement, one outcome at a time

Work one Implementation outcome at a time: write its code and tests, tick its `tasks.md` tasks, commit and push,
then tick that outcome in the PR body (`[ ]` to `[x]`, nothing else) before starting the next one. Under recorded approval the branch is pushed after approval and after each outcome, but there is no PR yet: tick it in `.artifacts/pr-body.md`.

- A tick means the code and tests are written. CI, broad test runs and manual validation never delay it; a later
  defect is fixed in a new commit. Never save ticks for handoff, and never tick unfinished work.
- Adding, removing, reordering or rewording an outcome is a scope change: get approval and update the plan first.
  Under recorded approval, the maintainer approves the changed revision in the agent host before work continues.
  Exception: in an accumulating batch, append each eligible small item as one new outcome without a plan; leave
  prior outcomes intact and tick each completed item, even if it is the last open item.
- Build: make the change, run only the tests for what you touched, and push. No full local test suite;
  CI runs the integration suite. List the targeted commands and results in the report.

## 4. Finish

For an accumulating batch, skip this ordinary finish sequence: tick actual work as it lands, keep the PR draft
without `## Acceptance`, and use the batch seal procedure only when the person explicitly says **seal**.

For all other PRs, before ticking the **last** outcome:

1. Finish all tasks; state each known gap and what happens to it.
2. Add `## Acceptance` before `## Automation`: one to ten plain bullets (not checkboxes) saying what now holds,
   specific to this change, each one line of 20 to 300 bytes with the same content rules as Implementation.
3. Push the final implementation head; do not merge the base merely to satisfy an up-to-date requirement.
4. Check the final body and pinned OpenSpec validation: `delivery check-body --body-file .artifacts/pr-body.md --final`.
   Fix every refusal before the last tick; `delivery check-body --pr <number> --final` checks the remote PR head,
   not local unpublished edits.

Under recorded approval, follow this order instead of steps 3 and 4. Each step finishes before the next; the
branch already exists on GitHub, and no PR does until step 6.

1. Compare the plan files and the body's Proposal and Implementation with the approved revision. Only `[ ]` to
   `[x]` ticks may differ; any other difference waits for a new approval, and no PR is opened.
2. Run `delivery check-body --body-file .artifacts/pr-body.md --final` and fix every refusal.
3. Tick the last outcome in `.artifacts/pr-body.md`.
4. `git pull`, then push the final implementation head. A pull that moves the head returns you to step 1.
5. Check that the pushed head is the one compared in step 1.
6. Open one non-draft PR to the default branch with every outcome ticked, through the agent host's finished-PR
   route or `gh pr create --body-file .artifacts/pr-body.md`, then report it as in section 5.

Only the readiness and draft-waiting sentences below are draft-only; finalization, pulling before pushing again
and repairing a red check apply to the finished PR too.

On the draft route, tick the last outcome and report as soon as the work is pushed. CI and the review start together; do not
wait for green CI before reporting or starting review. The bot keeps its existing behavior: it verifies the
completed draft snapshot and marks ready, then commits `docs(openspec): finalize <change-id>`, which archives the
change in the branch; it leaves the description as written. Agents never mark a pull request ready. On either route, always `git pull` before
pushing again; never revert a finalization commit, push fixes on top. On a draft, while outcomes or OpenSpec tasks are
open, the **Promote or finalize the delivery** check stays green with `PR stays draft: N of M outcomes are open`
in its summary; that is waiting, not a failure. Missing required draft planning files also wait green with their paths,
without promotion or writes, even if PR outcomes were prematurely checked. Finish and publish the complete plan; never
fake completion or synthesize metadata in CI. A red check names the reason and one line saying what to repair: fix it
and push. A fully ticked draft can still be waiting for named planning files or refused for an actual error; read that line.
The required check follows finalization and retires a proven replaced event with a superseded notice, not certification
of its replacement. A still-current ready head without valid archived artifacts remains blocked.
Details: `docs/delivery-status.md` in MyWorkflows.

A PR that links no change follows the same flow with the Automation section left out: the bot marks it ready
when every outcome is ticked and the body is valid, and there is nothing to finalize. The opted-in small-change
batch also waits for its explicit seal and valid Acceptance. No review-approval dispatch is needed.

## 5. CI and handoff

1. **Build:** make the change, run only the tests for what you touched, and push. No full local test suite.
2. **Report immediately after pushing** (under recorded approval, after opening the finished PR): CI and the review start together. Do not wait for CI or bot completion
   to hand off. Read `delivery base-health --repo owner/name` once before the final push and include that exact default-head
   snapshot (passing/failing/pending/missing/unknown and run links) in the report; do not poll. A green PR is not proof of green main.
   Include worktree path, branch, exact commit, change, PR, behavior, known gaps, targeted commands and results,
   and one command the maintainer can run. Plan handoff, as a draft PR or a recorded approval, still stops for approval.
3. **One combined fix round:** collect CI failures and review findings together, fix the blocking items in the
   same PR, run only the relevant tests and push once. Do not weaken tests or checks. Keep one concern per PR.
4. **Approval and readiness:** lime Approved means covered head-bound code-review approval while readiness conditions remain unmet, even with pending/failing CI.
   Green Ready is the single end state: complete non-draft delivery and successful required checks on the current head, with or without review.
   Covered Approved becomes Ready when those conditions hold. Unresolved changes requested or explicit rework vetoes both until a later approval; active Review takes precedence and survives pushes. An initial Build is not a review request.
   A required rerun/failure drops Ready to Approved if still covered, otherwise Build. Required checks independently block merge.

A repository that adopts the [shared CI planner](../../docs/ci-planner.md) tests only what a pull request reaches, so
CI cost follows the change:

- **Check a lane by hand, do not dispatch the full suite.** To confirm one lane (a platform, a single suite), run that
  lane's check yourself or use the repository's manual lane workflow with its lane and files inputs. A full dispatch
  is for the nightly and for a human's decision; an agent never dispatches one to see if it is green.
- **A fix run is narrow on purpose.** After a failed run the next run repeats the failed tests, what the fix reaches
  and the smoke set; the nightly full run catches the rest. Do not push empty commits or reruns to widen it.

Reviewers inspect the exact pushed commit, run only relevant tests and state what was checked. Mark every
finding **BLOCKING** or **FOLLOW-UP**. Only blocking findings cause another round; follow-ups are recorded for
separate work, not bundled into this PR. The second review covers only the fix (delta review), not the entire
change again. After two rounds the person decides; do not start a third automated review/fix round.

Do not watch CI in the foreground or delay a pushed report for it. Report current CI state honestly (including
pending or failed) so CI and review can run together. Agents never mark ready, arm auto-merge or merge without
the explicit permission described below.

### Final agent review labels

CI and Delivery do not run label jobs. Review and closure labels are enabled by default in repositories with the
separate advisory caller. Report missing definitions with `delivery labels --repo owner/name`; use `--apply`
only with separate named-repository authorization.
The calling repository's `DELIVERY_LABELS_ENABLED=false` opts out of all automatic label writers (case-insensitive, without whitespace
trimming). Unset, empty, `true` and any other value remain enabled. Do not create or change review labels when opted out.
`labels/base.json` publishes version 1 with four permanently stable role keys, editable names and `previousNames` arrays:

| Key | Name | Color | Previous names |
| --- | --- | --- | --- |
| `under-review` | review | `840479` | Review, 🤖 Review, 🤖 Under review |
| `review-approved` | approved | `7a9a01` | Approved, 🤖 Approved |
| `merge-ready` | ready | `1a7f37` | none |
| `review-changes-needed` | build | `9a6700` | Build, 🤖 Build, 🤖 Rework, 🤖 Changes needed |

Each has an empty description. Names are lowercase plain text; capitalised names stay previous names ahead of
the older names beginning with U+1F916 and one ordinary space, with no variation selector. Valid names can omit the robot prefix. Never identify a role from a display name. MyWorkflows' GitHub
Labels page is the reference, tied to each key by its source GitHub id/node id. Valid UI edits are published
through a protected manifest-update bot PR which the person merges, then consumers can pick it up with separately authorized manual sync.
Created/unmanaged labels are not adopted; a deleted reference warns, never deletes consumers or silently rebinds identities.
A newly declared unbound role is created by sync only when absent; only the configured delivery App's signed
creation event may publish its source identity through a guarded manifest PR, not coincidental same-name adoption.
`delivery labels-reference` reports missed-event reconciliation; explicit `--apply` publishes only a topic branch/PR.
Do not run it or any live label apply/prune without separate named-repository authorization.

- At each review operation fetch one consistent manifest snapshot from the configured source (default
  `timurproko/MyWorkflows`) with `GET /repos/{source}/contents/labels/base.json` and
  `Accept: application/vnd.github.raw+json`. Omitting `ref` resolves the default branch; explicitly discovering
  `default_branch` then fetching that ref is equivalent. Validate version 1, all three stable keys, names and
  `previousNames` arrays; tolerate extra reference metadata. Never treat source ids as consumer label ids.
- A runner MAY use built-in initial names plus legacy aliases on read/validation failure **if it warns**;
  never fall back silently. Crew uses one contents request without `ref`, with a two-second timeout.
  Fallback cannot discover future UI names and may leave them untouched until manifest access recovers;
  it is not successful synchronization and is not a fallback for MyWorkflows' sync/reconciliation scripts.
- Use the runner's signed-in credential, not the delivery App private key, and ordinary PR label operations.
  At review start, add current `under-review` and clear both verdict keys' current/historical assignments
  before launching the reviewer, even on a draft or pending-CI PR. Resolve the implementation PR, not a Plan report.
- Build means building or fixing, including the combined CI/review fix round. Review means a review in progress.
  On `APPROVE`, add current `review-approved` for covered head-bound review approval even while CI is pending.
  The advisory readiness evaluator captures the fresh Approved webhook's immutable head SHA, or native review
  commit_id, and uses `merge-ready` only with complete non-draft delivery and successful required checks.
  Ready needs no approval: an uncovered finished head can qualify with green CI unless active Review or unresolved changes-needed/explicit rework vetoes it. Drafts, open outcomes or unsatisfied GitHub readiness never grant Ready.
  For protected repositories, GitHub's exact-head GraphQL mergeability/state owns required-check satisfaction: MERGEABLE plus CLEAN/HAS_HOOKS qualifies, UNSTABLE only when every nonpassing check is non-required and positively proven to be our own advisory check. BLOCKED/BEHIND/DIRTY/DRAFT do not qualify; lazy UNKNOWN gets short bounded retries. Do not select protected required check attempts independently. Actual effective/classic discovery distinguishes this path from positively zero required contexts; desired settings are not evidence. With positively established zero required contexts, latest head checks instead must be completed success or skipped, latest legacy statuses must succeed, and at least one latest success must be verified as a non-evaluator GitHub Actions workflow check. Verify repository/head, run/current attempt, successful job, exact check URL/id, suite, Actions App and workflow path/reusable references; the executing run and graphs containing shared delivery/review-label evaluators cannot supply that witness. Unknown producer evidence, empty, skipped-only, status-only and evaluator-only evidence never grants Ready. Successful reruns supersede old failures; pending reruns supersede success. Only the currently executing evaluator's own advisory check is excluded after run/attempt/workflow/job/check URL/suite/head/App provenance agrees. Every other advisory check remains a gate; failure/cancelled/timed_out/action_required/neutral/pending still block. Protected satisfaction follows GitHub, not our own per-check attempt policy; unknown protection is never zero.
  Forbidden readiness evidence GETs/read-only GraphQL produce an exact-request readiness-unavailable notice and successful advisory result, never Ready certification. Refused/rate-limited notices retain sanitized method/path, explicit credential role and allowlisted rate-limit/retry/request-id headers, never tokens/bodies/subprocess exceptions. Secondary limits get bounded same-credential backoff honoring Retry-After; ordinary permission refusals/primary exhaustion are not blindly retried. Write retries require fresh snapshot/winner/closure proof; comment retries reread durable source keys to avoid duplicates. Stale Ready is cleared with cleanup-only App PR-identity/label-definition/assignment reads and writes, preserving another stage or adding conservative Build before removing sole Ready, not write-token certification fallback; failed cleanup or App writes still fail. Unknown protection remains unknown, even on private free-plan repositories. Expanded callers supply the read-only Checks/Actions/Statuses evidence absent from legacy delivery token ceilings; do not widen those ceilings or reinstall the App to silence the notice.
  Outstanding changes requested or explicit rework blocks both Approved and Ready until a later authorized approval; comments do not resolve it. External Build after a Review, Approved or Ready lifecycle starts a new rework obligation; initial Build and own generated stage churn do not. Active Review survives pushes until a later verdict or explicit abandonment. Native requests still require that reviewer's resolution or dismissal; another reviewer's approval does not clear them.
  Clear current/historical review-in-progress and opposite-verdict assignments. On
  `CHANGES NEEDED` for blocking findings, clear competing roles and add current `review-changes-needed` (Build).
  FOLLOW-UP findings alone do not trigger another round.
  Verdicts are mutually exclusive; preserve unrelated labels.
- On failed launch/report, stop, finish, observed death or abandonment, clear current/historical in-progress
  assignments without inventing a verdict. Make retries idempotent and report permission/API failures.
  Confirm access and absence before treating a remove-label 404 as success. Never replace the whole label set.
- Finish prior review-owner cleanup before launching a replacement reviewer. Open-PR stage switches add the new label before removing old stages; temporary overlap is safer than an empty interval. Use one owner per PR or retain the label until that owner's last
  local reviewer ends; plain labels cannot coordinate independent overlapping controllers.
- All four labels are advisory, never required checks or merge gates; absence is not approval. A retained
  verdict does not guarantee later commits were reviewed. Closed/merged cleanup removes all four managed roles'
  current/historical assignments, including Approved and Ready aliases. No verdict is added;
  unrelated labels remain untouched. Reopening never restores old approval/assignments;
  fresh complete delivery and successful checks may compute unreviewed Ready.
  Retain crew PR #7's lifecycle limits: no lease, heartbeat, timed crash expiry or automatic historical sweep. A lost runner
  may leave an open PR labeled until recovery or a person clears it. Crew integration is separate work in crew.
- Consumer sync renames an existing previous-name definition with PATCH `new_name`, preserving assignments.
  GitHub names are case-insensitively unique: `Review` and `review` resolve to one identity, never an old-plus-new
  conflict. Explicit same-role case aliases still trigger an exact-spelling rename; do not fold away that comparison.
  When genuinely distinct old and new definitions both exist, keep the new definition, retain/report the old one
  and never delete automatically.
  Reference snapshot/pending-PR guards prevent ordinary sync from overwriting unmerged UI drift; GitHub has no
  atomic read/PATCH guard. Initial exact-snapshot reversion before its event is observed remains a bootstrap race.
- Definition sync is manual. Callers tracking `main` skip forwarded CI events without a caller edit; pinned callers
  align the workflow reference and matching `tools_ref`. Existing App Pull requests write suffices; no added Issues grant is needed.
  Missing rights warn independently of promotion/finalization or required checks. Manual dry runs stay read-only.
  Optional default pruning excludes managed current/historical names and needs separate explicit consent.
  Implementation approval never authorizes variables, permissions, pruning or live label writes.

The separate reusable `.github/workflows/review-labels.yml` advisory `review-label-reconciliation` job enforces open-PR exclusivity, whoever adds a managed
current/historical name, bot or person. It reads fresh assignments and ranks each exact assigned name by its latest
`labeled` event's `created_at` timestamp; event-id ordering breaks ties between equal timestamps independently of job execution order.
Ignore `unlabeled` events entirely when choosing the survivor. One assigned name missing an addition is oldest;
two or more missing additions fail closed with a warning and no writes. Do not borrow another alias's history. A separate deletion-safety guard defers when assigned Review/Build lacks a valid exact-name addition or its latest visible action is removal. Readiness also defers without certifying Ready, retaining that veto until assignments/history reconcile; nonempty older history from another role or alias and older native approval cannot date the missing current assignment. Same-second first native approval plus Build fails closed independently of unrelated endpoint IDs.
Its exclusivity subroutine only removes conflicting managed assignments, never adds/restores labels or changes unrelated labels.
The separate readiness subroutine keeps App-authored head-bound approval records, verifies actual effective
required checks with App pins and complete delivery, and selects lime Approved while waiting or green Ready on success, whether reviewed or not. New pushes
withdraw Ready without an empty-stage interval; only narrow proven delivery-App descendants may retain approval, not human test-only fixes.
Without an active review/rework veto, an uncovered push with pending CI shows Build, then becomes Ready once delivery/checks qualify. A covered allowed descendant shows Approved while pending, then Ready.
Ready cannot see unpushed local work or dirty files. A skipped non-required job counts as passed for GitHub; repositories should make must-run package tests required and detect unexpected skips in their gate. Ready alone implies no review: only Approved denotes covered approval when shown, and later commits may invalidate it. See the Ready guarantees table in `docs/ready-label-rollout.md`.
A naked historic Approved label cannot be backfilled into a head-bound approval. A competing event seeing a fresh uncaptured external Approved assignment defers conflicting writes without inferring a head; only the exact immutable webhook/native review can create coverage. A proven later push still invalidates uncovered approval. Active Review precedes older unresolved-request display while the request continues to veto Approved/Ready. App restoration coverage requires the exact linked archive-to-active blob/mode transformation, acceptance removal, canonical specs reset to the actual merge-base, App identity and clean-merge proof, never merely a bot subject. Ready hides the review distinction: inspect the App approval comment/native review history and current coverage; unreviewed Ready creates no approval record.
Closed/merged PRs use the shared all-role closure cleanup, including late additions after close. The existing opt-out applies before token minting or API reads.
The sole live-state assignment writer runs one job per PR at a time with `queue: max` and `cancel-in-progress: false`: normal bursts drain without pending-job replacement, and every writer reads current state even after reverse discovery order. Immutable approval/push capture precedes the writer in its own multi-pending group; fresh snapshots retry at most three times rather than silently consuming the final changed snapshot. The separate caller handles evidence capture and closure; Delivery has no label jobs. Only the proven current evaluator check is excluded from the zero-context fallback. Pending advisory work can delay Ready under the existing rules, and GitHub caps each group at 100 pending jobs. No fixed latency SLA is claimed. History delays/API failures, overflow or explicit cancellation, and the non-atomic read/DELETE race remain limits, not a cross-controller lock or timed recovery guarantee.
Own open-PR label writes from configured App 4942462 and Bot login openspec-ci[bot] fail immediate job-level guards before discovery, runners or the concurrency group, including for installed callers. Adding Ready produces skipped advisory entries, not a new pending/queued reconciliation check; otherwise-complete checks stay settled. Editable label names are not hard-coded. People/other bots and closed-PR late additions still run; unknown App identities take the conservative normal path. No new variable, scope or setting is needed. The minimal caller retains PR lifecycle/body/draft/head, submitted/dismissed reviews and people/other-bot label changes. Remove workflow_run, check_run, check_suite and status from existing label callers; CI-only changes do not wake the evaluator. See the rollout guide for the caller edits; no external repository is edited.
Adopt the separate `templates/review-labels-caller.yml` as `.github/workflows/review-labels.yml`,
forwarding review, push/body/draft and PR label events; keep both label actions out of delivery and test triggers.
The separate caller evaluates complete delivery and GitHub readiness without approving unreviewed commits.
CI completion alone never refreshes Ready. Repositories without the label caller do not capture push evidence or
clean up assignments on closure, and cannot bind old labels to an approval head. A skipped required job can
satisfy GitHub protection and overwrite a failed gate: label runs must never call delivery/test workflows, even
behind a job-level skip. Only distinct non-required advisory discovery/reconciliation checks are published; the reconciliation check
remains `review-labels / Reconcile managed review labels (advisory)`. Public repositories also authorize the new caller path in their Actions-policy allowlist;
no policy change or apply is automatic. See `docs/delivery-labels.md` for exact caller files and named-repository
consent requirements. The earlier xrbuild CI label subscription was repaired separately; never reintroduce it.

Closure cleanup and late-addition recovery require the separate label caller above.
Optional manual dispatch uses `templates/review-label-sweep-caller.yml` as `.github/workflows/review-label-sweep.yml`,
with `apply: false` by default. Only separately authorized `apply: true` removes all managed roles, including Approved aliases.
Never dispatch a sweep as part of implementation. Historical recovery is manual-only: `delivery labels-sweep --repo owner/name` reports managed current/historical
assignments on closed/merged PRs, read-only by default. Inspect a fresh report and obtain separate named-repository
authorization before `delivery labels-sweep --repo owner/name --apply`; never run it automatically or as part of
implementation. It uses the signed-in credential, paginates PRs/assignments, checks current closure before each
removal, skips open/reopened PRs and preserves unrelated labels and definitions. Local apply honors the environment
`DELIVERY_LABELS_ENABLED=false`; read-only report mode remains available. Failures are not confirmed absence;
earlier removals may already have completed. The final state-read/DELETE race is not atomic.

The lowercase release hold is lifted: herdr-app PR 150 (`stage-labels-any-case`) is merged, and the coordinator
confirms the person's Herdr update includes it. The dependency is satisfied; delivery automation owns readiness.
Order: Herdr update, lowercase manifest merge,
then the bot's MyWorkflows `chore/reference-labels-*` follow-up PR updating observed reference snapshots.
The maintainer merges that follow-up; a pending reference PR can defer remaining source renames to a later sync.
Do not run a live migration. Crew's manifest path compares exact names plus aliases; its current robot-only
fallback does not fully recognize capitalised/lowercase assignments. The separate `crew-review-label-fallback`
follow-up owns that manifest-outage gap; do not silently claim fallback covers the rename.

The lime recolour historically required reference PR #55 before semantics PR #56, retaining accepted source observations/Ready identity, then the lime-observation bot PR. The 2026-12-04 audit found source palette and reference snapshots aligned; do not repeat that migration. Reversing the order leaves guarded source drift (and may republish blue as desired metadata); never bypass guards or blindly merge a regenerated blue palette. Consumers with old colours can sync definitions with separate named-repository authorization.

See `docs/delivery-labels.md` in MyWorkflows for the complete manifest/API, transition and recovery contract.

## 6. Merge

The maintainer merges, or arms auto-merge except for repository policy/catalog changes. An agent merges only when the maintainer explicitly asks, in the
current conversation, to merge one identified PR. That request is one-shot: it is not remembered, and green CI
or an earlier approval is not a request.

Before merge preparation, read `delivery base-health --repo owner/name` once and report any failing, pending, missing or
unknown default-head test evidence to the maintainer. This is advisory, not a new required check or permission to bypass
protection. Two green PRs can break main together without strict checks; default-branch push CI is the fallback, not a
pre-merge guarantee. Existing delivery summaries may report unknown if caller read permissions are insufficient.

`delivery fast-merge --repo owner/name` reports effective/classic protection drift and exact strict-bit proposals, read-only.
It has no apply mode. Never change settings without explicit consent naming each repository and exact change. A strict
rule is a configuration blocker, not a reason to update a clean ready branch. Independent base advancement must preserve
ready heads, finalized metadata and existing checks; only actual conflicts or invalidated spec state justify repair.
Do not add overlap-driven reruns or merge the base just to refresh provenance. Unknown ancestry/spec evidence blocks/defer,
never silently authorizes branch rewrites. Adopters tracking main receive shared logic on their next event; settings stay
separately managed. Pinned adopters update the reusable workflow reference and matching tools_ref together.

Immediately before merging, re-read the PR and require: open, not draft, into the default branch, mergeable,
every required check successful on the current head, and that head finalized if it links a change. For a PR
changing `.delivery/repo.json` or its skill catalog (including removals/renames), serialize maintainer merges and
verify the repository's **Allow auto-merge** setting is off. The repository must already forward
`auto_merge_enabled` and `auto_merge_disabled` via the updated Delivery caller. Run `delivery check-body --pr <number> --final` immediately before the merge; it validates
GitHub's prospective tree with that exact head and the live target as parents. An older green check is not enough.
If the head, target or merge evidence moves or is unavailable, stop and recheck with fresh authorization rather than
merging against stale evidence. The read and merge are not atomic on non-strict GitHub protection; do not allow
another merge or target update to run concurrently with this policy merge. Then:

```bash
gh pr merge <pr> --squash --match-head-commit <exact-head-sha>
```

No `--admin`, no `--auto`, no waiting or retrying later. If anything is not satisfied, report the blocker and
stop; a new attempt needs a new request.

## 7. After the merge

- The bot deletes the branch of a merged PR, and of a PR closed without merging. To continue closed work, use
  "Restore branch" on the PR page before reopening it.
- Verify the PR merged and, for a linked change, that its archive and synced specs are on the default branch.
  Never edit a merged PR's body.
- In an A1 session still attached to the merged task, run `a1 worktree complete`: it returns the session to the
  primary checkout and then runs the repository's cleanup, so never clean the attached checkout yourself. Stay
  attached until then; `a1 worktree detach` is only for switching tasks or an explicit request.
- A worktree an agent host created under recorded plan approval stays with that host: do not run `delivery finish`
  or `cleanup --apply` on it, and ignore any output advising to remove it while the task is active. The host
  removes it after the merge. When such a checkout sits among Delivery-owned ones, finish the Delivery-owned
  tasks one by one with `delivery finish <worktree>` or `delivery cleanup --apply --path <worktree>`, never a bulk
  `delivery cleanup --apply`, which can include the host's clean merged checkout.
- Otherwise leave the worktree first, then from the primary checkout run `delivery finish <worktree>` for the
  one task that merged, naming it by path, by its folder under `.worktrees/` or by its branch. To sweep every
  merged task, run `delivery cleanup` to see what would be removed and `delivery cleanup --apply` to remove it.
- `delivery cleanup` also maintains the repository: it deletes a local branch whose upstream is gone only when
  its pull request keeps every commit, fast-forwards a clean primary checkout on the default branch, destroys
  idle pool slots beyond the machine's warm reserve with treehouse's safe single-slot destroy, prunes verified
  stale registrations and removes an empty `.worktrees/`. It never pushes. `--path <worktree>` limits it to one
  task and leaves every other branch, slot and the default untouched. Its first line summarizes the run; the
  **Left alone** list names every kept item with its reason. Report those reasons; never work around them.
  `--json` prints one version 1 object; exit 0 is complete, 1 deferred, failed or partial, 2 a usage error.
  A busy slot is deferred and listed in `delivery pending` with observed PIDs and names, not command lines.
  Once the holders exit, rerun ordinary `delivery cleanup --apply` (with the same `--path` for one task).
  The journal does not retry in the background. Never automatically fall back to `finish`.
- Both remove a worktree and its local branch only when its PR merged and the checkout holds nothing else.
  They keep anything with uncommitted or untracked files, unmerged commits, a `.artifacts/KEEP` marker or a
  separate Git repository inside it, and say why. Never delete a kept worktree by hand; report the reason
  instead. Put a `.artifacts/KEEP` file in a worktree whose ignored files must survive.
- A pool slot is returned to its pool, not deleted: its `.artifacts/` is cleared and the next task reuses the
  folder. Never return, prune or destroy a slot with treehouse yourself, and never switch pooled worktrees on
  or off (`delivery pool on|off`) or change the warm reserve (`delivery pool --keep-idle`); that choice is the
  maintainer's. A pooled machine uses only the pool: `delivery start` refuses when treehouse fails, and
  refuses to continue a `.worktrees/` checkout; finish that one where it is.
- `delivery finish <worktree> --force` removes a kept worktree with its uncommitted, untracked and ignored
  files, also past the keep marker. It never discards commits: a branch whose commits are not merged stays.
  A lock, a separate Git repository inside the worktree and the worktree the command runs in are never forced.
  Use `--force` only when the maintainer explicitly asks, in the current conversation, to discard one
  identified worktree. Like a merge request, that is one-shot and is not remembered.

## Always

- No AI attribution, for every agent (Claude, Copilot, Cursor, Codex and any other): commit as the maintainer's
  configured Git identity, never as the agent. No `Co-Authored-By` trailer naming a model, agent or vendor, and
  no "Generated with" line, in commits, PR titles or PR bodies. A squash merge copies every branch author into
  the merged commit, so one agent-authored commit puts the agent in the repository's contributors permanently.
  The `Delivery check` fails with `agent-attribution` when it finds one: rewrite those commits under the
  maintainer's identity without the trailer and push with `--force-with-lease`. This is the one case where
  rewriting pushed history is allowed, and never after the bot's finalization commit without pulling it first.
- A command for the maintainer to run is exactly one Git Bash line in one fenced block, starting with
  `cd <absolute path> && ...`, with forward-slash paths.
- Protect uncommitted and unpublished work, other tasks' worktrees and the primary checkout. Respect locks
  and reported blockers.
