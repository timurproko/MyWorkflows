# MyWorkflows

One implementation of the agent change-delivery workflow, shared by every repository that adopts it.
A repository keeps its code and specs; the workflow lives here and is updated here.

The shared skill's [Live folders](skills/change-delivery/SKILL.md#live-folders) section narrowly exempts an
explicitly requested local folder from normal delivery while its request-owned marker is valid. It works in any
repository, is not a repository-defined rule, and is shared by workers whose briefs name that folder as live.
See [live-folder commands, expiry and coordinator briefs](docs/delivery-live.md); all other work uses the flow below.

## The workflow

1. A draft is never required: by default the first pull request is the finished, ready one. Where the repository selects
   `planning.review: "draft-pr"`, or the maintainer asks for a draft, an agent opens a **draft** pull request whose body has `## Proposal`, `## Implementation` (checkboxes),
   later `## Acceptance`, and an `## Automation` block linking the OpenSpec change. A description Infinitary
   publishes as a story may carry these sections as written above its own, or escaped after them; see the skill's
   body rules.
   Recorded plan approval, the default, skips the draft. For work without a real choice (what the maintainer
   asked for, and repairs or follow-ups of it), the maintainer's request (or the agent host's task for it) is the
   recorded approval: the plan is still written and checked, says so, and the build goes on without stopping. A plan
   that holds a real choice, such as a new look, a new feature or a choice between options, is approved in the agent
   host before code. Only the branch is pushed until the work is done, and the first pull request is the finished one.
2. The agent ticks each Implementation checkbox as that outcome is written and pushed (under recorded plan
   approval, in the local body until the finished pull request is opened).
3. On the draft route, when every checkbox is ticked and the body is valid, the delivery bot marks the PR ready for
   review; a finished non-draft pull request is finalized as it is.
4. The bot finalizes the linked OpenSpec change in the PR branch (sync specs, archive with an acceptance record).
   The branch is the record: the bot never edits the PR description.
5. The agent reports as soon as the work is pushed; CI runs on the pull request. Complete non-draft delivery with successful
   required checks on the head is ready to merge, with or without review. The maintainer merges, or arms auto-merge except on repository policy PRs.
6. After a merge, the bot deletes the merged branch and preserves ready heads unless conflict/spec-state repair is necessary.

Agents never mark a PR ready and never arm auto-merge. An agent merges one PR only on an explicit request
for that PR, and only with green CI on its current head. Promotion remains automatic on completed outcomes;
no approval dispatch is needed. Before adopting [repository policy](docs/delivery-repo-rules.md), update the delivery
caller to forward auto-merge enable and disable events to the required check.

A draft that stays a draft for an expected reason (for example `PR stays draft: 3 of 6 outcomes are open`) leaves
the **Promote or finalize the delivery** check green with that notice in the job summary. Incomplete required draft planning files also wait green with their missing paths and no writes. A refusal someone
must repair stays red with one line saying what to do. Publish scaffold metadata, proposal, design, tasks and required
deltas together: preflight and promotion now enforce the archive's complete-file contract, including `.openspec.yaml`.
The required check follows finalization, pins one exact snapshot and retires a proven obsolete event without certifying
its replacement. An edit that cannot change promotion or finalization, such as a new title, runs the required check
alone. Current invalid ready heads remain blocked; see [docs/delivery-status.md](docs/delivery-status.md).

Keep one concern per pull request. Run only tests for what changed, not the full local suite, then push and report.
One fix round combines CI failures and blocking review findings. Reviewers mark every finding BLOCKING or FOLLOW-UP;
only blocking findings cause another round, the second review covers only the fix, and after two rounds the person decides.
The shared skill contains the complete loop.

## Ready pull-request refresh

After a merge, the shared job checks ready same-repository PRs against the delivery target. Independent base
advances preserve the exact head, acceptance metadata and existing checks: no update-branch, merge/rebase, provenance-only
commit or CI dispatch. Strict live protection is reported as configuration drift, not permission to refresh every head.
Unknown mergeability is deferred; unavailable/malformed evidence never authorizes a write. Real conflicts require manual
resolution when GitHub cannot merge them. Any update remains bound to the observed head SHA. Drafts, closed PRs and forks are excluded.

Linked OpenSpec deliveries use one semantic baseline classifier in the sweep, finalizer and Delivery check. The recorded
`specBaseSha` is historical provenance, not required to equal today's base. Ancestry, exact-head/content digests and path
scope remain checked. Only changes to affected canonical spec inputs, schema/configuration or the change's own paths
invalidate finalization; unrelated capabilities do not. Where affected inputs changed, trusted pinned-tool replay can
prove the same finalized output without rewriting metadata. A head also stays as it is when Git merges each affected
spec with the target (from their merge base) without a conflict, into the bytes the replay writes: the pull request
merges without the target merged into it. Only a real conflict, or a clean merge giving other bytes, merges the target
in and re-finalizes. An active head's first finalization follows the same rule: when the target changed an affected
spec, the bot finalizes the head at the merge base, classifies that commit, and pushes it as it is when it passes; it
merges the target in and finalizes on it only when it does not. Necessary re-finalization retains scoped commits and lease checks and correctly starts fresh CI. Corrupt/unknown history, tree/API failures and failed replay block rather than
silently blessing the head. Ordinary code conflicts are detected without committing a base merge. Developer edits to a
new head still receive normal re-finalization.
Dependabot-authored PRs are also excluded: Dependabot owns rebasing its branches. This is an author policy,
not a title filter; other bot-authored PRs remain eligible.
Recognized update permission refusals (including workflow changes the App cannot write) are skipped with a warning
naming the repository, PR and GitHub reason; independent PRs are still refreshed. Unknown errors, rate limits,
invalid credentials and denied reads remain failures. The App's permissions are not expanded and no fallback
token is used. Consumers tracking the shared workflow and tooling at `main` receive this behavior without caller
edits after merge.

## Shared CI planner

Repositories that opt in give a pull request a short first run, only its changed tests, the tests that directly cover its
changed files and quick repository-wide checks, and test everything at night: `actions/ci-plan`,
`actions/ci-required`, `actions/ci-record`, `actions/ci-footprints` and the reusable `nightly-triage.yml`, configured by `.delivery/ci.json`.
See [docs/ci-planner.md](docs/ci-planner.md), including the opt-in failed-file retry against the current default
branch without updating the pull request branch. `actions/runner-recovery` reruns a completed run only when GitHub
never gave its failed jobs a hosted runner; the nightly triage calls it before it proposes a fix
([Runner recovery](docs/ci-planner.md#runner-recovery)). The reusable `nightly-gate.yml` runs the nightly full run in
the first of several scheduled tries created after a set local time, once a night, because GitHub starts scheduled runs
hours late ([Nightly gate](docs/ci-planner.md#nightly-gate)).

## Holding validation until finalization

The delivery bot finalizes the OpenSpec change a pull request links by pushing a new head that holds the change's dated
archive folder, so tests run on the head before it are replaced. The CI planner holds such a run (`hold` mode). A
repository without the planner calls `actions/openspec-finalization` on its pull request event instead and defers its
validation while the change is linked and not yet finalized:

```yaml
    permissions:
      contents: read
    steps:
      - id: finalization
        if: github.event_name == 'pull_request'
        uses: timurproko/MyWorkflows/actions/openspec-finalization@main
      - if: steps.finalization.outputs.linked != 'true' || steps.finalization.outputs.finalized == 'true'
        run: npm test
```

Its outputs are `linked` (`true` when the description's Automation block links a change), `change` (its name, empty
when nothing is linked) and `finalized` (`true` when the event head's tree holds the change's dated archive folder).
The rule is the Delivery check's: the event's description only names the change, and the head's tree says whether it
is finalized. An older description's `archive`, `acceptanceManifest` and `finalizedHead` entries are read as the link
alone, and a code-only commit after finalization still counts as finalized. A malformed Automation block, a head that
holds both the active change and its archive, or a failed GitHub read fails the step with a printable refusal code.
The step needs no checkout: it reads the head's tree through the GitHub API with its `token` input (by default
`github.token`, which needs `contents: read`).

## Commit addresses

Commits name people only by GitHub no-reply addresses, as author, committer and in trailers. A clone's pre-push
hook (`delivery pre-push`) and the required `Delivery check` refuse new commits that break this, naming commits
and fields but never the address. The bootstrap gives every clone that runs it the hook, and every caller of the
shared workflow gets the pull-request check. See [docs/commit-addresses.md](docs/commit-addresses.md).

## Adopting it in a repository

1. Install the delivery bot (GitHub App) on the repository. Store its App id as the Actions variable `DELIVERY_BOT_APP_ID` and its private key as the secret `DELIVERY_BOT_PRIVATE_KEY`; every repository uses these two names.
2. Copy `templates/delivery-caller.yml` to `.github/workflows/delivery.yml`, unchanged. Never add label events to delivery or test callers.
3. Name your CI gate `CI required` and run it on default-branch pushes as well as PRs. Inspect `delivery fast-merge --repo <owner/name>`
   for effective rules/classic protection, queues, required checks and exact read-only strict-bit proposals. No apply mode exists
   for this diagnostic. The default is non-strict checks, both `CI required` and `delivery / Delivery check`, squash and linear history.
   Any live protection change needs explicit approval naming the repository and exact changes; see [safe alignment](docs/protection-migration.md).
   `delivery protect --repo <owner/name>` inspects the broader desired policy; its apply flags can change more than strictness.
4. Run `delivery instructions --apply` to write `AGENTS.md` (the shared template) and `CLAUDE.md` (`@AGENTS.md`).
   Move other project guidance to `docs/` or a cataloged project skill and delete the old native instruction files.
   The optional [repository layer](docs/delivery-repo-rules.md) declares specific policy choices and a skill catalog
   without changing the managed instructions. Without it, the shared defaults apply.
5. Copy `templates/workflow-bootstrap.mjs` to `scripts/workflow-bootstrap.mjs` and run it from the package manager's
   `prepare` script (`node scripts/workflow-bootstrap.mjs`), and from a Git `pre-push` hook if the repository has
   hooks. Any agent that installs dependencies or pushes then gets the shared workflow on a machine that lacks it,
   and a current copy on one that has it. It does nothing on CI runners and never fails the command that runs it,
   except in pre-push mode: a repository with its own hooks folder runs `node scripts/workflow-bootstrap.mjs pre-push "$1" || exit 1`
   from its pre-push hook, which also refuses a push the [commit address check](docs/commit-addresses.md) refuses.
   In a clone that uses Git's own hooks folder, the bootstrap writes that pre-push hook itself.

The target branch is the repository's default branch. Only repositories that need different protection add the
optional override described below.

## Changing a shared workflow or action

A change here that needs its callers to change too, such as a new permission grant, input, secret, job or schedule,
is not finished when it merges. Every adopting repository whose caller needs the edit gets its own caller change, so
none waits for someone to ask. The public adopters, each calling `.github/workflows/delivery.yml` from here, are
`timurproko/xrbuild`, `timurproko/xrbuild.dev`, `timurproko/herdr-app`, `timurproko/crew` and `timurproko/a1`. Two private
repositories also adopt it, the private xrbuild workspace and a private configuration repository; they are not named in
this public file, so list them from the owner's account (repositories whose `.github/workflows/delivery.yml` uses this
repository) when filing.

Before the change's merge card is shown, file one follow-up per repository that needs a caller edit, and have each one
wait on this change's merge. Each names the repository, the caller file, the exact edit (the `permissions:` line, input,
secret, job or schedule) and this change as what it waits on. A caller pinned to a tag or commit also moves its reference
in the same edit. A repository whose caller needs no edit gets no follow-up. A change with no caller edit, such as new
behavior inside shared code, files none; its change story says so.

## Labels

MyWorkflows defines and assigns no labels. The Build, Review, Approved and Ready labels, their sync, sweep and reference workflows, and their caller templates were removed. CI and Delivery never write labels, no repository needs a label caller, and delivery callers never subscribe to label events.

## Local setup, once per machine

```bash
git clone https://github.com/timurproko/MyWorkflows.git ~/.workflow && node ~/.workflow/bin/delivery.mjs install
```

Every agent and command on the machine reads the workflow from that one managed copy, `~/.workflow`.
`delivery install` links its skills into `~/.claude/skills` and `~/.agents/skills` and puts its `delivery` command on
the path, turns Claude Code commit and pull-request attribution off in `~/.claude/settings.json`, and registers
the worktree guard there as a hook (see below). The copy refreshes from its own upstream at most once an hour whenever
`delivery` runs, and `delivery update` does it immediately, so nobody pulls by hand. A failed refresh (offline, no access
or an unsafe repository identity) is reported in one line and never blocks the calling command.

### Managed-copy safety and bootstrap rollout

`~/.workflow` is intentionally the shared tool checkout, not a consumer repository's output. Even a read-like delivery
command may fetch and hard-reset that mirror to its upstream, discarding local edits. A variable that points at a CLI
checkout is an input location, not a copy destination; choosing another production home does not fix leaked Git identity.

Git hooks export repository-local environment variables. `cwd` or `git -C` does not override `GIT_DIR`, and even a matching
`--show-toplevel` can hide foreign metadata. Every managed-copy Git child (clone, probes, fetch and reset) therefore gets
a fresh environment with repository selectors, index/object/alternate/shallow overrides, prefix/replace state and config
injection removed, including indexed `GIT_CONFIG_KEY_*`/`GIT_CONFIG_VALUE_*` and config-file overrides. SSH commands,
agent sockets, askpass and proxy settings remain available, as does normal user Git configuration discovery (for example
SSH URL rewrites in `~/.gitconfig`). The parent's environment is not mutated. Before fetch and again immediately before
reset, the canonical worktree must be the managed root and both actual Git metadata/common directory must be its own
standalone `.git` directory. Gitfiles, metadata links, foreign worktrees and common-directory redirection are refused.

After merge, existing managed installations receive the central protection on their next update. Adopters should also
copy the corrected `templates/workflow-bootstrap.mjs` into their carried bootstrap file: it sanitizes both clone and the
managed CLI child, protecting machines before download and those still running an older CLI. This template update is
separate from shared Actions workflow updates; no consumer repository is edited automatically. CI/explicit skip behavior,
non-blocking bootstrap, timeouts and stderr output remain unchanged. No home repair or pollution cleanup is performed.

Integration tests must use an isolated `HOME`/`USERPROFILE`, disposable managed and foreign repositories and local remotes.
Make only the fixture's update stamp overdue, retain staged/unstaged/untracked foreign state, and check its branch, refs,
index bytes and working files after bootstrap. Seed generated-skill caches and provide a fixture command on PATH to avoid
network downloads or machine-global command installation. Never run a destructive reproduction against the real home.

A separate clone is only for developing the workflow. `delivery install --dev` from such a clone links that clone
instead; run `delivery install` again to return to the managed copy.

| Command | Purpose |
| --- | --- |
| `delivery check-body --body-file <path> [--final]` | Check body rules, single-change scope and pinned strict OpenSpec validation before publishing a plan or completing implementation |
| `delivery live on <folder> [--for 8h]` | Enable an authorized primary-checkout live folder for 8 hours by default, at most 24; ignored local marker, no source/index/ref changes |
| `delivery live app <app> [--json]` | Resolve one app folder from accepted repo policy; read-only, does not create or renew authorization |
| `delivery live off <folder>` | Revoke the request and remove only its verified owned marker/receipt, never source |
| `delivery live status [<folder>] [--json]` | Inspect request owner, canonical scope and expiry; fresh or parallel workers need no session token or renewal |
| `delivery start <type>/<short-name>` | Start, or return to, one task's checkout and print its folder: `.worktrees/<short-name>`, or a pool slot when pooled worktrees are on |
| `delivery cleanup` | Preview repository maintenance: merged clean worktrees, stale branches with verified pull-request heads, the primary default's fast-forward, idle slots beyond the warm reserve and stale registrations; `--apply` acts, `--path` limits it to one task, `--json` prints the version 1 report ([details](docs/delivery-cleanup.md)) |
| `delivery pending` | List what cleanup has left alone across runs, with first-seen age and what needs a person |
| `delivery finish <worktree>` | Remove one task's worktree and its merged branch; `--force` also discards its uncommitted files, never unmerged commits |
| `delivery pool` | Say whether this machine uses pooled worktrees; `delivery pool on` and `delivery pool off` set it, `--keep-idle <n>` sets the warm reserve cleanup keeps (default 2) |
| `delivery guard` | Refuse, with exit code 2, a shell command that creates a worktree with Git; run by an agent's pre-command hook |

Pooled worktrees need [treehouse](https://github.com/kunchenguid/treehouse) on the machine. Installing it turns them
on; `~/.workflow/settings.local.json` (`"pooledWorktrees": false`, a file Git ignores) turns them off without uninstalling. A pooled
task works in a numbered slot that keeps its installed dependencies and build output for the next task. A machine has
one worktree solution: when pooling is on, `delivery start` refuses while treehouse is missing or broken instead of
falling back to `.worktrees/`, and refuses to continue a `.worktrees/` checkout, which is finished where it is.

A task's checkout comes only from `delivery start`, except one an agent host created under recorded plan approval. Two things hold agents to that:

- **The report.** `delivery start`, `delivery cleanup` and `delivery bootstrap` name every worktree of the
  repository that is neither under `.worktrees/` nor a pool slot (and, on a pooled machine, every `.worktrees/`
  checkout), with what to do about it. Nothing is
  moved or removed unasked. This reaches every agent, after the fact.
- **The guard.** `delivery guard` refuses a shell command that runs `git worktree add`, before it runs. It takes
  the command as its arguments, or as a hook's JSON on standard input (`tool_input.command`), prints the reason
  and exits with 2; anything it does not recognise, or cannot read, it lets through. `delivery install` and
  `delivery bootstrap` register it for Claude Code as a `PreToolUse` hook on its shell tools in
  `~/.claude/settings.json`. Any other agent that can run a command before each shell call is wired the same
  way: have that hook run `delivery guard`, hand it the command, and treat exit code 2 as a refusal. An agent
  without such a hook is covered by the report only.
| `delivery install` | Download or update the managed copy and link its skill and command |
| `delivery update` | Refresh the managed copy, install the pinned OpenSpec and regenerate skill guidance now |
| `delivery status` | Show the installed and pinned OpenSpec version of the managed copy |
| `delivery openspec <arguments>` | Run OpenSpec at the version this repository pins |
| `delivery instructions` | Diagnose managed instructions and candidate repository rules; `--apply` writes only `AGENTS.md` and `CLAUDE.md` |
| `delivery repo-rules --json` | Discover accepted [repository policy and skills](docs/delivery-repo-rules.md) from the current origin default head |
| `delivery bootstrap` | What a repository's bootstrap file runs: download if missing, update hourly, relink only what is absent, and write the clone's pre-push hook when it has none; silent when nothing changes and never fails |
| `delivery pre-push [<remote>]` | What a pre-push hook runs: refuse a push whose new commits name someone by an address that is not a GitHub no-reply address ([details](docs/commit-addresses.md)) |
| `delivery protect --repo <owner/name>` | Compare live protection with defaults or the repository's override; `--apply` installs missing protection, and existing changes also need `--allow-rule-changes` |

## The OpenSpec version

`package.json` here pins the one OpenSpec version. The delivery bot finalizes with it, `delivery openspec` runs it
locally, and a repository's CI runs it through the `actions/openspec` action
(`uses: timurproko/MyWorkflows/actions/openspec@main`), so no repository pins a version of its own. Dependabot opens a
pull request here when a newer version is published; this repository's tests run against it, and merging it updates
the shared source; main-tracking workflows receive it on their next event and machines on their next managed refresh.
Pinned workflow callers must align the workflow reference and matching tooling reference separately.

Use `delivery openspec status --change <change>` and
`delivery openspec validate <change> --type change --strict --no-interactive`. **Never validate with the bare
global command:** its version is not the shared pin. Ordinary CLI startup prints one stderr warning on a detected
global mismatch without modifying that installation; the high-frequency pre-command guard remains process-free.

A PR carrying OpenSpec work must carry **exactly one change** and link it in Automation. Before publishing a plan,
run `delivery check-body --body-file <path>`; before the last implementation tick, add `--final`. These commands
also validate untracked local plans using the pinned tool and reject multiple carried changes. `--pr <number>`
checks that remote PR's immutable snapshot instead. Unrelated active changes inherited from base do not count.
Keep requirement introductions within **500 characters**; put examples in scenarios or split behaviors. Strict
validation rejects overlong ADDED text and MODIFIED text that exceeds the limit and grows beyond existing text.
See [pinned validation and rollout](docs/openspec-validation.md) for diagnostics, limits and consumer follow-ups.

The OpenSpec skills agents use (propose, apply, explore, update) come from the same version. Each machine generates
them with OpenSpec itself into the managed copy's ignored `.generated/` folder and links them next to
`change-delivery`. Generation normalizes upstream commands to `delivery openspec` and adds the shared validation
rules. The cache includes both the package pin and a guidance revision, so wording fixes refresh even without a
version bump. Explicit `delivery update`, hourly managed refresh, bootstrap and install refresh/link generated skills.
No repository carries a copy; an existing real directory instead of a link is reported and left for its owner. The skills that archive a change or synchronize specifications by hand are withheld, because the
delivery bot does both.

## Branch and tag protection

`delivery protect --repo <owner/name>` works for any repository without an entry in this project. Its built-in
policy requires `CI required` and `delivery / Delivery check` on the actual default branch, with non-strict
checks (no requirement to be up to date with the base), pull requests, resolved review threads, squash merges only,
linear history, no deletion or force push,
and repository-admin bypass for pull requests only. The default `allow-delivery-events` Actions policy permits
`.github/workflows/delivery.yml` on exactly `pull_request_target` and `workflow_dispatch`.

With several agents working in one repository, strict checks sent every open PR back through a base merge and
full CI run after each merge. The shared builder now sets `strict_required_status_checks_policy: false`, including
for repository overrides. Required checks still gate every merge, but two changes can pass separately and break together.
Configured default-branch push CI detects integration failures after merge; it does not prevent them. Ready-PR refresh consults live active rulesets, not merely
the desired default; still-strict repositories now report drift without rewriting clean heads. A maintainer must explicitly
align their settings before GitHub permits a behind head to merge.
This changes the tool's desired policy, not live rulesets: it takes effect in each repository when protection is
next explicitly applied with consent. See [application and migration](docs/protection-migration.md).

### Read-only policy and default-head health

`delivery fast-merge --repo owner/name` reports effective/inherited rulesets, classic protection, required contexts/App pins,
queues and unknown reads. Repeat `--repo` for a named list. Strict-bit proposals name the observed ruleset/ref and exact field;
there is no mutation mode and `--apply` is rejected. No settings are automatically synchronized.

`delivery base-health --repo owner/name` reports product test gates for the **exact current default head** using push runs,
not older green commits, PR merge refs, advisory jobs or skipped gates. Its statuses are passing, failing, pending, missing
and unknown; non-passing returns nonzero. Both diagnostics read the default-branch protection declaration or built-in defaults.
The independent, non-required **Policy and default-branch health (advisory)** job publishes the same JSON in its summary and
warnings after each pull request merges to the default branch, on manual dispatch and on forwarded delivery events; it does not run on
every pull request event. It uses existing caller credentials without elevated grants: forbidden protection or
Actions reads remain visibly unknown. In particular a caller token without Actions read may not resolve health; the local
signed-in diagnostic is the fallback for a person/agent, not a write credential. No caller permission is changed automatically.

Non-strict checks allow two individually green PRs to break main together, even on disjoint paths. Default-branch push CI is
the integration fallback, not a pre-merge guarantee. A red main is not automatically a red unrelated PR, and summaries are
not guaranteed person notifications. Agents report base health at handoff/merge preparation. The read-only audit found a1
lacks per-merge develop validation (scheduled/manual checks are not equivalent); its strict-bit rollout remains blocked
pending a separate a1 change. Private protection access remains unknown. See [the audit and rollout list](docs/plans/fast-merge-no-rerun.md).
An overlapping-path rerun guard is not enabled: it has false positives, misses cross-file interactions, and adds avoidable CI.

### Optional repository override

Only a repository that differs adds `.github/protection.json` to its own default branch. The file is a JSON
array of declarations: the same shape as an entry in the former inventory, but without an `owner/name` key.
A present file replaces the whole default array; fields and arrays are not merged with defaults. Include exactly
one `default-branch` and one `workflow-events`, plus any extra branch or release-tag declarations. Omitted
`mergeMethods` means squash only; omitted `linearHistory` means false; omitted `checks` means no additional CI
checks, and the delivery check remains unless `delivery` is false. See [this repository's override](.github/protection.json)
and the [exact a1 migration file](docs/protection-migration.md).

The command reads the file from GitHub, pinned to the resolved default-branch commit, and reports the source and
commit. Local files and unmerged branches are deliberately ignored, so running from another checkout cannot
change the policy for `--repo`. Only a missing file selects defaults; malformed JSON, invalid declarations and
API errors fail closed. Supported fields are:

| Kind | Ruleset name | What it enforces |
| --- | --- | --- |
| `default-branch` | `protect-<default branch>` | No deletion or force push, pull request required, the repository's test checks plus `delivery / Delivery check`, no base-up-to-date requirement, and the repository admin may bypass for pull requests only. Options: `checks`, `mergeMethods`, `linearHistory`, `delivery: false` until the repository calls the shared workflow. |
| `branch` | `protect-<branch>` | No deletion or force push, for a branch only automation advances. Required field: `branch`. |
| `release-tags` | `protect-release-tags` | No deletion or movement of tags except by the release Apps. Options: `pattern` (default `v*`), `bypassApps` (numeric App IDs). |
| `workflow-events` | Actions policy `allow-delivery-events` | A public repository runs `pull_request_target` only where a policy allows it. Required arrays: `workflows` (paths in `.github/workflows/`) and `events`. |

### Applying safely

Report mode never writes. It exits nonzero when existing managed protection differs, displays those differences
as blocked, and asks you to add or correct the override rather than silently replacing live rules with defaults.
Merge the override before running the command again.

`--apply` alone can create missing protection and is a no-op when everything matches. Any change to an existing
managed ruleset or Actions policy requires `--apply --allow-rule-changes`; use that combination only for a
deliberate policy change, not to work around a missing override. The complete comparison, including classic
protection reads, finishes before the first write. A conflict blocks all writes without explicit consent.

With consent, an existing ruleset governing the same refs is updated in place, retaining required-check App pins.
Classic branch-protection deletion also requires consent and a fresh read confirming the matching ruleset is
active. Unmanaged rulesets and Actions policies are reported and left alone. The migration's
[ordering](docs/protection-migration.md) preserves existing protection while a1 adds its separate override.

GitHub offers rulesets on a private repository only on a paid plan. The private xrbuild workspace can run the
same delivery workflow and checks without rulesets, but they advise without blocking a merge; this command
does not bypass GitHub's plan or permission restrictions.

## Layout

- `scripts/` - the automation, imported from `timurproko/a1` and made repository-independent.
- `.github/workflows/delivery.yml` - the reusable workflow callers use: promote and finalize, delivery check,
  ready-PR refresh, merged-branch deletion.
- `skills/change-delivery/` - the one agent skill for every repository.
- `bin/delivery.mjs` - the local command.
- `templates/` - files a repository copies when it adopts the workflow.
- `test/` - `npm test`.

## Status

In use by `timurproko/a1`, `timurproko/crew`, `timurproko/herdr-app` (scaffold only; source import pending),
`timurproko/xrbuild`, its private workspace repository, and this repository itself
(`.github/workflows/self-delivery.yml`, the caller template with a local `uses` line and dispatch filename), so a change to the shared
automation is exercised by the next pull request here. Covered: promotion and
finalization, the delivery check, ready-PR refresh, merged-branch deletion, plain delivery without OpenSpec, the
shared skill, local worktree cleanup and the machine bootstrap.
A repository without OpenSpec gets the same flow: its pull requests leave out the Automation section.
Review-runner hooks in crew are separate work, not implemented here.
