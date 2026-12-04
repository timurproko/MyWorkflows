# Green Ready: contract and per-repository adoption

## Meaning and ownership

The four permanently stable keys in version-1 `labels/base.json` are `review-changes-needed` (build, ochre `9a6700`), `under-review` (review, purple `840479`), `review-approved` (approved, lime `7a9a01`) and `merge-ready` (ready, green `1a7f37`). Each has an empty description; current names and `previousNames` remain editable. Green now means Ready, not merely review-approved. Names distinguish the stages without relying only on colour, in GitHub light solid and dark outlined/tinted labels.

Ready is the single merge-ready end state **with or without review**: required CI succeeds on the current head, all Implementation outcomes are ticked, linked OpenSpec tasks/finalization are valid, and the PR is open, non-draft, same-repository, targets the discovered default branch and has no known merge conflict. Approved means approval covers the head while Ready's conditions are unmet; it shows immediately even with pending or failing CI, then becomes Ready once delivery and checks qualify. Review means an active review; Build means work/draft/incomplete delivery or no covering approval and non-green required CI. Outstanding changes requested blocks both Ready and Approved; active Review takes precedence over Ready. The four stages are mutually exclusive and advisory, never merge authority or required checks.

`ready-label-capture.mjs` captures a fresh external Approved **labeled webhook's head SHA**, not the head at job execution. It demands an unambiguous exact name/actor/timestamp issue-event match and current write authority, and saves an immutable App-authored `delivery-review-v1` comment. That record is necessary because Crew reports are local files, not native GitHub reviews. Only that App's records with verified source history/actor are read. Copied user comments, old naked Approved labels, timestamps on commits and green CI cannot create approval. Native authorized approvals use `commit_id`; each reviewer's latest decisive verdict survives comment-only submissions, so comments neither erase approval nor resolve outstanding changes. Dismissals, external Build/Review assignments, external approval removal and reopening invalidate old approval; that alone does not prevent unreviewed Ready. Outstanding native changes-requested verdicts still veto Ready, including across pushes and despite another author's approval. Review followed by external Build is Crew's blocking-verdict sequence until a decisive approval resolves it; starting/abandoning another review does not resolve blocking findings; plain Build after Approved is rework/invalidation, not a permanent negative review. Finding resolution is folded chronologically, separately from current approval coverage: native approval resolves earlier Crew findings, and the same reviewer's Crew approval resolves their earlier native request. Another author's approval cannot clear a native request; comment-only reviews cannot resolve findings. Ordinary later work, an uncovered push or approval removal can revoke coverage but cannot resurrect already-resolved findings. A genuinely newer request still blocks. The workflow cannot read Crew's local report or distinguish every manual imitation of that sequence. Own generated Build/Approved/Ready churn never invents or revokes approval. Historic assignments are not backfilled; fresh approval evidence is necessary only to claim review coverage, not to become Ready.

Ready intentionally hides whether review occurred: inspect the immutable App approval comment or native review history/commit id. The retained record can refer to an older head and must still pass invalidation/coverage checks. Unreviewed Ready creates no approval record; no fifth label is added.

A human test-fixture commit after an approved head is still unreviewed: herdr-app `4d259bd..0887ca2` needs delta review to count as approved, but finished delivery plus green CI now qualifies as Ready without review. Only proven delivery-App finalization/refinalization, exact restore-for-refinalization transformations, or App-authored clean base merges preserve coverage. Restore verifies byte/mode-preserving archive-to-active moves, acceptance removal, and canonical spec reset to the actual merge-base; a matching message or bot identity alone is insufficient. Both GitHub author and committer must match the delivery App; affected spec scope comes from the approved snapshot. Base merges need target ancestry plus exact `git merge-tree` equality, in an isolated bare data repository with no checkout/hooks/PR code. Replaced history, unknown identities and truncated evidence fail closed.

Effective inherited rulesets and classic protection, including App pins, define required checks. Desired protection declarations and built-in desired gates are **not** a readiness floor; settings diagnostics remain separate. Denied/hidden classic REST protection is checked through read-only GraphQL Ref protection: a proven classic state resolves that read's uncertainty without erasing any unresolved effective-rules error. Missing, red, pending, queued, in-progress, skipped, neutral, cancelled and timed-out required checks are not green. Latest attempts are selected independently by reporting App and legacy-status source; an unpinned same-name status and check must both succeed, and statuses cannot certify an App pin. Non-required advisory checks do not become gates when required contexts exist. No protections, bypasses or App installation grants are changed.

### Positively established zero required contexts

Ready still requires complete non-draft same-repository delivery into the default branch. With **proven zero** required contexts, every latest head check (by name and reporting App) must be completed `success` or `skipped`; every latest legacy status (by context) must be `success`. Pending, queued, in-progress, failure, neutral, cancelled, timed_out, action_required and unknown conclusions still block, including unrelated advisory checks. Successful reruns supersede old failures; pending reruns supersede old success. The nonempty-required-context path remains unchanged and success-only: skipped required checks still block this advisory evaluator.

Additionally, at least one latest completed **success** must have a verified non-evaluator GitHub Actions workflow producer. The read-only proof ties the same repository/head, run/current attempt, successful job, exact check URL/id, suite and Actions App to a workflow path and known reusable references. The executing run and graphs containing the shared Delivery or Review labels evaluators cannot supply that witness. Unknown/denied/ambiguous producer evidence does not qualify; another independently verified producer may. Reads are bounded to 30 producers and 30 job pages per producer, without a write-token fallback or new grants. Empty, skipped-only, legacy-status-only and evaluator-only evidence never grants Ready. Third-party checks remain gates but alone cannot supply this conservative workflow witness.

This repairs the three intentionally skipped maintenance-job blockers in the historical `.xrbuild` PR #34 open-head replay, using its separate CI workflow's real success. PR #34 is merged; closure cleanup wins, and no live reopen/relabel/rerun is implied. The audit's private fallback limitation described the earlier success-only policy, not the policy after this fix ships. Ready remains advisory: accepting skips does not install protection or detect CI that emitted no check.

Only the **currently executing evaluator's own advisory check** may be excluded. Runtime run ID/attempt/job, referenced trusted reusable workflow, exact Actions job/check URL, suite, head and GitHub Actions App identity must agree. This is not a name-based advisory allowlist: discovery, other evaluator jobs/attempts and every other advisory job remain checked. Missing provenance never grants an exception. Latest attempts are selected before excluding this one check so old superseded failures do not reappear.

Unknown protection is never zero requirements. For private repositories where effective-rules REST is forbidden, an alternative proof requires the named branch to report `protected: false`, GraphQL classic protection to be explicitly null, and an empty **complete inherited** GraphQL rulesets connection. Denied/partial reads, nonempty rulesets or pagination uncertainty remain unknown; no extra Administration grant or write-token fallback is used.

### Queued review/approval events

A latest active Review takes display precedence over prior unresolved findings, which remain a veto against Approved/Ready until a decisive authorized verdict resolves them. Ending/abandoning a review does not resolve those findings.

A different queued event can observe a newly assigned external Approved label before its labeled webhook persists the immutable approval record. If readiness would otherwise demote it, recomputation defers conflicting writes with `awaiting-approval-capture`; it does not infer a head, manufacture a record or certify the assignment. The original exact webhook can then capture its immutable head idempotently. A proven later synchronize still invalidates an uncovered assignment. Old naked assignments are never retrospectively bound to heads; a lost capture can leave an advisory assignment waiting for a fresh explicit review event. App-authored stage changes and their own-write webhook replays do not create or revoke coverage.

### Diagnosing a waiting stage

The log distinguishes `protection unknown` with source/HTTP status, `non-default target`, and each missing/pending/non-success context, including an expected App pin or wrong-App evidence. Unproven descendant coverage is reported separately from the CI/protection blocker; an unresolved approval-capture window has its own deferral reason. Text is escaped and bounded to one command-safe log line.

`reconcileReadyLabel` rereads head/body/review/check snapshots before and after writes. Synchronize first removes Ready unconditionally and retires the old active-review lifecycle, then recomputes. An uncovered push with pending CI shows Build; an allowed descendant retaining approval shows Approved while pending; either becomes Ready with completed delivery and new-head green CI. A required rerun becoming pending/red drops Ready to Approved if still covered, otherwise Build. External Build/Review events supersede old approval even at unchanged SHA. Closed/merged cleanup removes all four managed roles' current/historical assignments, including Approved and Ready aliases. Reopening never restores old approval/assignments, but may compute fresh unreviewed Ready from complete delivery and successful checks. Unrelated labels survive; DELETE 404 requires confirmed access and absence.

These are event-driven evaluator guarantees, not zero-latency transactions: webhook delay, missing subscriptions, denied reads, failed writes, bounded queues and GitHub's non-atomic read/DELETE/add race can delay removal. No timer, lease, heartbeat, check watcher, automatic historical sweep or cross-controller lock exists. Required checks remain the actual merge gate.

## Automatic definition migration (no per-repository label commands)

Moving-main delivery callers create Ready and recolour existing Approved to lime `7a9a01` on their next forwarded delivery event, whether a repository already took blue `0969da` or still has the old green `1a7f37`. Existing keys, ids, names and aliases remain stable; idle repositories wait, pinned consumers update reusable ref and matching `tools_ref`. No manual label creation/recolour, live apply, prune, sweep, new variable or Issues grant is needed. The assignment writer verifies the target definition's name/colour and waits with a warning if base sync has not yet created/recoloured it, rather than implicitly creating an incorrectly coloured issue label. Opt-out `DELIVERY_LABELS_ENABLED=false` still occurs before label reads/token minting.

During the initial source rollout, MyWorkflows' new role had no reference id; the 2026-12-04 audit found all four source identities and palette observations aligned. The following remains the general bootstrap/identity contract, not unfinished migration work. Source sync creates it only if absent, never adopts a same-name existing definition. The source `label: created` webhook must come from the configured delivery App; the reference publisher verifies live id/node id and metadata and publishes the identity through its existing guarded manifest PR. A proven signed creation can fill Ready's still-unbound entry in an existing Approved-recolour reference PR, whichever migration webhook arrives first; an already-bound pending identity cannot be replaced. The maintainer merges that follow-up; consumer creation does not wait for its id. Other source roles retain snapshot/pending-PR drift guards. Source creation events use a multi-pending queue. A missed/failed creation event leaves visible unbound reference drift rather than unsafe name adoption; retry the signed event, not a manual rebind or destructive migration.

### Source reference PR 55: maintainer merge order

**Historical rollout, not current merge instructions.** The required order was [reference PR #55](https://github.com/timurproko/MyWorkflows/pull/55) **before semantics PR #56**, then the lime-observation follow-up. The 2026-12-04 audit found desired palette and source observations aligned; do not rerun this migration. PR #55 accepted the observed blue Approved snapshot and Ready's App-created identity, not the final palette choice; #56 retained those reference fields while changing desired Approved to lime. The conditional failure modes below explain the guards and preserve the rollout history.

If #56 lands first, the source still has unaccepted blue drift and a pending reference PR. Safe sync refuses to recolour source Approved; Ready's existing source identity remains unbound until accepted. Consumers can nevertheless turn lime on their next events, so the source can remain blue while consumers are lime, and the source assignment writer can warn that its definition awaits synchronization. There is no automatic data loss or inevitable merge conflict. More importantly, a reference-reconciliation event while blue is still unaccepted can propose blue as desired metadata again; do not blindly merge a regenerated PR that would revert desired lime. Merely closing #55 does not accept its observations or solve drift. If order was reversed, the maintainer must inspect the latest proposed manifest and retain desired lime plus the verified blue reference/Ready identity in a reviewed resolution before source sync resumes; never force label writes or fabricate ids.

After #55 then #56, a normal forwarded delivery event safely PATCHes the same source Approved id blue -> lime. Its edited webhook opens the next guarded reference PR recording observed lime; the **maintainer merges that follow-up after #56**. No live label apply/prune/sweep is needed. Tests cover both the pending and unaccepted-drift refusals, accepted-blue -> lime, follow-up observation and retry/idempotence.

### Lime appearance

Exact Approved lime is `7a9a01`, distinct from ochre `9a6700` and Ready green `1a7f37`. A local DOM preview using GitHub's native label components/CSS was inspected in both themes: GitHub Light renders black on lime (6.45:1 measured text contrast); Dark derives `rgb(146,186,1)` text on an 18%-alpha tint (6.61:1 composited contrast). Both side-by-side previews distinguish all four named stages. Proof paths and measurements are recorded in `docs/plans/ready-label-semantics.md`; no live labels were changed for the preview.

## Exact caller change

**Only edit/add the separate advisory `.github/workflows/review-labels.yml`. Do not add these subscriptions to `.github/workflows/delivery.yml`, product CI/test workflows, or jobs calling them.** Even skipped required jobs can overwrite failed gates. The reusable label graph contains only advisory discovery, immutable evidence capture and per-PR reconciliation. It never checks out the triggering PR branch or executes workflow-run artifacts. The self-caller also uses the reviewed `@main` graph, because pull_request_review can resolve local reusable YAML at a PR merge ref. Writes use a separately minted App token with existing Pull requests write; the caller token supplies read-only evidence. Missing read rights warn/drop Ready, never fall back to write credentials for certification. Manual dry runs remain read-only.

For herdr-app, crew, xrbuild and MyConfigs, this complete file is equivalent to `templates/review-labels-caller.yml`. The **2026-12-04 read-only consistency audit** confirmed their expanded callers installed on their default branches, not merely in open adoption PRs; herdr-app #163, crew #34, xrbuild #114 and MyConfigs #16 are historical adoption references. The newer fan-out change below removes redundant requested/suite ingress, not CI-dependent readiness. The withdrawn CI-independent/review-only-caller proposal does not apply.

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
    types: [in_progress, completed]
  check_run:
    types: [created, completed, rerequested]
  status:

permissions:
  contents: read
  pull-requests: read
  actions: read
  checks: read
  statuses: read

jobs:
  review-labels:
    # App 4942462 = openspec-ci. Bind both identities; unknown Apps take the safe path.
    # Ignore all its open-PR assignment churn, regardless of editable label names.
    if: >-
      vars.DELIVERY_LABELS_ENABLED != 'false'
      && !(github.event_name == 'pull_request_target'
        && (github.event.action == 'labeled' || github.event.action == 'unlabeled')
        && github.event.pull_request.state == 'open'
        && vars.DELIVERY_BOT_APP_ID == '4942462'
        && github.event.sender.type == 'Bot' && github.event.sender.login == 'openspec-ci[bot]')
    uses: timurproko/MyWorkflows/.github/workflows/review-labels.yml@main
    secrets:
      app_id: ${{ vars.DELIVERY_BOT_APP_ID }}
      app_private_key: ${{ secrets.DELIVERY_BOT_PRIVATE_KEY }}
```
<!-- ready-labels-caller:end -->

The `workflow_run` subscription is essential: GitHub does not start check_run/check_suite workflows for Actions-created checks. Keep `in_progress` for same-head rerun invalidation (requested is not emitted for reruns) and `completed` for the final state. Drop redundant `requested` and `check_suite`; external providers retain `check_run` and legacy `status`. A completed-only caller would leave stale Ready during same-head reruns. Do **not** use `workflows: ['*']` or include Review labels. Discovery rejects evaluator paths and resolves paginated commit associations even when webhook PR arrays are empty. Old-head events never certify old evidence for replacement heads; an already associated live-state wake-up instead evaluates fresh replacement-head checks.

### Fan-out, own writes and exact seven-consumer update

The later read-only fan-out-task inspection found the expanded caller and `DELIVERY_BOT_APP_ID=4942462` installed in **all seven** named repositories, including a1, .xrbuild and xrbuild.dev. For each, change only `.github/workflows/review-labels.yml`: replace `on.workflow_run.types: [requested, in_progress, completed]` with `[in_progress, completed]`, delete the entire `on.check_suite` mapping, and add the `jobs.review-labels.if` guard shown above. Preserve every other event, permission, secret, reusable reference and exact producer list:

| Repository | Preserve `on.workflow_run.workflows` |
| --- | --- |
| `timurproko/xrbuild` | `[CI, Delivery]` |
| `timurproko/crew` | `[CI, Delivery]` |
| `timurproko/a1` | `[Development validation, Delivery, Full regression, Complete regression implementation, Stable candidate validation]` |
| `timurproko/herdr-app` | `[CI, Delivery]` |
| `timurproko/MyConfigs` | `[CI, Delivery]` |
| `timurproko/.xrbuild` | `[Workspace CI, Delivery, MANO plugin contracts, SOMA harness contracts]` |
| `timurproko/xrbuild.dev` | `[CI, Delivery]` |

No external repository is edited here. Moving-main installed callers already benefit from equivalent **job-level** guards on every shared job, before runner allocation, matrix/concurrency admission, discovery or token minting. Adopting the caller guard additionally skips the whole reusable invocation. The identity pair is the existing configured App id plus Bot login, not a generic bot test or editable label name; unknown/custom App ids conservatively retain the normal path and downstream minted-App guard. No new variable, scope or setting is required. Closed/merged late additions still run cleanup; people and other bots still trigger evaluation. Pinned installations align `uses` and `tools_ref` together.

After the App sets Ready, its own add/remove-label events produce only immediately **skipped** advisory entries (or a skipped caller), never a queued/pending reconciliation check behind the PR mutex. With product/delivery checks otherwise complete, the checks list remains fully settled rather than showing “some non-required checks are still in progress” solely because Ready was added. This does not claim that unrelated real CI is complete.

Immutable approval capture and synchronize push evidence finish before coalescing. A distinct event-preserving capture lane stores immutable App-authored source records; a fresh capture completion wakes evaluation even after a competing evaluator deferred. The shared writer mutex remains `queue: max`, `cancel-in-progress: false`: lightweight obsolete ingress exits **successfully** before expensive setup when a proven newer pending same-PR writer exists. Raw native replacement was rejected because canceled differently named advisory jobs would gate zero-context readiness. Physical lightweight jobs still drain; no native one-slot or fixed latency SLA is claimed. Unknown/denied scheduling evidence evaluates normally. No latest advisory check is ignored or accepted merely because it was canceled. Changed snapshots retry fresh reads up to three times, then fail visibly without Ready certification.

Lifecycle count model: `3W + P + L + A + R + C + S + T` old workflow records versus `2W + P + L + A + R + C + T` after caller adoption (requested is absent for reruns). W=producer attempts, P=relevant lifecycle/body events, L=external labels, A=own App labels, R=reviews, C=external check-run events, S=suite events, T=statuses. A records now immediately skip all jobs. For W=2, P=4, L=2, A=4 and no other sources: 16 → 14 records, 16 → 10 expensive requests before coalescing, plus four existing delivery fallback requests and separately counted capture jobs. A burst executes the running evaluation and a surviving current-state evaluation while intermediate wake-ups exit successfully. Legacy callers keep their workflow-record volume until edited, but shared filtering/coalescing already reduces expensive jobs. GitHub startup, bounded search/queue capacity, explicit cancellation, API/history delays and external writer races remain limits.

The **2026-12-04 07:37–07:45 UTC audit snapshot** gives these exact producer lists and adoption states. It is dated evidence, not continuous monitoring; re-read before undertaking a follow-up. Later in this task, `.xrbuild` PR #35 was verified merged at 08:13:32 UTC and its default-branch review caller was verified present; do not duplicate that adoption work.

| Repository | Adoption at the audit snapshot | Exact `on.workflow_run.workflows` value |
| --- | --- | --- |
| `timurproko/herdr-app` | Expanded caller installed | `[CI, Delivery]` (`tests.yml`, `delivery.yml`) |
| `timurproko/crew` | Expanded caller installed | `[CI, Delivery]` (`tests.yml`, `delivery.yml`) |
| `timurproko/xrbuild` | Expanded caller installed | `[CI, Delivery]` (`ci.yml`, `delivery.yml`) |
| `timurproko/MyConfigs` | Expanded caller installed; private protection/fallback evidence remains distinct | `[CI, Delivery]` (`ci.yml`, `delivery.yml`) |
| `timurproko/a1` | Missing review caller; preserve its existing delivery release-reopening extension | `[Development validation, Delivery, Full regression, Complete regression implementation, Stable candidate validation]` |
| `timurproko/.xrbuild` | Missing on default branch at audit time; draft adoption PR #35 already assigned | `[Workspace CI, Delivery, MANO plugin contracts, SOMA harness contracts]` |
| `timurproko/MyWorkflows` | Expanded self-caller installed; fixed remote reusable `@main`, never a PR-local graph | `[Test, Delivery (this repository)]` |
| `timurproko/xrbuild.dev` | Missing delivery/review callers and standard credential names; separate full bootstrap | During migration `[CI, Landing checks, Publication script tests, Delivery]`, then `[CI, Delivery]` only after real producer consolidation |

All rows use the same event types and read-permission additions above; preserve App variable/secret names. Additional test-producing workflows are included for a1/workspace so a required gate there does not wait for an unrelated later event. Recheck names if workflows are renamed or new required producers are added. Pinned installations change both `uses` revision and `with.tools_ref` together.

Crew/herdr Actions event-policy repairs were already completed before that audit. Herdr had successful actual reconciliation after repair; crew had no post-repair run yet, which is an evidence gap, not authorization to repeat the repair. Crew and MyConfigs still had blue Approved definitions awaiting ordinary current-main sync; do not recolour them manually. MyWorkflows/xrbuild/a1 declarations/live policies had separate audit findings; none are applied here. Private `.xrbuild` and MyConfigs protection REST denials alone do not prove zero rules: the running evidence token must independently obtain the complete proof above. Identical enforced merge protection on private free-plan repositories is not promised by copying callers or by this fallback fix.

For public repositories with restrictive Actions policies, a separately authorized follow-up must also declare the separate caller path in `.github/protection.json`'s existing workflow-events entry and retain existing paths/events while adding `pull_request_review`, `workflow_run`, `check_run`, `check_suite`, `status`; retain `pull_request_target`/`workflow_dispatch`. MyWorkflows already declares the expanded events; this change updates no declaration or live policy. The follow-up must inspect fresh policy and obtain separate named-repository authorization for any live apply. Do not silently change App grants to resolve missing evidence permissions.

## Ruleset-only readiness repair and read-only adopter snapshot

The 2026-12-03 xrbuild diagnosis is not a ruleset-context mismatch. [Run 47160021365](https://github.com/timurproko/xrbuild/actions/runs/47160021365) successfully read effective ruleset 26798547 and both required contexts, but its settings diagnostic recorded classic-protection REST 403. The old readiness wrapper proved classic absence through GraphQL yet retained the resolved unknown status, so [run 47165696064](https://github.com/timurproko/xrbuild/actions/runs/47165696064) stopped at the misleading combined message. Independent effective discovery fixes this without caller edits, Administration grants or settings changes. Real-response fixtures preserve CI required's App 15368 pin and delivery / Delivery check's exact reusable-job name.

| Repository | Default | Observed protection |
| --- | --- | --- |
| xrbuild | main | Rulesets: CI required pinned App 15368; delivery / Delivery check; no classic rule |
| herdr-app | main | Rulesets: CI required; delivery / Delivery check; classic REST 404 |
| crew | main | Rulesets: CI required; delivery / Delivery check; classic REST 404 |
| MyWorkflows | main | Rulesets: Delivery tooling tests; delivery / Delivery check; classic REST 404 |
| MyConfigs | main | None: branch unprotected, GraphQL classic null and complete inherited rulesets connection empty; REST protection reads forbidden |

This is a read-only dated configuration snapshot, not a settings rollout or claim that all adopters have a stuck PR. [The repair plan](plans/ready-not-reached.md) also records the xrbuild#118 queued-capture/restoration flaps and herdr-app#161 Review-precedence flap. In both inspected timelines the first Approved addition was an external verdict by the coordinator-identified Crew credential; the App restored existing coverage, not fabricated approval. Native GitHub review arrays were empty, so local Crew reports cannot be independently read from GitHub.

### Recompute an already-green open PR without pushing

After the shared fix merges, moving-main callers use it on the next subscribed event. To request recomputation without editing a PR or labels, use GitHub Actions **Re-run all jobs** on that open PR's previous Review labels run. In CLI form the reported run's exact syntax is `gh-axi run rerun 47165696064 --repo timurproko/xrbuild`. A full rerun re-resolves the moving-main reusable workflow; tooling checkout also reads tools_ref main. Unlike a full rerun, a single-job/failed-job rerun can retain the original reusable workflow revision, so prefer the full run.

**Do not run that concrete recovery expecting Ready now:** xrbuild#117 was already merged at 2026-12-03T17:49:35Z during diagnosis. Closure cleanup takes precedence; do not reopen it or manually assign Ready. For another still-open PR, substitute its associated Review labels run ID and repository. Fresh current-head checks, delivery, target, review and permission evidence must still qualify; rerunning does not override them. The caller has no workflow_dispatch, so `workflow run review-labels.yml` is not a valid recovery command. No rerun/dispatch was executed by this change, and label events must never be added to required delivery/test graphs as a recovery shortcut.

## MyConfigs readiness 403 and legacy delivery permissions

MyConfigs [run 47124908395](https://github.com/timurproko/MyConfigs/actions/runs/47124908395), readiness job `144318504932`, successfully minted/revoked the repository App token with Pull requests write. Its separate evidence GITHUB_TOKEN had only Contents/Metadata read. The missing capability was **Pull requests read on that job's evidence token**, not an absent installation, missing private-key secret or App write grant. The shared readiness job now explicitly requests Contents read and Pull requests read, within the existing delivery caller's ceiling. No App reinstall, secret rotation, repository setting change or Issues grant is needed: the maintainer ships this shared correction and a normal delivery event uses it.

This does not grant extra Actions/checks/statuses/protection access to legacy delivery callers. Do not request scopes above their ceilings (that can reject the whole reusable workflow), and never use the write token as a certification fallback. MyConfigs #16's expanded advisory caller is installed as of the 2026-12-04 audit; keep it unchanged for continuous full check evidence. That separate job cannot grant rights retroactively to the delivery readiness job. Unknown further evidence still warns/fails closed. No live settings were changed during diagnosis.

## Private-repository red advisory checks: evidence access, not failed CI

`.xrbuild` [run 47292979129, job 144905592735](https://github.com/timurproko/.xrbuild/actions/runs/47292979129/job/144905592735) used shared tooling `b7ff6335...` and an evidence token with only Contents/Metadata/PullRequests read. The job exited 1 with a generic HTTP 403 warning. Protection REST refusals were already caught; the code could independently prove absence through branch/GraphQL reads, without Administration rights. The first uncaught CI-evidence request was:

```text
GET repos/timurproko/.xrbuild/commits/2bd0d31c6b52cbc89487ad7de6e8bf4307616d95/check-runs?filter=all&per_page=100&page=1
```

This path is reconstructed from call order, the job's permission ceiling and the contemporaneous no-review history; the historical log does not include endpoint telemetry or a recoverable expired job token. The regression fixture labels this distinction. Fresh signed-in reads prove `main protected:false`, null classic protection and a complete empty inherited rulesets connection. Those reads are independent absence evidence, not a claim that arbitrary forbidden protection reads mean no rules or that the historical job token was replayed.

MyConfigs also had failed readiness jobs `144318019152`, `144318309187` and `144318504932`. The inspected last job in [run 47124908395](https://github.com/timurproko/MyConfigs/actions/runs/47124908395) used older tooling `69c070d5...` and only Contents/Metadata read; its first PR read (`GET repos/timurproko/MyConfigs/pulls/16`) lacked PullRequests read, the previously documented defect. The newest sampled Delivery run `47130971383` skipped readiness after closure, so it is not proof of runtime recovery. Fresh reads found no open MyConfigs PRs and independently confirmed the same branch/GraphQL absence conditions. No event was manufactured for either repository.

A forbidden readiness evidence GET now returns `readiness-unavailable`, names the exact trusted request in a notice/summary and finishes the advisory runner successfully **without certifying Ready**. It removes stale Ready using cleanup-only App assignment reads/writes; those reads never substitute for certification evidence. If cleanup itself cannot be confirmed or an App write fails, the job still fails. Unknown protection likewise emits a notice, never a zero-context inference. Invalid inputs, malformed evidence and unexpected errors are not blanket-ignored. No workflow `continue-on-error` workaround, token widening, App reinstall, secret rotation, settings change or write-token certification fallback is introduced. Expanded callers remain necessary for full check/Actions/status evidence and prompt recomputation.

## What appears until adoption?

Conditional behavior for repositories still carrying an older caller. The dated table above supersedes the earlier inventory: herdr-app/crew are no longer labeled-only, and xrbuild/MyConfigs no longer lack a caller.

1. **Every moving-main delivery adopter:** definitions become four colours on its next ordinary delivery event. Existing delivery synchronize/body/draft events now run a separate advisory readiness job, so pushes clear Ready even before the expanded label caller is adopted. Required delivery/test job triggers are unchanged.
2. **Any remaining labeled-only caller:** a fresh external Approved addition records the webhook head and can show Ready immediately if required CI is already green and all reads/validators succeed. If approval arrives while CI is pending, it shows lime Approved. **Check completion alone does not wake the old caller**, so it stays Approved until another subscribed event reevaluates it or the expanded caller is adopted. Uncovered pushes show Build while CI is pending, then Ready with complete delivery/green CI without another review; permitted descendants retain approval and show Approved while waiting. Body edits also reevaluate. Older limited read tokens can leave requirements unknown, producing no Ready and an advisory warning.
3. **No label caller (a1/.xrbuild at the audit snapshot):** old Crew Approved assignments cannot be safely bound retrospectively to a head. Delivery push/body events can evaluate native/stored approval or grant unreviewed Ready when delivery/check evidence is available, but cannot read local Crew reports or invent review coverage. Claiming Crew approval needs the new caller plus a fresh approval assertion; becoming unreviewed Ready does not. CI completion/pending recomputation still needs the expanded caller.
4. **No completion/pending subscriptions:** there is also no prompt reaction to a same-head CI rerun turning pending/red. Ready can be stale until another subscribed event; this is why full caller adoption, not merely recolouring, is necessary. With the new caller it recomputes when tests/delivery finish and when pending/review/push/body/draft events arrive, subject to normal event/API delays.

## Separate application consumers (not changed)

Historical implementation-time observation (not a fresh application audit): Herdr's Git panel `pulls.js::MANAGED_STAGES`, `pullStage` and `stageLabels`, plus `main.js::stageDescriptor`, `stageChip`, widths and agent action mapping, recognise only Build/Review/Approved and hard-code green Approved. A follow-up must add Ready, lime Approved and safe stage/action/precedence handling; native GitHub verdict badges stay separate. The requested D:/Git checkout predates those label consumers; the current default-branch files were inspected read-only.

In that historical snapshot, installed standalone Crew's `REVIEW_ROLES`/`reviewLabels` project only three manifest keys; `reviewLabelBefore`, land and status need a fourth-stage follow-up. In particular a ready-only PR can be invisible to old Crew's rework hook, so a purely local tell may invalidate approval without emitting a remote Build. The shared workflow cannot observe a local-only operation. Teach Crew to clear Ready before work/review and expose approval versus readiness without turning status into a label writer or CI watcher. Retain the independently tracked manifest-outage fallback gap. The requested D:/Git/crew snapshot predates standalone integration; neither it nor the installed tool is edited here.
