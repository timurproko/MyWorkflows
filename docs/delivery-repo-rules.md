# Repository delivery rules

MyWorkflows owns the shared `AGENTS.md` template and [change-delivery skill](../skills/change-delivery/SKILL.md).
The optional `.delivery/repo.json` selects only the named policy points below. It does not replace `AGENTS.md` or
`CLAUDE.md` (`@AGENTS.md` only). `README.md`, `docs/` and cataloged skills can describe repository-specific work,
but their prose cannot change delivery rules.

## Required before opting in

A repository **must disable GitHub auto-merge before opting into repo rules**. The maintainer must verify that
**Allow auto-merge** is off under **Settings → General → Pull Requests** (`allow_auto_merge: false`) and keep it
off while the repo layer is in use. Disarming a single PR is not enough. If the setting is on or cannot be verified,
do not proceed with the opt-in. Changing the setting requires separate approval from the maintainer; delivery tooling
never changes it automatically.

## Schema version 1

| Field | Accepted values | Default when omitted |
| --- | --- | --- |
| `version` | Number `1`, required when a manifest is present | No manifest uses shared defaults |
| `live.agentCommits` | JSON boolean | `false` |
| `live.defaultFolders` | Array of repository-relative templates ending in `/{app}` | `[]` |
| `planning.review` | `"draft-pr"` or `"recorded-approval"` | `"recorded-approval"` |
| `smallChanges` | `"separate"` or `"batch"` | `"separate"` |
| `skills` | Array of lowercase, hyphen-separated slugs | `[]` |

- The only top-level keys are `version`, `live`, `planning`, `smallChanges`, and `skills`. `live`, if present, is an object
  with only `agentCommits` and `defaultFolders`; `planning`, if present, is an object with only `review`. Unknown and duplicate keys, unknown versions, wrong types, `null`,
  invalid UTF-8, and JSON beyond 16 KiB are rejected. There are no free-text or arbitrary override fields.
- Both arrays are limited to eight distinct entries (case-insensitive). A folder template has one to seven literal
  segments before the final `{app}`. Segments (including the selected app) start with a letter or digit and use at
  most 64 ASCII letters, digits, underscores or hyphens; Windows device names are not allowed. No absolute paths,
  traversal, dots, backslashes, globs or other substitutions. The result must be one exact existing app folder in
  the primary checkout. Matching does not create folders, guess aliases, follow links or enter nested Git repositories.
- Each skill slug is at most 64 characters and uses lowercase letters or digits separated by single hyphens. `"build-ui"`
  names `.delivery/skills/build-ui/SKILL.md`, a regular nonempty UTF-8 Markdown file up to 64 KiB. Only explicitly listed
  skills are discovered. A listed skill must exist; both manifest and catalog paths must have exact spelling and cannot be
  symbolic links, junctions or Git submodules. Cataloged skills extend development, build and test guidance only.

## Discovery and precedence

1. Start with the shared skill's defaults.
2. From the current repository, run `delivery repo-rules --json` to apply the **accepted** named choices. It resolves
   the repository root and `origin`'s current default-branch commit, and reports its SHA as `source.head`. If the commit
   is not available locally, fetch the default branch outside live work and retry. The command does not fetch objects
   or change refs, checkout or index. It does not use a parent repository, unmerged branch policy, or dirty file content.
3. Read relevant project guidance from an accepted catalog with `delivery repo-rules --skill <name> --at <source.head>`.
   If `origin` moved, resolve the policy again rather than mixing two snapshots. An absent manifest is not an error;
   unreadable/invalid policy or unknown identity grants no policy exception.
4. The person's **explicit instruction in the current session** wins over a repo selection (such as no commits, no
   default live folder, or a separate PR). This does not bypass shared scope, publication or required-check safeguards.

`delivery instructions` diagnoses candidate files in the local checkout. `delivery instructions --apply` refreshes only
`AGENTS.md` and `CLAUDE.md`; it leaves `.delivery` untouched. The required **Delivery check** validates changed policy and
catalog paths, including both sides of renames, against the immutable PR head **and** the prospective merge with
the live target, even for draft PRs. It uses GitHub's test merge when its parents match the observed target and
exact PR head. If that merge is stale, it fetches both refs, verifies both SHAs and uses Git to compute the merge tree
without a checkout or push. A clean merge can pass on the unchanged PR head. Conflicts, invalid policy and
unverifiable inputs cannot pass. A moving ref or temporarily missing GitHub test merge can settle within the
bounded retry window; see [how to rerun it](delivery-status.md#exact-head-required-checking).
Removing a referenced skill without removing its catalog entry fails, including when a separate PR started
referencing it after this branch forked. A proposed manifest cannot grant its own PR an exception.

Do not arm auto-merge for policy/catalog PRs. With the updated caller, enabling it reruns the same required check
on that head and refuses policy changes even if the PR API still shows it unarmed. Arming observed at either PR read
also refuses. Disarm it and use the fresh disable-event check, not a rerun of the historical enable event. Neither
event runs the promotion writer. **The enable-event check is detection only. It cannot stop or undo a
merge already in flight**, so it does not replace the repository-level prerequisite.

Serialize manual policy merges with other target updates and run `delivery check-body --pr <number> --final`
immediately before merging. It repeats the prospective-tree check instead of relying on an older green check on
the same head. GitHub's non-strict merge API does not atomically pin the target; if evidence moves, do not merge on
the old check. No protection settings are changed.

## Using the policy points

- **Live commits:** when `live.agentCommits` is true, the live agent commits its own completed files with explicit literal
  pathspecs on the current branch. Leave and report files with another person's uncommitted changes or unclear ownership.
  The person can say no commits. The live agent never pushes, switches, resets, stashes or rebases. The existing receipt,
  containment and expiry checks still apply. See [Live folders](delivery-live.md).
- **App defaults:** “We work on example-app” is enough when `delivery live app example-app --json` returns exactly one
  `matched` folder under an accepted template. Use the normal eight-hour receipt and check status before touching files;
  the resolver itself grants no standing marker and writes nothing. With no unique match or on an explicit normal-delivery
  instruction, do not infer a live scope. A marker alone never grants authorization.
- **Plan review:** with `planning.review: "recorded-approval"`, a plan that would open as a draft PR is written and
  checked the same way but opens no draft. For work without a real choice (what the maintainer asked for, and
  repairs or follow-ups of it), the maintainer's request (or the agent host's task for it) is the recorded approval:
  the builder records that in the plan and goes on without stopping. A plan that holds a real choice, such as a new
  look, a new feature or a choice between options, is approved at its exact revision in the agent host that records
  approval (such as Infinitary). A scope change that stays inside the request updates the plan and goes on; one that
  adds a real choice stops and asks. The first PR is the finished one, carrying plan, code, tests and story. The
  default is `"recorded-approval"`: a draft is never required. A repository, or the maintainer for one piece of work,
  opts into the draft-first plan with `"draft-pr"`. Hosted checks do not see the approval; the request or the host's
  record is the evidence. A small-change batch still needs a draft, so a repository whose agents cannot open one
  selects `separate`.
- **Small changes:** with `smallChanges: "batch"`, use one draft PR into the default branch on
  `chore/small-batch-<YYYYMMDD>-<n>` (UTC, positive sequence), titled `chore(delivery): batch small changes (<YYYYMMDD>-<n>)`.
  Use a single managed worktree/author at a time; each independent plan-free item gets one commit and one real checklist
  outcome. Keep Proposal and Implementation; omit Acceptance and Automation while accumulating. CI and review can run on
  every push, but a green draft-wait does not certify readiness. Ask the maintainer to seal before the batch reaches the
  shared commit/PR size limits; do not seal it yourself to keep adding items. Once the person says **seal**, check that all
  items are complete, add valid Acceptance and run final preflight. If required for plain promotion, integrate the current
  target without rewriting history, with maintainer direction. Only the bot promotes; review and required CI use the final
  head, and the maintainer merges. Evidence is re-read around mutations, not a distributed lock: if another writer or a
  partial Git/PR write is observed, stop and reconcile. Start the next batch only after closure. Big items, active OpenSpec,
  policy changes and managed instruction changes have separate PRs. Drain or close an active batch before removing opt-in.

## Rollout and exact XR Build examples

After this shared change merges, `delivery update` (or managed refresh) updates the skill and CLI. Callers tracking the
shared workflow and tooling at `main` receive the new validator on their next forwarded event; pinned callers align the
workflow ref and matching `tools_ref`. Confirm [Allow auto-merge is off](#required-before-opting-in) and land the
consumer's caller update on its default branch **before** adopting repo policy: update `.github/workflows/delivery.yml`
from `templates/delivery-caller.yml` (or add `auto_merge_enabled` and `auto_merge_disabled` to its existing
`pull_request_target.types`). Without those events, a previously green check is not woken by arming. There are no
added permissions, protection changes or new check names. For first-time setup, refresh managed instructions through
`delivery instructions --apply` and review the exact template diff; enabling `planning.review` on an adopted
repository changes no managed file and needs no refresh. Consumers without a manifest retain their normal policy; none are edited automatically.

These are the contents for **separate follow-up PRs**. They are examples, not defaults built into MyWorkflows.

`timurproko/xrbuild` — `.delivery/repo.json`:

```json
{
  "version": 1,
  "live": { "agentCommits": true },
  "planning": { "review": "recorded-approval" },
  "smallChanges": "separate"
}
```

`timurproko/.xrbuild` — `.delivery/repo.json`:

```json
{
  "version": 1,
  "live": {
    "agentCommits": true,
    "defaultFolders": ["projects/apps/{app}"]
  },
  "planning": { "review": "draft-pr" },
  "smallChanges": "batch"
}
```

Only the private workspace defaults app work under `projects/apps/<app>` to live. Both opt into own-file live
commits. Core uses the shared defaults (recorded plan approval, separate small changes); the private workspace keeps draft plans and
small-change batches. Remove or omit the corresponding policy keys to keep any shared default.
