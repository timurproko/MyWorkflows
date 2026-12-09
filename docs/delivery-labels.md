# Delivery labels

For green Ready, the approval-evidence model, exact caller YAML for every adopter and pre-adoption behavior,
see [Ready rollout](ready-label-rollout.md). Ready is complete delivery plus GitHub's protected merge-state decision, with or without review; lime Approved is covered approval while readiness conditions remain unmet. Protected CLEAN/HAS_HOOKS qualifies, advisory-only proven non-required UNSTABLE may qualify, and UNKNOWN retries; no competing protected latest-attempt selection remains. Positively zero required contexts instead require completed success/skipped latest head checks, success-only latest legacy statuses and at least one verified successful non-evaluator GitHub Actions workflow check. Empty, skipped-only, status-only and evaluator-only evidence never qualifies; only the provenance-verified running evaluator check is excluded. Unknown protection or producer evidence never grants Ready; protected required satisfaction is GitHub's decision. The same guide documents queued approval-capture deferral, push-stable Review precedence, explicit rework vetoes, add-before-remove stage continuity, exact App restoration coverage, the Ready guarantees table and full-run recomputation without a push. This page retains the definition/reference/cleanup contracts.

## Published palette and stable keys

`labels/base.json` publishes the accepted contract. Its version-1 `labels` object has these **permanently stable keys**; display names are editable data:

| Key | GitHub name | Color | Previous names |
| --- | --- | --- | --- |
| `under-review` | review | `840479` | Review, 🤖 Review, 🤖 Under review |
| `review-approved` | approved | `7a9a01` | Approved, 🤖 Approved |
| `merge-ready` | ready | `1a7f37` | none |
| `review-changes-needed` | build | `9a6700` | Build, 🤖 Build, 🤖 Rework, 🤖 Changes needed |

The table and JSON example are fixed bootstrap examples, not a second current palette: routine UI edits update only the published manifest and do not require guidance edits. Each has an empty description. Current names are lowercase plain text: capitalised names are prepended to `previousNames` ahead of the older names starting with U+1F916 and one ordinary space, without a variation selector, so consumer sync renames definitions in place with their assignments. Valid names **may omit the robot prefix**: never infer a role from spelling, colour or emoji. The reference is the managed labels on the **timurproko/MyWorkflows GitHub Labels page**, not labels with coincidentally matching names elsewhere.

Each entry has this shape (all four keys are present; during initial rollout the new role awaited its source identity):

```json
{
  "version": 1,
  "labels": {
    "under-review": {
      "name": "review",
      "color": "840479",
      "description": "",
      "previousNames": ["Review", "🤖 Review", "🤖 Under review"],
      "reference": {
        "id": 13190967182,
        "nodeId": "LA_kwDOVy9vAc8AAAADEj4vjg",
        "name": "Review",
        "color": "840479",
        "description": ""
      }
    }
  }
}
```

`previousNames` is always an array, empty when there is no history. `reference.id` and the `nodeId` node id identify the source GitHub label across renames; they are **not ids of labels in consumers**. The remaining reference fields record the last accepted source observation. The lowercase migration deliberately requests lowercase names while retaining the last accepted capitalised reference snapshots; normal default-on sync after merge aligns those source labels in place. No agent runs a live label-write command for this change.

## Reference UI edits, reconciliation and protection

The MyWorkflows-only `Reference labels` workflow uses trusted default-branch tooling for `label` events `edited`, `created`, `deleted`, plus manual dispatch. Only recorded managed identities participate:

- **Edited:** validate the event name/colour/description, retain `changes.name.from` and the prior accepted name as aliases, and reconcile live source state. A stale event retains old-name history but cannot overwrite a newer live edit. Pending PR history survives successive edits before merge. Reverting to an earlier name removes that name from its own alias list.
- **Created:** unmanaged creations are ignored; a new label is never managed just because its name matches. A manifest-declared unbound role may be created by normal sync while absent: only the configured delivery App's signed created webhook plus matching live id/node id/metadata may publish its identity. Recreating a deleted reference does not restore its GitHub identity. An unbound role without that event does not block unrelated reference edits.
- **Deleted:** unmanaged deletion is ignored; managed deletion produces a visible warning and retains the accepted manifest. It never deletes labels elsewhere, recreates a source label or silently rebinds an id. Rebinding a replacement requires an explicitly reviewed manifest edit.

Names must be nonempty, trimmed, control-character-free and at most 50 Unicode code points; colour must be six hexadecimal digits, description at most 100 code points. Duplicate source identities and case/Unicode-normalization collisions across different roles' current names/alias histories are rejected. Explicit same-role aliases support deliberate case/Unicode-only renames; an unlisted case/normalization collision is never silently adopted. Removing the robot prefix is allowed. Invalid UI edits are reported, not propagated blindly; the UI itself is not rolled back.

Valid changes create/update a dedicated `chore/reference-labels-*` topic branch and **draft bot pull request** with the delivery body's Proposal, completed data-update Implementation and Acceptance sections. No OpenSpec Automation section applies here. The existing delivery bot promotes its completed draft and runs required checks; **the person merges it**. There is no direct main push, bypass, automatic readiness by the publisher or auto-merge. Publication uses the existing repository-scoped delivery App's Contents write and Pull requests write capabilities; no consumer writes or extra Issues grant is needed. Default-branch and topic-head changes during preflight are rejected; non-force updates reject concurrent sibling commits. A branch with manual/unrelated edits is not overwritten. Normal delivery update-branch merge commits remain eligible when their second parent is an ancestor of the trusted default head, their content differs from that trusted base only in the manifest, and the merge leaves the topic's manifest unchanged. A publication failure after branch creation may leave an unmerged topic branch for inspection, never a default-branch change.

A metadata edit reverted to the accepted manifest before merge retires its generated PR: after the usual source/head preflight, the publisher comments that the reference now matches main and closes the PR instead of writing a pointless revert commit. Read-only mode reports `would-retire` without commenting/closing. Alias-history changes remain meaningful and are not discarded just because the display name reverted.

### Pending reconciliation states

For a valid managed edit or manual reconciliation:

| State | Next reconciliation |
| --- | --- |
| No PR | No-op if the reference matches accepted main; otherwise publish a fresh topic PR |
| Open with diff | Update the same trusted branch; no-op if unchanged; comment/close if the proposed manifest now equals main |
| Open with empty diff | Accept trusted history instead of rejecting the empty files list; retire if still matching main, or reuse for a new meaningful edit |
| Open after base refresh | Validate trusted base ancestry/content and unchanged topic manifest, then reconcile normally |
| Closed unmerged by the person | Leave the closed PR/branch untouched; if source drift persists, the next event opens a fresh PR (closing is not an opt-out) |
| Merged | Use the newly accepted main/history; no-op until a new edit needs a fresh PR |
| Branch deleted | If its PR is closed, reconcile from main normally; if still open, fail visibly without writes until a person restores the branch or closes that PR |
| Branch exists without PR | Do not overwrite or delete the orphan; if a diff remains, publish a fresh uniquely named branch/PR |

The workflow summary links the PR and shows the proposed manifest. Between the UI edit and PR merge, the Labels page shows the edit but runners/consumers use the **previously accepted manifest**. Ordinary reference sync compares the live id and metadata with the recorded reference snapshot, checks for pending reference PRs, and rereads immediately before PATCH. UI drift or a pending reconciliation blocks source writes rather than restoring stale accepted metadata. Initial source renames emit events that update the accepted snapshots through this same PR path.

GitHub has no atomic compare-and-update label endpoint: a UI edit between the last source read and PATCH remains possible. During bootstrap, an exact reversion to the original snapshot before its event/pending PR is observed is likewise indistinguishable from the not-yet-applied migration. Avoid concurrent UI edits during initial alignment; reconcile and inspect the event/PR history if this occurs. This is not an atomic synchronization guarantee.

### Missed-event recovery

`delivery labels-reference` reports reconciliation from the live reference labels, read-only by default. `delivery labels-reference --apply` explicitly publishes/updates the same reconciliation PR using the ordinary signed-in credential; **it writes only a topic branch/PR, never labels or main**. The workflow's manual dispatch defaults to read-only and needs explicit `apply: true` to publish. CLI argument errors and malformed/reference-missing states fail closed.

A missed rename recovers the accepted manifest name as an alias. Entirely missed multiple intermediate names cannot be inferred from the current Labels API: add those aliases in a reviewed correction. No new schedules, consumer inventory, central fan-out, automatic historical sweep or credential expansion is introduced. The separately authorized manual closed-PR sweep below is not part of reference reconciliation.

## Default-on consumer sync and transition behavior

Base-label sync, open-PR exclusivity, readiness and closed-PR cleanup are **enabled by default**. The **calling repository's** `DELIVERY_LABELS_ENABLED=false` opts out of all automatic writers (case-insensitive, without whitespace trimming). Unset, empty, `true` and any other value remain enabled; ` false ` does not disable writes. No variable is set automatically. Opt-out occurs before label API reads or token minting. Manual dry runs stay read-only even when opted out and do not mint a label App token.

Each consumer receives a changed manifest on its **next forwarded delivery event after merge**; idle repositories wait. A reference UI edit alone does not immediately update consumers, and opening its PR does not publish the new contract. Sync compares the entire paginated listing before writing:

| Existing state | Operation |
| --- | --- |
| Current name exists | Update only its metadata if necessary; preserve/report old-name definitions |
| Current missing; exactly one previous name exists | PATCH the previous definition's URL with `new_name`, colour and description |
| Neither current nor previous exists | Create the current definition |
| Multiple previous definitions, or ambiguous case/normalization collision | Refuse rather than guess, duplicate or delete |

Renaming preserves the GitHub label id and existing issue/PR assignments. GitHub label names are case-insensitively unique: capitalised `Review` and lowercase `review` cannot be separate live definitions. The existing PATCH `new_name` path changes spelling on that same identity; folded lookup must not suppress the exact spelling comparison. Explicit same-role case aliases resolve that definition once, not as a collision or two previous definitions. An impossible listing containing both case spellings fails validation before writes. If genuinely distinct old and new definitions both exist (for example `🤖 Review` and `review`), the new one wins, the old one is left alone and reported; assignments are not merged automatically. Report mode shows each planned rename and conflict with zero mutation. Sync never deletes definitions or directly modifies assignments. Removed manifest entries become unmanaged. GitHub write payloads contain only the endpoint's supported fields, not reference metadata/history. Permission/API failures remain visible warnings and summaries, independently of promotion, finalization and the Delivery check. No label job is a prerequisite of required delivery jobs.

Definition sync needs no caller edit for callers tracking `main`. Open-PR exclusivity and review/check-completion readiness separately require the advisory caller described below, not label additions to delivery triggers. Existing delivery push/body/draft events also reevaluate readiness without caller edits. Version-pinned callers must update the workflow reference and matching `tools_ref` to the same reviewed revision; `tools_ref` defaults to `main`. A workflow pin alone does not pin scripts: pin tooling to the same old revision until upgrading both together. A previous read-only snapshot found a1, crew, herdr-app, xrbuild and its private workspace tracking main with default tooling; MyWorkflows calls its local workflow. None of these six consumers needs an update for a moving-main definition-sync rollout; this is not a maintained inventory or a promise of automatic label-event subscription.

### Lowercase rollout and consumers

**Herdr release hold lifted:** herdr-app PR [150](https://github.com/timurproko/herdr-app/pull/150)
(`stage-labels-any-case`) is merged, and the coordinator confirms the person's Herdr update includes it.
The Herdr-first dependency is satisfied; normal delivery automation owns readiness. Herdr's earlier
`src/plugins/git/mod/pulls.js` snapshot compares capitalised names exactly (optionally robot-prefixed); lowercase
would otherwise make the stage disappear from the Git panel. Presentation captions can remain capitalised;
assigned-name matching must accept any case first.

1. Herdr's any-case matcher is merged and installed in the person's updated Herdr, confirmed by the coordinator.
2. Merge the reviewed lowercase manifest change. Moving-main consumers rename on their next forwarded delivery
   event, preserving ids and assignments; idle repositories wait. No real-repository migration is run by this task.
3. MyWorkflows' guarded sync renames recorded reference ids. The label `edited` events produce a bot
   `chore/reference-labels-*` follow-up PR updating `reference` snapshots to lowercase; the maintainer merges it.
   A pending reference PR can block remaining source renames: the next sync after its merge finishes them and can
   produce another follow-up. Reference snapshots must not be preemptively rewritten in the rename PR.

Crew's `crew.mjs` `reviewLabels` loads current names plus `previousNames` and compares assignments/removals exactly.
Explicit lowercase, capitalised and robot aliases therefore work when the manifest loads. Its current built-in
fallback is still robot Review/Approved/Rework plus older robot aliases, missing capitalised/lowercase forms and
robot Build. It warns on manifest failure and does not recreate missing definitions, but cannot fully recognize,
clear or set these stages during an outage. Keep this gap in the separate `crew-review-label-fallback` follow-up;
do not call fallback a successful migration. No Crew or Herdr code is changed here.

MyWorkflows' `managedReviewNames`, cleanup and reconciliation retain exact current and previous spellings;
sweep shares cleanup. A real assignment is listed/deleted once, not once per case alias. Reconciliation ranks
history for each exact assigned spelling: it does not borrow history from another casing or a distinct robot
alias. A renamed assignment without a matching event keeps the existing missing-history fail-closed rules.
Prune protects case-folded current, previous and reference names. Reference publication deduplicates exact
strings, retaining `Review` beside current `review` without making `review` its own alias.

`test/lowercase-review-labels.test.ts` builds the transition from the fixed bootstrap fixture, not the live
manifest. Its case-insensitive API model accepts PATCH to one's own new casing, rejects a different definition's
folded name, and checks ids, assignments, collision handling, retries and idempotence. This is offline contract
coverage, not a claim that a live-server PATCH was performed. No live apply, prune, sweep or migration is authorized.

## Scheduling and assignment-only events

The isolated, advisory `label-sync` job serializes definition synchronization in the repository-wide
`delivery-label-sync` group, with `cancel-in-progress: false` and `queue: max`. False alone protects running jobs
but GitHub's default single pending slot still cancels an older waiting job when a third request arrives.
The multi-pending queue prevents that misleading cancelled PR check during normal bursts while preserving
serialization. GitHub allows up to 100 pending jobs; overflow, explicit/manual cancellation and caller-level
whole-run cancellation remain limits. This is not a guarantee against every possible cancellation.
See [GitHub's concurrency semantics](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency).

Review-label **assignments** do not change source, implementation bodies, readiness or label definitions.
Only advisory discovery/capture/reconciliation jobs in their own reusable `.github/workflows/review-labels.yml`
run on label additions, including closed PRs. Its expanded separate caller also receives review/check/push/body/draft events. Delivery and test
callers do not subscribe to either assignment action. Job guards in delivery are defensive only: **skipped required
checks satisfy GitHub protection**, so calling the delivery workflow and skipping its jobs is not isolation.
The label workflow never contains or calls delivery/test jobs, and publishes only the distinctly named non-required
`review-labels / Reconcile managed review labels (advisory)` check. No new required check or dependency is introduced. Unmanaged additions are no-ops after manifest resolution; editable names and
`previousNames` cannot be hard-coded in the YAML guard. The separate reference workflow still receives repository
`label: [edited, created, deleted]` events, which concern definition changes rather than PR assignments.

### Exact caller rollout and test-workflow audit

MyWorkflows #36 deliberately removed assignment events from delivery callers. Keep that exclusion: forwarding
labels to delivery could replace a failed `delivery / Delivery check` with a newer skipped result on the same head.
A reusable workflow cannot add subscriptions to its caller, so zero consumer edits are impossible. Instead,
**add one small caller file**, separate from delivery and tests. Copy `templates/review-labels-caller.yml` to
`.github/workflows/review-labels.yml` in each external consumer using the expanded content in [Ready rollout](ready-label-rollout.md#exact-caller-change). The earlier labeled-only bootstrap example below is historical; it does not observe CI completion:

<!-- review-labels-caller:start -->
```yaml
# Copy to .github/workflows/review-labels.yml; keep delivery/test callers free of label events.
name: Review labels

on:
  pull_request_target:
    types: [labeled]

permissions:
  contents: read
  pull-requests: read

jobs:
  review-labels:
    uses: timurproko/MyWorkflows/.github/workflows/review-labels.yml@main
    secrets:
      app_id: ${{ vars.DELIVERY_BOT_APP_ID }}
      app_private_key: ${{ secrets.DELIVERY_BOT_PRIVATE_KEY }}
```

| Repository | Add caller file | Test workflow and label-event status at read-only audit |
| --- | --- | --- |
| `timurproko/herdr-app` | `.github/workflows/review-labels.yml` | `tests.yml`: both assignment actions excluded |
| `timurproko/crew` | `.github/workflows/review-labels.yml` | `tests.yml`: both assignment actions excluded |
| `timurproko/a1` | `.github/workflows/review-labels.yml` | `ci.yml`: explicit PR types exclude both; other inspected test entry points do not subscribe to label events or Delivery completion |
| `timurproko/xrbuild` | `.github/workflows/review-labels.yml` | Historical audit found label triggers; the separate CI-trigger repair is now merged |
| `timurproko/.xrbuild` | `.github/workflows/review-labels.yml` | `ci.yml`: both assignment actions excluded |
| `timurproko/MyConfigs` | `.github/workflows/review-labels.yml` | `ci.yml`: both assignment actions excluded |
| `timurproko/MyWorkflows` | `.github/workflows/self-review-labels.yml` | `test.yml`: default PR actions exclude both |

MyWorkflows' expanded self-caller uses the same fixed `@main` reusable reference as external consumers;
review events must not resolve PR-local reusable YAML. The historical labeled-only self-caller used a local reference. Delivery template/self-callers are reverted to their original
label-free event lists; no other repository is edited. If the earlier proposed delivery-trigger edit was adopted,
remove `labeled`/`unlabeled` there as well; do not retain it alongside the separate caller. Callers tracking `main`
use the new reusable file after merge; pinned callers align its workflow reference and matching `tools_ref` too.
Keep both label actions excluded from delivery and test triggers.

**Actions-policy prerequisite:** public repositories with a restrictive workflow-path allowlist must also authorize
the new caller path for `pull_request_target` or GitHub will block it. Built-in delivery protection defaults remain
unchanged; label-only adoption is explicit. In a consumer with an existing `.github/protection.json`, add only
`.github/workflows/review-labels.yml` to its existing `workflow-events.workflows` array, retaining all declarations,
required checks and events. Where no override exists, first obtain its current declarations through read-only
`delivery protect --repo owner/name`, then publish a reviewed override preserving them plus the new caller path.
MyWorkflows' own override declares `.github/workflows/self-review-labels.yml` in addition to its existing self-delivery
path; no required checks or App grants change. Declaration alone does not apply the live policy. After merge,
inspect a fresh protection report and obtain separate named-repository authorization before
`delivery protect --repo owner/name --apply --allow-rule-changes`. This task does not apply policies, change live
permissions, or claim the new self-caller is live before its path is authorized.

Tests run independently of delivery. Adding this separate workflow cannot subscribe tests or emit skipped
delivery/test checks, and no inspected test workflow consumes Review labels or Delivery completion. The historical xrbuild audit found both label actions in
`ci.yml`; the separate first-stage repair has now merged in crew, xrbuild, herdr-app and the private workspace.
Those test triggers exclude `labeled`, `unlabeled` and body-only `edited`, and their required-check aggregators
skip cancelled runs. Do not reintroduce those subscriptions. The Delivery caller keeps `edited` for body validation.
No other repository is edited here. A job-level skip is too late because workflow-level concurrency may already
cancel tests. Historical cancelled checks are not rewritten or rerun by this change.

### Open-PR exclusivity and deterministic ordering

For each managed addition, resolve `under-review`, `review-approved` and `review-changes-needed` from one validated
manifest, including every `previousNames` alias. Bot and person additions use the same policy. Validate event/PR
identity, read current open state and paginate current assignments rather than trusting webhook labels. Ignore
unmanaged additions. Closed/merged PRs delegate to the shared all-role clear-on-close cleanup: an old queued
open event or a new managed addition after closure removes every managed name, never restores one.

When multiple managed names remain, paginate `GET /repos/{owner}/{repo}/issues/{pr}/events`. For each currently
assigned managed name, find its latest exact-name `labeled` event. The assigned name with the latest `created_at`
timestamp wins, with numeric event-id ordering for equal timestamps. Neither label-definition creation timestamps
nor run start/queue order choose the winner. Ignore `unlabeled` events entirely when ranking survivors: the fresh
assignment snapshot already excludes removed names. No assignment is restored.

One missing addition is oldest; if two or more assigned names lack `labeled` history, fail closed with a visible
warning and no writes. API errors, malformed labeled-event ordering and pagination failures remain errors, not
missing history. Do not borrow history across aliases or infer identities across definition renames: after a rename
cycle, rank the surviving exact spelling's additions, even if another spelling has a newer addition. This deliberately
supersedes the earlier role-wide rename-history policy. Preserve the winning current/historical assignment and delete
every other assigned managed name, including aliases of the winner's own role. Fresh reads before each DELETE allow
one run to converge to a single survivor; re-runs are idempotent. Never replace the entire label set or change definitions.

Ranking is not deletion permission when current state and history disagree. A separate safety guard defers before deleting anything if a currently assigned Review/Build lacks a valid exact-name addition or its latest visible action is removal. Readiness shares that guard and reports `awaiting-label-history`, retaining the veto while removing stale Ready if necessary; it never certifies Ready using another role's nonempty older history, an alias's event or an older native verdict. Preliminary exclusivity and legacy reconciliation cannot erase the veto before the readiness evaluator sees it. Fresh history on a later subscribed event can resolve the deferral; no timer, head inference or review requirement for a proven initial Build is added.

The dedicated per-repository/PR `delivery-review-label-reconciliation` group uses `queue: max` and
`cancel-in-progress: false`. The native single pending slot used before concluded every replaced wake-up as a red
`cancelled` check on the PR head (xrbuild PRs 152, 154 and 157: "Canceling since a higher priority waiting request
… exists"). Running evaluation finishes. Before installing tooling or minting a token, each started evaluator reads the
caller workflow's unfinished runs with the read-only `github.token` (`actions: read`); when another unfinished
reconciliation job for the same PR exists it is queued behind this one, so this one ends successfully as superseded.
Any read failure or missing permission falls back to a full evaluation, never a skip. Every evaluating survivor reads current PR/review/delivery/GitHub state, independently of
original event or discovery order. Immutable external approval and push facts are captured first in a distinct
event-preserving lane; unique approval webhooks are not deliberately discarded. Delivery's old readiness job is
capture-only, and closure recovery has its own closure-only group, so neither cancels differently named open-PR
advisory checks. The zero-context current-evaluator-only exclusion is unchanged; every other latest advisory
check still gates that fallback. Changed snapshots get up to three fresh evaluations; lazy GitHub UNKNOWN gets
short bounded retries, then no Ready certification. Fresh state, not queue arrival, determines the result.

The configured delivery App's own **open-PR** assignment events fail job-level `if` guards before discovery,
runner allocation or matrix/concurrency admission, even for installed callers lacking the new caller guard.
App id `4942462` is bound to Bot login `openspec-ci[bot]` using the existing variable; all seven named adopters
were inspected read-only and use that identity. Unknown/custom identities take the conservative normal path.
This does not hard-code managed label names. People/other bots remain subscribed, and closed-PR late additions
still get cleanup. When Ready is added, its own webhook creates no queued/pending PR-head reconciliation check:
only immediately skipped advisory entries (or a skipped caller). With otherwise-complete CI, the checks list
stays settled, not “some non-required checks are still in progress” because of the App's own label churn.

Use the minimal caller with workflow-run `[completed]` only, PR lifecycle/body/draft/head, submitted/dismissed
reviews and human/other-bot label changes. Remove requested/in_progress, check_run/check_suite/status; same-head
pending reruns alone intentionally do not wake the evaluator. Delivery no longer runs a competing stage writer.
See [exact seven-consumer changes and before/after lifecycle counts](ready-label-rollout.md#fan-out-own-writes-and-exact-seven-consumer-update).
No consumer edit, permission increase, App reinstall, settings/declaration change or live policy apply occurs here.
The workflow must not filter out closed webhook PRs: a late label addition needs cleanup even after the close job.
Before each individual deletion the script twice reads current assignments, latest history
and open state, retries changed snapshots within a bound, and rescans after writes. DELETE 404s require confirmed
PR access and exact assignment absence. Missing App rights, malformed history, multiple missing additions, denied reads or bounded
churn produce visible advisory warnings/summaries; required delivery jobs are independent. The existing opt-out
occurs before token minting or label API reads and no fallback credential is used for writes.

Limits: GitHub's timestamps can tie, so the event-id tie-break is deterministic rather than a subsecond wall-clock
claim. History/webhook visibility delays, failed APIs, explicit cancellations, capture/definition queue overflow (100 pending jobs)
and consumer whole-run cancellation can postpone reconciliation. There is no schedule/backfill, historical sweep,
lease, timer, crash-expiry guarantee or cross-controller lock. GitHub offers no atomic delete-if-still-open-and-latest
endpoint; the read/DELETE race remains: independent writers or closure/reopen between the last read and DELETE remain a non-atomic race. The
closed-event job still owns closures; no stale verdict or review label is automatically restored after reopening.

### Refusals and secondary-rate-limit recovery

API notices and terminal warnings retain sanitized method/path, credential role (`readiness-evidence`, `delivery-app`, `signed-in-cli`) and allowlisted rate-limit/retry/request-id headers. Arbitrary query values and label-name path segments are redacted; tokens, request/response bodies, subprocess exceptions and environments are never printed. Annotation/Markdown/control characters and lengths are bounded. Protection-unknown and readiness-unavailable retain the same context; a successful fallback does not silently erase the original refused-request notice.

Secondary 403/429 limits honor Retry-After seconds/date, otherwise start at 60 seconds with exponential backoff and bounded jitter, at most two retries and bounded elapsed/wait budgets. A delay exceeding budget fails rather than retrying early. Only safe reads/read-only GraphQL and guarded idempotent writes are replayed with the same credential. Ready/assignment retries recheck current snapshots/winners/closure after the delay; capture retries reread the exact durable source key and converge without duplicating comments. Ordinary permission refusals and primary quota exhaustion are reported, not hammered. Refused certification reads remain advisory after guarded stale-Ready cleanup; real App cleanup/write failures still fail. No credential fallback or added grants.

Immutable capture also reports unavailable source reads and unproven webhook facts with an explicit sanitized request or logic reason. It emits normal readiness admission only after successful capture (or an event needing none). Unavailable capture instead emits a distinct cleanup-only output: the shared review-label workflow admits that cleanup-only operation to the existing per-PR writer queue, and the runner uses fresh guarded App PR-identity/label-definition/assignment reads solely to withdraw current/historical Ready. It preserves another stage or adds conservative Build first when Ready is the only stage, never leaving an intentional empty-stage interval on an open PR. It never evaluates approval, checks, protection or delivery with that credential. The workflow finishes successfully only after this cleanup succeeds; actual cleanup refusals remain actionable/red. In particular, PR `updated_at` and issue-event `created_at` need not match: xrbuild PR 122's GET replay has Approved at `11:55:03Z` and PR update at `11:55:04Z`. Do not guess a nearby event, backfill its approval head, or call this superseded success. The source remains uncaptured until trustworthy evidence is available; native reviews or a fresh capturable event can supply coverage. A failed App comment POST or stale-Ready cleanup remains actionable/red.

Native single-pending replacement (used before the queue above, or after more than 100 pending jobs) may cancel an advisory job before runner allocation, leaving no steps/log and a GitHub-generated cancellation annotation (Herdr PR 181, run `47328656263`, job `145029085434`). This is not a script or App failure. With protected checks, an exact-head GitHub `UNSTABLE` decision can still qualify when that cancelled job, or a failed/neutral capture job, is positively proven non-required and ours. Pending Windows/product gates still produce a non-ready decision; cancellation is not permission to override `BLOCKED`, nor an exemption in the zero-required-context fallback.

## Review loop and stage meanings

There are four managed labels: Build, Review, Approved and Ready. Build means building/fixing, including one
combined fix round for CI failures and blocking review findings, or finished work without approval and without green required CI. Review means an active review; lime Approved
is covered head-bound code-review approval while Ready's conditions remain unmet, even with pending/failing CI. Green Ready is the single end state: complete non-draft delivery and successful required checks on the current head, with or without approval.
Unresolved changes requested or explicit rework vetoes both Approved and Ready; comments do not resolve it. Active Review takes precedence over older unresolved-request display and survives pushes until a later verdict or explicit abandonment. External Build after a Review, Approved or Ready lifecycle starts a new rework obligation; initial Build and own generated Build do not. Finding resolution is historical, not current-head coverage: a later native approval resolves earlier Crew findings/rework, and a reviewer's Crew approval resolves their own native request. A new external rework starts a new obligation until a later approval; a push or coverage invalidation alone does not resurrect resolved findings. Another author's approval or a comment cannot resolve a native request; that reviewer's resolution or dismissal can. Equal-second native/label resolution fails closed, including a first approval plus Build without prior lifecycle history; unrelated native-review and issue-event IDs do not order that mixed evidence.
Approved becomes Ready once delivery/checks qualify. Ready plus a required rerun/failure falls to Approved if still covered, otherwise Build. An uncovered push can become unreviewed Ready after new-head green CI; only proven delivery-App descendants retain approval. Green checks on an earlier head cannot grant Ready.
Ready does not show whether it was reviewed: the immutable App approval comment/native review history remains inspectable, but old records still need current-head coverage/invalidation checks. Only Approved denotes covered approval at the time shown; Ready alone implies none. Unreviewed Ready creates no approval record and no fifth label is added. GitHub cannot see unpushed local work, and skipped non-required jobs count as passed for its merge-state judgment: make must-run package tests required with a gate that detects skipped real tests. See the [Ready guarantees table](ready-label-rollout.md#what-ready-guarantees).

Open-PR stage replacements add the validated new stage before deleting old assignments. Early stale-Ready withdrawal/compensation and unavailable-evidence cleanup preserve another stage or add conservative Build before removing sole Ready. Temporary overlap is acceptable; successful settled state remains exclusive, without replacing unrelated labels. A failed addition retains the old stage and reports failure, not successful cleanup. Recheck snapshots/closure before destructive writes; external writers and GitHub's non-atomic APIs remain limits. Closed/merged cleanup intentionally removes every stage.
Closed/merged cleanup removes all four managed roles' current/historical assignments, including Approved and Ready aliases;
the review and check history, not a retained label, records approval.

Keep one concern per pull request. Make the change, run only the tests for what you touched, push and report
immediately: CI and the review start together. No full local test suite is required of workers or reviewers.
Reviewers identify the exact commit, state what they checked, and mark every finding BLOCKING or FOLLOW-UP.
Only blocking findings cause another round; follow-ups are recorded as separate work. Combine CI failures and
blocking findings into one fix round. The second review covers only the fix (delta review); after two rounds
the person decides, rather than launching a third automated round.

The bot retains its existing promotion on completed draft outcomes, followed by linked-change finalization.
Labels do not authorize promotion. No approval dispatch or caller migration is needed. Agents never mark ready.
The shared change-delivery skill is the source of these delivery rules; crew's orchestration is separate work.

## Runner manifest API and crew contract

At each review operation, read and validate one manifest snapshot from the configured source repository (default `timurproko/MyWorkflows`). Discover `default_branch` with `GET /repos/{source}`, then fetch `GET /repos/{source}/contents/labels/base.json?ref=<URL-encoded-default-branch>` with `Accept: application/vnd.github.raw+json`. **Equivalent one-read form:** `GET /repos/{source}/contents/labels/base.json` without `ref`. Omitting `ref` resolves the default branch on GitHub. Do not assume `main` or use a stale pinned copy.

Default one-read URL: `https://api.github.com/repos/timurproko/MyWorkflows/contents/labels/base.json`. The current explicit-ref URL is `https://api.github.com/repos/timurproko/MyWorkflows/contents/labels/base.json?ref=main`. Require `version: 1`, all three stable keys, valid current names and `previousNames` arrays; tolerate additional reference metadata. Use one consistent snapshot within the operation, resolve by key and preserve unrelated labels.

A runner **MAY use built-in defaults on read/validation failure if it explicitly warns**. The warned fallback is Build/Review/Approved with the exact initial emoji/space names and alias lists in the table above, not the pre-migration names as current names. Silent fallback is forbidden. It cannot discover arbitrary future UI names and may leave those assignments untouched until manifest access recovers; it is not successful synchronization. This runner availability policy never authorizes reference reconciliation or MyWorkflows sync/cleanup to substitute hard-coded display names.

Crew's separately implemented transport makes exactly one contents API read without `ref`, with a **two-second timeout**, and uses that warned fallback on failure. No separate repository-discovery read is required. No crew source is modified here; retain the lifecycle boundaries from **crew PR #7**:

- Resolve the implementation PR from the implementation report/current branch, not a `Plan:` report. Respect repository opt-out; use the runner's signed-in credential, not the delivery App key.
- At review start, add current `under-review` and remove both verdict keys' current/historical assignments **before launching the reviewer**, even for drafts or pending CI.
- On `APPROVE`, add current `review-approved` for covered head-bound review approval even while CI is pending. The shared evaluator captures fresh webhook/native-review evidence and selects `merge-ready` when all required checks succeed and delivery is complete/non-draft, with or without review. When those conditions hold, clear current/historical review-in-progress and opposite-verdict names. On `CHANGES NEEDED` for blocking findings, clear competing roles and add current `review-changes-needed` (Build). FOLLOW-UP findings alone do not trigger another round. Verdicts are mutually exclusive.
- Failed launch/report, stop, finish, observed death or abandonment clears current/historical in-progress names without inventing a verdict. Complete old cleanup before replacement; retain one owner per PR or wait for that owner's last local reviewer to finish. Plain labels cannot coordinate overlapping independent controllers.
- Use ordinary `POST /repos/{owner}/{repo}/issues/{pr}/labels` with `{"labels":["<resolved current name>"]}` and `DELETE /repos/{owner}/{repo}/issues/{pr}/labels/{URL-encoded-resolved-name}`. Do not replace the whole label set or delete repository definitions. Repeated add is harmless; confirm access and absence before treating a remove-label 404 as success. Warn on permissions/API failures and use existing recovery.

Closed/merged cleanup removes all four managed roles' current/historical assignments, including Approved and Ready aliases. Reopening never restores old approval/assignments; fresh delivery/check evidence can compute unreviewed Ready. Unrelated labels remain untouched. This supersedes the earlier Approved-retention policy.

All four labels are **advisory**, never required checks or merge gates; absence is not approval. A retained verdict is not a promise that later commits were reviewed. The readiness evaluator adds a head-bound App-authored approval comment, but no lease, heartbeat, timer, supervisor or cross-controller lock. There is **no time-based crash-expiry guarantee**: a lost machine can leave an open PR labeled until recovery or a person clears it.

## Closed-event fallback

The already forwarded `pull_request_target: closed` event validates the original three stable roles and optional new Ready role from one manifest snapshot, then clears all managed current names and `previousNames` assignments on merged **and** unmerged closures. Unrelated labels survive. No verdict is added and no definition is deleted.

Diagnosis: xrbuild #60's close run [45916017223](https://github.com/timurproko/xrbuild/actions/runs/45916017223) executed cleanup successfully; the previous code deliberately retained Approved. Its issue events show Approved added before the maintainer's merge, not re-added by reconciliation. Non-close delivery events legitimately skip this close-only job. The caller already forwards `closed`, App token creation succeeded, and no permission or bot-merge failure explains this example. A merge made with `GITHUB_TOKEN` may suppress `closed` entirely: that merging automation must use an event-producing App identity or explicitly invoke cleanup. A skipped non-close job cannot recover an event GitHub never emitted.

Cleanup validates repository/event/PR identity and current closure state, paginates assignments, and checks for reopen before **each** removal. After removals or a DELETE 404, cleanup rescans all four roles' current/historical names so a concurrent definition rename cannot masquerade as assignment absence. A DELETE 404 succeeds only after confirming access and that exact assignment's absence; continued assignment churn fails visibly rather than reporting success. A final-read/reopen race cannot be made atomic. Opt-out, missed events and failed APIs can prevent cleanup; warnings do not hide these limits. The event handler does not sweep historical PRs or replay herdr-app #14's old closure. Use the explicit manual recovery below for older closed PRs.

## Explicit manual closed-PR sweep

`delivery labels-sweep --repo owner/name` reports all four roles' managed assignments on already-closed/merged pull requests in exactly one repository, **read-only by default**. Inspect the PR numbers and exact names in a fresh report, then obtain separate named-repository authorization before running `delivery labels-sweep --repo owner/name --apply`. Both `--repo owner/name` and `--repo=owner/name` work. There is no automatic invocation, schedule or post-merge backfill, and implementation approval is not authorization to apply it. Do not run either mode as part of implementing this change.

The command uses the normal signed-in `gh` credential or `GH_TOKEN`, never the delivery App private key or a newly minted App token. It reads one local published manifest snapshot from the installed tooling, validates the original three stable keys plus the optional Ready role, and resolves all managed roles' current names and `previousNames`, including Approved and its aliases; update the tooling first if its palette is stale. Report mode remains read-only even when opted out. For local apply, an environment value `DELIVERY_LABELS_ENABLED=false` disables writes (case-insensitive, no trimming); the calling repository's variable continues to gate the automatic jobs and is not fetched by this local command. Separate authorization is required regardless of opt-out settings.

Discovery paginates `GET /repos/{owner}/{repo}/pulls?state=closed&per_page=100&page=N` and validates the complete list before any mutation; it never treats ordinary issues as PRs. Assignment reads are also paginated. Each PR is freshly re-read for identity and closed state, and apply shares the event cleanup's before-each-removal reopen check, whole-managed-set rescan, bounded retry, confirmed absence and DELETE-404 access checks. Open/reopened PRs are skipped, not relabeled; no definitions are created/deleted, no verdicts added, and unrelated assignments remain unchanged. Read/access/malformed-data and pagination-limit failures fail closed, not as empty results. Apply failures exit nonzero and identify the failed PR; earlier PRs may already have been cleaned, with no rollback. Inspect a fresh report before retrying.

GitHub has no atomic delete-if-still-closed operation: reopening between the final state read and DELETE remains possible, just as for event cleanup. Concurrent label/review changes may prevent confirmed cleanup and must fail visibly. Pagination is a bounded best-effort snapshot, not a frozen repository transaction; concurrent closures can require a fresh report and another separately authorized apply. Runners should not add new review labels to closed PRs. Reopening never restores old approval/assignments; a fresh complete/green delivery can compute unreviewed Ready.

### Manually dispatched sweep and consumer rollout

For Actions-based recovery, copy `templates/review-label-sweep-caller.yml` to
`.github/workflows/review-label-sweep.yml` in the repository to sweep. It forwards **only** `workflow_dispatch`
to the isolated reusable `review-label-sweep.yml`. MyWorkflows includes `self-review-label-sweep.yml` for itself.
The target is always `github.repository`, never a caller-supplied repository or PR code. The default `apply: false`
uses read-only `github.token`, emits PR numbers and exact managed names in the summary, and mints no App token.
Inspect that fresh report and obtain separate named-repository authorization before dispatching `apply: true`.
Apply uses a separately minted repository-scoped App token with existing Pull requests write; opt-out prevents
minting and writes. Both modes share the CLI's paginated, idempotent cleanup core and never change definitions
or unrelated assignments. Failures are visible and fail the manual job; earlier removals may have completed.
No automatic delivery, label or test event invokes this sweep. Neither mode was run against a real repository
as part of implementation. With restrictive Actions policies, authorize the optional caller's `workflow_dispatch`
path separately; do not apply live policy changes without named-repository consent.

**Exactly what consumers need:** moving-main delivery callers already forwarding `closed` need **nothing** for
all-role close cleanup. Pinned delivery callers update the workflow ref and matching `tools_ref` together.
Recovery from late managed additions requires the separate `templates/review-labels-caller.yml` label-only caller
and its applicable Actions-policy authorization, if not already adopted. The 2026-12-04 audit confirmed
expanded callers installed on xrbuild, crew, herdr-app and MyConfigs; see the dated rollout table. Existing moving-main label callers need no edit; pinned label callers align both refs. Do not add
label actions to delivery or CI. The optional manual sweep requires the new manual caller above, or the updated
`delivery labels-sweep` CLI instead; no automatic historical backfill occurs. GITHUB_TOKEN-only merging paths
need an event-producing merge identity or explicit cleanup invocation; the observed xrbuild merge used the
maintainer identity and did emit `closed`. No permissions, policy or other repositories were changed here.

## Permissions and optional default pruning

Sync, open-PR reconciliation and cleanup mint separate repository-scoped App tokens with existing **Pull requests write** permission, revoked after each job. GitHub labels endpoints accept that grant despite the `/issues/` namespace; **no added Issues permission** is needed for writes. The expanded readiness caller additionally declares read-only Actions/checks/statuses permissions; missing evidence access warns rather than granting Ready. See [GitHub's label API permissions](https://docs.github.com/en/rest/issues/labels#create-a-label). The caller token supplies read-only evidence. Forbidden readiness GETs return an exact-request unavailable notice with a successful advisory result and no Ready certification, after guarded stale-Ready cleanup. Cleanup-only App PR-identity/definition/assignment reads may support replacing sole Ready with Build and removing Ready, never certifying it; App write/cleanup failures still fail. See the [private 403 diagnosis](ready-label-rollout.md#private-repository-red-advisory-checks-evidence-access-not-failed-ci). No write credential substitutes for the evidence token. Missing App rights/secrets, forbidden access and rate limits produce warnings, not delivery failures. Local diagnostics/manual apply use the signed-in `gh` credential or normal `GH_TOKEN`; never export the App private key. Private repositories require actual access.

`delivery labels --repo owner/name` emits the read-only palette diff; explicit `--apply` synchronizes definitions. `--prune-unused-defaults` instead reports default-label usage; `--apply --prune-unused-defaults` explicitly prunes eligible defaults instead of syncing. Every apply/prune needs separate named-repository authorization; implementation approval does not authorize live writes. Automatic jobs never invoke the pruner.

Pruning additionally needs visibility of both issues and PRs, including closed/merged work; unreadable usage fails closed. It recognizes only ten original GitHub defaults (`accessibility`, `bug`, `documentation`, `duplicate`, `enhancement`, `good first issue`, `help wanted`, `invalid`, `question`, `wontfix`) with unchanged metadata and the default marker. **Current, previous and accepted reference names of managed labels are excluded**, even if a future name matches an otherwise eligible GitHub default. Custom/modified/default-marker-free labels are preserved; missing defaults are not recreated. It paginates all-state usage, preflights every candidate before deletion, then freshly checks identity, metadata, marker and usage per candidate. Missing definitions are skipped; permission failures are not absence and failed deletes are not blindly retried.

**Deleting a label deletes its assignments everywhere.** GitHub has no atomic delete-if-unused operation. Obtain separate consent, inspect a fresh report and use a quiet maintenance window. Automatic preservation is the only zero-deletion-risk policy. The historical [base-label audit](plans/base-labels.md) counted 51 unused candidates but authorized none; a1's used bug/enhancement must remain.

Historically, Approved's second recolour required reference PR #55 **before** semantics PR #56, then the lime-observation bot PR. The 2026-12-04 audit found source palette and reference snapshots aligned; this is not a request to repeat that migration. Pending/unaccepted blue source drift otherwise blocks source PATCHes even while consumers turn lime; a reference reconciliation can propose blue again while its observation is still unaccepted. See [the precise order and recovery limits](ready-label-rollout.md#source-reference-pr-55-maintainer-merge-order). Do not alter source snapshots to desired values or bypass the identity guards.

## Repository identity validation

All label listing, sync, usage/pruning, manual sweep and closed-event cleanup share `validateRepository` in `scripts/repository-labels.mjs`. Both CLI repo flag forms work. Owners are 1–39 ASCII letters/digits or single separating hyphens, without leading/trailing/consecutive hyphens. Repository names are 1–100 ASCII letters/digits, hyphens, underscores or dots, except exactly `.` or `..`. Dotted/leading-dot names are accepted unchanged; slash extras, whitespace, URLs, percent escapes and query/fragment syntax are rejected, without trimming or stripping `.git`.

Other delivery/protection identity parsers were audited previously and already accept leading dots; tightening their broader owner/length rules is a separate follow-up, unchanged here. The exclusivity addition uses a separate label-only caller and declares its path in MyWorkflows' own Actions-policy override; it does not change required checks, built-in protection defaults, consumer identity parsing or App permission grants. No live policy is applied.
