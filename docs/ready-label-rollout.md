# Ready labels: GitHub merge state and rollout

## Readiness rule

**Ready means an open, non-draft, same-repository/default-target PR, with or without review, with complete delivery through the existing deliverable validator and GitHub's head-bound mergeability/state: MERGEABLE plus CLEAN or HAS_HOOKS; UNSTABLE qualifies only when every nonpassing check is non-required and positively proven to be our own advisory check. BLOCKED/BEHIND/DIRTY/DRAFT do not qualify; UNKNOWN gets short bounded retries. Positively proven zero-required-context repositories instead retain #59: every latest head check succeeds or is skipped, latest legacy statuses succeed, and at least one real non-evaluator CI success is verified. Unknown protection never means zero. Review/Approved still come from review events with the existing coverage; active Review and unresolved changes-needed or explicit rework veto Ready, but absence of review does not. Either covered Approved or unreviewed Build becomes Ready when the applicable rule and delivery qualify.**

GitHub, not our own selection of required check attempts, owns the protected decision. The xrbuild #124 regression has a green PR CI check and a later same-name red dispatch check on the same head: the person's observed GitHub CLEAN must qualify with complete delivery. The committed fixture identifies the historical CLEAN envelope as generated from that report; current post-merge API evidence is MERGED/UNKNOWN. No live relabel, reopen or rerun is performed.

## What Ready guarantees

| At the evaluated snapshot | Ready guarantees | Ready does not guarantee |
| --- | --- | --- |
| Delivery | Open, non-draft, complete delivery on the evaluated head | No unpushed local work or dirty files exist; GitHub cannot see them |
| Checks | The existing GitHub merge-state policy or proven-zero-context fallback qualifies | Every test ran: a skipped non-required job counts as passed for GitHub; make must-run package tests required and prevent skipped test execution from satisfying their gate |
| Review | No active review or unresolved changes-needed/explicit rework obligation | A review occurred: Ready alone implies none; only the Approved stage denotes covered approval when shown, and later commits may invalidate it |
| Freshness | Bounded fresh-snapshot checks and guarded stage writes | Continuous real-time truth, a fixed scheduling SLA, or merge permission; later events can invalidate the result |

Ready cannot inspect worker checkouts or unpushed commits. Repositories should make critical package-test jobs required, with an aggregate gate that fails if real tests were skipped unexpectedly; GitHub can even accept skipped required jobs as satisfying protection. No settings are changed here. No new variable, opt-in or caller edit is needed in any repository for stage continuity/review vetoes; pinned installations still update shared workflow and tooling references together.

## Head-bound evidence and review semantics

`ready-label-capture.mjs` stores a fresh external Approved webhook's immutable head SHA in an App-authored `delivery-review-v1` comment after exact actor/name/timestamp issue-event matching and authorization. Native reviews use commit_id. Copied user comments, old naked Approved labels, Crew's local reports and green CI cannot create approval. Synchronize head/time evidence is also captured before coalescing so a later push invalidates an uncaptured older approval even if completion replaces that push's pending evaluator. Pushes do not finish an in-progress review. Capture is idempotent and event-preserving; its failure is visible, not a successfully discarded event.

Active Review precedes older verdict display and survives pushes and green CI, until a later verdict or explicit abandonment. A later native changes-requested verdict ends that active display in Build; it does not permit Ready. Unresolved native requests, Crew Review-to-Build findings and explicit external Build after a Review, Approved or Ready lifecycle veto Approved and Ready until a later authorized approval. Native requests still need that reviewer's resolution or dismissal; another reviewer's approval and comments cannot clear them. An initial Build without that history is not a review request. Own generated Build/Approved/Ready churn never creates or resolves a rework obligation. Equal-second native/label resolution is ambiguous and fails closed, including the first native approval and an external Build in that same second: native/issue endpoint IDs never decide whether that Build is rework. An uncovered human push loses approval coverage, not an active review or rework veto; only narrow proven delivery-App descendants retain coverage. Old approval invalidation alone is not a new veto. Reopening retires prior-lifecycle label obligations and never restores approval/assignments; unresolved native requests retain their resolution rules. Closed/merged cleanup removes all four managed current/historical assignments and preserves unrelated labels.

Readiness and preliminary exclusivity also defer when a currently assigned Review or potential rework Build cannot be reconciled with valid exact-name history: no addition, a latest visible removal, or invalid ordering means no Ready certification and no deletion of that veto. Nonempty older Approved/Ready history, a different alias's addition, or an older native approval cannot stand in for the missing current assignment. The next subscribed event can reevaluate once history appears; no timer or latency guarantee is introduced. An initial Build can still reach review-free Ready once its source is established.

Open-PR transitions validate and add the replacement stage before removing old stages, with fresh snapshot/retry guards around writes. This avoids the Approved-to-Ready gap observed on herdr-app PR 181; temporary overlap is preferable to no stage. Early invalidation, deferred capture, snapshot compensation and unavailable-evidence cleanup also retain an existing stage or add conservative Build before removing sole Ready. Cleanup-only App reads establish PR identity, label definition and assignment safety, never readiness or approval certification. Replacement/write failures remain visible; closed/merged PRs intentionally have no stage. External writers and non-atomic APIs remain limits, not a transaction guarantee.

For protected repositories, GraphQL identity must match repository, PR number, exact current head and base on every coherent snapshot. CLEAN/HAS_HOOKS does not enumerate required attempts. UNSTABLE alone paginates the head rollup: GitHub's per-PR isRequired must be false for each nonpassing item, and exact advisory name, Actions App, repository/head, suite, current run attempt, job/check URL and trusted shared-workflow provenance must agree. Names alone, external statuses, required failures and unknown/incomplete evidence cannot qualify. UNKNOWN retries after 1s/2s, then reports exhaustion without Ready; changing snapshots retry fresh reads up to three evaluations. No permission increase or write-token certification fallback is used.

## Positively established zero required contexts

GitHub CLEAN is a weak signal on unprotected private/free-plan repositories such as MyConfigs and .xrbuild. Actual effective/classic discovery must positively establish zero required contexts, including independent absence proof when REST protection reads are refused. Then #59's all-head policy remains: completed success/skipped checks, success-only statuses and a positively verified real non-evaluator CI success. Pending, failed, canceled, neutral, unknown, empty, skipped-only, status-only and evaluator-only evidence never qualify. Only the provenance-verified current evaluator check is excluded; every other latest advisory check remains a gate. Required attempts are not independently selected for protected repositories.

## Exact caller change

Edit only the separate advisory `.github/workflows/review-labels.yml`, never delivery or product CI/test subscriptions. The graph contains only advisory discovery/capture/reconciliation, checks out trusted tooling rather than PR branches, and never executes producer artifacts. Keep the existing read permissions, including Pull requests read, and existing App Pull requests write; do not broaden installed caller ceilings.

<!-- ready-labels-caller:start -->
```yaml
# Copy to .github/workflows/review-labels.yml; keep delivery/test callers free of label events.
name: Review labels

on:
  pull_request_target:
    types: [opened, labeled, unlabeled, synchronize, edited, converted_to_draft, ready_for_review, reopened, closed]
  pull_request_review:
    types: [submitted, dismissed]
  workflow_run:
    # Use this repository's actual CI/delivery workflow names; NEVER include Review labels.
    workflows: [CI, Delivery]
    types: [completed]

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

### Fan-out, own writes and exact seven-consumer update

The task's read-only default-branch inspection found expanded callers and existing App id 4942462 in all seven repositories. For **each row**, edit only `.github/workflows/review-labels.yml`: set workflow_run types to `[completed]`; delete check_run, check_suite and status mappings; add `opened` to the PR types if absent; add the caller-level own-App `if` above. Preserve all remaining events, permissions, secrets, reusable reference and exact workflow names. No external repository is edited here.

| Repository | Preserve `on.workflow_run.workflows` |
| --- | --- |
| `timurproko/xrbuild` | `[CI, Delivery]` |
| `timurproko/crew` | `[CI, Delivery]` |
| `timurproko/a1` | `[Development validation, Delivery, Full regression, Complete regression implementation, Stable candidate validation]` |
| `timurproko/herdr-app` | `[CI, Delivery]` |
| `timurproko/MyConfigs` | `[CI, Delivery]` |
| `timurproko/.xrbuild` | `[Workspace CI, Delivery, MANO plugin contracts, SOMA harness contracts]` |
| `timurproko/xrbuild.dev` | `[CI, Delivery]` |

MyWorkflows self producers remain `[Test, Delivery (this repository)]`, using the reviewed remote @main reusable graph, never a PR-local review graph. Pinned installations align `uses` and `tools_ref` together. Existing superset Actions-policy allowlists need not change; there is no settings/declaration/policy apply. Historical adoption references herdr-app #163, crew #34, xrbuild #114 and MyConfigs #16 are not outstanding work; a1, .xrbuild and xrbuild.dev now also have callers.

Installed moving-main callers remain valid without mandatory new inputs/scopes. Equivalent shared job-level guards immediately skip their redundant pending/check events and own open-PR label writes before runners, discovery or the concurrency group. The caller guard additionally skips the whole invocation. App id and Bot login are bound together, not a generic bot test or hard-coded managed label name. Unknown/custom App identities conservatively retain the normal downstream minted-App guard. Closed-PR late additions and people/other bots remain subscribed.

After the App sets Ready, its own add/remove-label events produce only immediately **skipped** advisory entries (or a skipped caller), not a new queued/pending reconciliation check behind the mutex. With other work complete, the checks list remains settled rather than showing “some non-required checks are still in progress” solely because Ready was added. This does not claim unrelated real CI is complete.

### Coalescing and expected lifecycle counts

The sole live-state assignment writer has native one-running/one-pending per-PR concurrency, cancel-in-progress false, no FIFO max queue. New pending requests replace older pending requests; running writes finish. Every survivor reads current PR/review/delivery/GitHub state, not the triggering event's desired stage, so reverse discovery order is safe. Immutable capture happens before that queue and cannot be replaced by CI completion. Delivery's old readiness job now only captures push evidence; it does not certify or write stages. Closure recovery has a separate closure-only queue and cannot cancel differently named open-PR jobs. The zero-context fallback's self-check exclusion is unchanged.

Old workflow records are approximately `3W+P+L+A+R+C+S+T`, new records `W+P+L+A+R`: W=producer attempts, P=relevant lifecycle/body events, L=external labels, A=own App labels, R=reviews, C=check-run events, S=suite events, T=statuses (requested is absent for reruns). For W=2/P=4/L=2/A=4 and no other sources: 16 → 12 records and 16 → 8 expensive requests before coalescing, with capture jobs counted separately. Own App records immediately skip. For P=synchronize/edited/ready_for_review/closed, Delivery removes its three former open-PR evaluations; its push-capture job and existing closed-PR cleanup fallback remain separately counted. A burst leaves at most the running evaluator and one pending evaluator; no minutes-long historical FIFO queue. Legacy callers keep workflow records until edited, but shared filtering/coalescing already reduces expensive jobs.

Completion-only intentionally does not wake on a same-head rerun becoming pending or individual external check/status changes; the next subscribed lifecycle/review/label/producer-completion event recomputes current state. Preserve all relevant explicit CI/Delivery producer names. Missing subscriptions, GitHub startup/lazy-state computation, API/history delays, explicit cancellation and non-atomic external label writes remain limits; no fixed scheduling SLA, timer or automatic historical sweep exists.

## Private-repository red advisory checks: evidence access, not failed CI

Forbidden readiness evidence reads remain successful advisory readiness-unavailable results after guarded stale-Ready cleanup, never Ready certification. Actual App cleanup/write failures still fail. Notices retain sanitized method/path, credential role and allowlisted rate-limit/retry/request-id headers; no token, subprocess environment, request/response body or arbitrary server text is logged. Secondary limits get bounded same-credential backoff for safe requests; ordinary refusals and primary exhaustion are not hammered. Non-idempotent comment creation is not blindly replayed. No App reinstall, permission widening, secret rotation, settings change or write-token certification fallback is authorized.

## Historical palette and application follow-ups

The source recolour required PR #55 **before semantics PR #56**, then a guarded observation PR; the reference palette is now aligned, so do not repeat that migration. Approved lime remains 7a9a01, distinct from Build 9a6700 and Ready 1a7f37. The recorded GitHub Light/Dark preview measured 6.45:1 and 6.61:1 text contrast. No live labels were changed for these previews. Herdr/Crew display and local review-lifecycle integration, including manifest-outage fallback, remain separately owned application work; this shared change does not edit those repositories.
