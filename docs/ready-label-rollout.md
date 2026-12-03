# Green Ready: contract and per-repository adoption

## Meaning and ownership

The four permanently stable keys in version-1 `labels/base.json` are `review-changes-needed` (build, ochre `9a6700`), `under-review` (review, purple `840479`), `review-approved` (approved, blue `0969da`) and `merge-ready` (ready, green `1a7f37`). Each has an empty description; current names and `previousNames` remain editable. Green now means Ready, not merely review-approved. Names distinguish the stages without relying only on colour, in GitHub light solid and dark outlined/tinted labels.

Ready means the review approved that commit and CI is green on that same commit, with all Implementation outcomes ticked, linked OpenSpec tasks/finalization valid, an open non-draft same-repository PR into the discovered default branch and no known merge conflict. Approved alone is review evidence, independent of CI. Review means a review is in progress; Build means work/fixing or fresh approval remains. The four stages are mutually exclusive and advisory, never merge authority or required checks.

`ready-label.mjs` captures a fresh external Approved **labeled webhook's head SHA**, not the head at job execution. It demands an unambiguous exact name/actor/timestamp issue-event match and current write authority, and saves an immutable App-authored `delivery-review-v1` comment. That record is necessary because Crew reports are local files, not native GitHub reviews. Only that App's records with verified source history/actor are read. Copied user comments, old naked Approved labels, timestamps on commits and green CI cannot create approval. Native authorized approvals use `commit_id`; each reviewer's latest decisive verdict survives comment-only submissions, so comments neither erase approval nor resolve outstanding changes. Dismissed/changes-requested reviews, later Build/Review assignments, external approval removal and reopening revoke readiness. Own Approved-to-Ready cleanup does not revoke or manufacture approval. Historic assignments are not backfilled: obtain a fresh review assertion.

A human test-fixture commit after an approved head is still unreviewed: herdr-app `4d259bd..0887ca2` needs delta approval. Only the already-permitted, proven delivery-App finalization/refinalization paths or App-authored clean base merges preserve coverage. Both GitHub author and committer must match the delivery App; affected spec scope comes from the approved snapshot. Base merges need target ancestry plus exact `git merge-tree` equality, in an isolated bare data repository with no checkout/hooks/PR code. Replaced history, unknown identities and truncated evidence fail closed.

Effective inherited rulesets and classic protection, including App pins, define required checks, with the managed expected gates as a floor. A REST 404 for classic protection is additionally checked through read-only GraphQL Ref protection so hidden protection is not mistaken for absence. Missing, red, pending, queued, in-progress, skipped, neutral, cancelled and timed-out required checks are not green. Latest attempts are selected independently by reporting App and legacy-status source; a same-name status and check must both succeed. Non-required advisory checks do not become gates. No protections, bypasses or App installation grants are changed.

`reconcileReadyLabel` rereads head/body/review/check snapshots before and after writes. Synchronize first removes Ready unconditionally; allowed new heads may regain it only after a fresh successful snapshot. A required rerun becoming pending/red drops Ready to Approved while valid review evidence remains. Build/Review events supersede old approval even at unchanged SHA. Closed/merged cleanup removes all four managed roles' current/historical assignments, including Approved and Ready aliases; reopening cannot restore old Ready. Unrelated labels survive; DELETE 404 requires confirmed access and absence.

These are event-driven evaluator guarantees, not zero-latency transactions: webhook delay, missing subscriptions, denied reads, failed writes, bounded queues and GitHub's non-atomic read/DELETE/add race can delay removal. No timer, lease, heartbeat, check watcher, automatic historical sweep or cross-controller lock exists. Required checks remain the actual merge gate.

## Automatic definition migration (no per-repository label commands)

Moving-main delivery callers create Ready and recolour existing Approved blue on their next forwarded delivery event. Existing keys, ids, names and aliases remain stable; idle repositories wait, pinned consumers update reusable ref and matching `tools_ref`. No manual label creation/recolour, live apply, prune, sweep, new variable or Issues grant is needed. The assignment writer verifies the target definition's name/colour and waits with a warning if base sync has not yet created/recoloured it, rather than implicitly creating an incorrectly coloured issue label. Opt-out `DELIVERY_LABELS_ENABLED=false` still occurs before label reads/token minting.

MyWorkflows' new source role initially has no reference id. Source sync creates it only if absent, never adopts a same-name existing definition. The source `label: created` webhook must come from the configured delivery App; the reference publisher verifies live id/node id and metadata and publishes the identity through its existing guarded manifest PR. A proven signed creation can fill Ready's still-unbound entry in an existing Approved-recolour reference PR, whichever migration webhook arrives first; an already-bound pending identity cannot be replaced. The maintainer merges that follow-up; consumer creation does not wait for its id. Other source roles retain snapshot/pending-PR drift guards. Source creation events use a multi-pending queue. A missed/failed creation event leaves visible unbound reference drift rather than unsafe name adoption; retry the signed event, not a manual rebind or destructive migration.

## Exact caller change

**Only edit/add the separate advisory `.github/workflows/review-labels.yml`. Do not add these subscriptions to `.github/workflows/delivery.yml`, product CI/test workflows, or jobs calling them.** Even skipped required jobs can overwrite failed gates. The reusable label graph contains only advisory discovery and per-PR reconciliation. It never checks out the triggering PR branch or executes workflow-run artifacts. The self-caller also uses the reviewed `@main` graph, because pull_request_review can resolve local reusable YAML at a PR merge ref. Writes use a separately minted App token with existing Pull requests write; the caller token supplies read-only evidence. Missing read rights warn/drop Ready, never fall back to write credentials for certification. Manual dry runs remain read-only.

For herdr-app, crew, xrbuild and MyConfigs, use this complete file (equivalent to `templates/review-labels-caller.yml`):

<!-- ready-labels-caller:start -->
```yaml
# Copy to .github/workflows/review-labels.yml; keep delivery/test callers free of label events.
name: Review labels

on:
  pull_request_target:
    types: [labeled, unlabeled, synchronize, edited, converted_to_draft, ready_for_review, reopened, closed]
  pull_request_review:
    types: [submitted, dismissed]
  workflow_run:
    # Use this repository's actual CI/delivery workflow names; NEVER include Review labels.
    workflows: [CI, Delivery]
    types: [requested, in_progress, completed]
  check_run:
    types: [created, completed, rerequested]
  check_suite:
    types: [completed, rerequested, requested]
  status:

permissions:
  contents: read
  pull-requests: read
  actions: read
  checks: read
  statuses: read

jobs:
  review-labels:
    uses: timurproko/MyWorkflows/.github/workflows/review-labels.yml@main
    secrets:
      app_id: ${{ vars.DELIVERY_BOT_APP_ID }}
      app_private_key: ${{ secrets.DELIVERY_BOT_PRIVATE_KEY }}
```
<!-- ready-labels-caller:end -->

The `workflow_run` subscription is essential: GitHub does not start check_run/check_suite workflows for Actions-created checks. `requested`, `in_progress` and `completed` handle pending/rerun removal as well as success. Do **not** use `workflows: ['*']` or include Review labels; that would subscribe to the label workflow's own completions. Read-only discovery additionally rejects its own known paths and resolves PRs from paginated commit associations when webhook PR arrays are empty. Old-head completions cannot certify replacement heads. Non-Actions providers use check_run/check_suite/status subscriptions.

Read-only workflow inventory at implementation time gives these **exact per-repository differences**:

| Repository | Caller follow-up | Exact `on.workflow_run.workflows` value |
| --- | --- | --- |
| `timurproko/herdr-app` | Replace existing labeled-only `.github/workflows/review-labels.yml` with the file above | `[CI, Delivery]` (`tests.yml`, `delivery.yml`) |
| `timurproko/crew` | Replace existing labeled-only `.github/workflows/review-labels.yml` with the file above | `[CI, Delivery]` (`tests.yml`, `delivery.yml`) |
| `timurproko/xrbuild` | Add `.github/workflows/review-labels.yml` with the file above; no label caller was listed | `[CI, Delivery]` (`ci.yml`, `delivery.yml`) |
| `timurproko/MyConfigs` | Add `.github/workflows/review-labels.yml` with the file above | `[CI, Delivery]` (`ci.yml`, `delivery.yml`) |
| `timurproko/a1` | Add the same caller, replacing only the workflow names line | `[Development validation, Delivery, Full regression, Complete regression implementation, Stable candidate validation]` |
| `timurproko/.xrbuild` | Add the same caller, replacing only the workflow names line | `[Workspace CI, Delivery, MANO plugin contracts, SOMA harness contracts]` |
| `timurproko/MyWorkflows` | This PR updates `.github/workflows/self-review-labels.yml`; use the same fixed `@main` reusable as external callers, never a PR-local graph | `[Test, Delivery (this repository)]` |

All rows use the same event types and read-permission additions above; preserve App variable/secret names. Additional test-producing workflows are included for a1/workspace so a required gate there does not wait for an unrelated later event. Recheck names if workflows are renamed or new required producers are added. Pinned installations change both `uses` revision and `with.tools_ref` together.

For public repositories with restrictive Actions policies, the follow-up must also declare the separate caller path in `.github/protection.json`'s existing workflow-events entry and retain existing paths/events while adding `pull_request_review`, `workflow_run`, `check_run`, `check_suite`, `status`; retain `pull_request_target`/`workflow_dispatch`. This PR only updates MyWorkflows' declaration, not live policies. The follow-up must inspect fresh policy and obtain separate named-repository authorization for any live apply. Do not silently change App grants to resolve missing evidence permissions.

## What appears until adoption?

1. **Every moving-main delivery adopter:** definitions become four colours on its next ordinary delivery event. Existing delivery synchronize/body/draft events now run a separate advisory readiness job, so pushes clear Ready even before the expanded label caller is adopted. Required delivery/test job triggers are unchanged.
2. **Existing labeled-only caller (herdr-app, crew):** a fresh external Approved addition records the webhook head and can show Ready immediately if required CI is already green and all reads/validators succeed. If approval arrives while CI is pending, it shows blue Approved. **Check completion alone does not wake the old caller**, so it stays Approved until a later already-forwarded event reevaluates it, or the expanded caller is adopted. A new push is not automatic approval: uncovered pushes show Build; only permitted descendants plus new-head green CI may regain Ready. Body edits can also reevaluate stored/native approval. Older callers' limited read token can leave requirements unknown; the result then remains non-Ready with an advisory explanation.
3. **No label caller (xrbuild, a1, .xrbuild, MyConfigs in the inspected inventory):** Crew's naked Approved label is blue but cannot be safely bound retrospectively to a head. Delivery push/body events can evaluate a native authorized review or already-recorded proof, but cannot read local Crew reports or invent their missing head. A Crew-only PR needs the new caller plus a fresh approval assertion; adding a check-completion listener alone does not backfill old approval.
4. **No completion/pending subscriptions:** there is also no prompt reaction to a same-head CI rerun turning pending/red. Ready can be stale until another subscribed event; this is why full caller adoption, not merely recolouring, is necessary. With the new caller it recomputes when tests/delivery finish and when pending/review/push/body/draft events arrive, subject to normal event/API delays.

## Separate application consumers (not changed)

Herdr's current Git panel `pulls.js::MANAGED_STAGES`, `pullStage` and `stageLabels`, plus `main.js::stageDescriptor`, `stageChip`, widths and agent action mapping, recognise only Build/Review/Approved and hard-code green Approved. A follow-up must add Ready, blue Approved and safe stage/action/precedence handling; native GitHub verdict badges stay separate. The requested D:/Git checkout predates those label consumers; the current default-branch files were inspected read-only.

Installed standalone Crew's `REVIEW_ROLES`/`reviewLabels` project only three manifest keys; `reviewLabelBefore`, land and status need a fourth-stage follow-up. In particular a ready-only PR can be invisible to old Crew's rework hook, so a purely local tell may invalidate approval without emitting a remote Build. The shared workflow cannot observe a local-only operation. Teach Crew to clear Ready before work/review and expose approval versus readiness without turning status into a label writer or CI watcher. Retain the independently tracked manifest-outage fallback gap. The requested D:/Git/crew snapshot predates standalone integration; neither it nor the installed tool is edited here.
