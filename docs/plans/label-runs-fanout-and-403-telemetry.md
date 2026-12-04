# Coalesced review-label evaluation and refused-request telemetry

Status: approved by the coordinator; implementation in progress. Outcomes 1–2 are implemented; outcome 3 remains open.

## Problem, evidence and boundary

The investigation in crew task `ready-label-not-reached-2`, sections 2–3, measured 108 Review labels runs in 23 minutes on herdr-app (23 PR events, 85 workflow events), 40 in 20 minutes on xrbuild, and a 7m37s reconciliation queue delay. Final post-CI evaluations crossed merge and returned `changed-before-label`. These are repository-window measurements, not counts for one PR or proof that every run was redundant. The historical 403 discarded the request and response metadata; its underlying cause remains unproven.

At base `5284c9d` (#59), evidence-read refusals are advisory, but `labelApi` still discards request/header context. Both reusable label reconciliation and delivery readiness/closure use the same per-PR `queue: max`, allowing up to 100 pending jobs. Own-write rejection happens after discovery, checkout, setup, installation and App-token minting. The caller subscribes to three workflow-run transitions plus overlapping check families.

This repository has no OpenSpec root (`delivery openspec list --json` reports `root: null`). This committed plan and the draft PR carry the proposal without Automation. Scope is MyWorkflows only: no settings, grants, secrets, live label operations, sweeps, consumer edits, required-check changes or product CI changes. Keep trusted tooling checkout and existing credential ceilings. Never mark this PR ready or merge it.

## Design

### 1. Reduce ingress without removing decision inputs

- Change the template and self-caller workflow-run types to `[in_progress, completed]`, dropping `requested`. Retain explicit producer names and exclude Review labels itself. `in_progress` is deliberately retained: Actions check webhooks do not wake these workflows, and same-head reruns need a pending signal to clear Ready before completion. A completed-only caller would leave stale Ready during that interval. Requested is not emitted for reruns, so keeping it instead of in_progress would not solve that gap.
- Remove `check_suite` from the default caller: check-run transitions already carry the supported external check evidence, while Actions producers use workflow_run. Retain `check_run` and legacy `status` for non-Actions sources; do not silently make status-only/external producers invisible. Keep PR lifecycle/body/draft and review events, which carry independent inputs. Filter body-irrelevant edits only when the payload positively identifies an irrelevant change.
- Teach shared discovery/ingress to reject legacy `workflow_run: requested`, redundant suite events and evaluator-origin checks before association API reads or reconciliation setup. Legacy callers remain valid YAML and retain completion/pending coverage, although only adopting the smaller caller prevents those workflow records entirely. Unknown event producers are not assumed redundant.
- Reject the delivery App's own **open-PR** label writes before expensive discovery/reconciliation checkout, Node setup, dependency installation or App-token minting. Bind the guard to the configured App identity, not a generic bot actor or mutable label name. Resolve identity through a minimal trusted preflight/read-only App metadata when needed; unknown identity takes the normal safe path. Do not introduce a required caller input or a new variable. Keep the existing downstream guard as defense in depth.
- Never suppress closed-PR additions: an App-authored late label on a closed PR still needs cleanup. Preserve external/person label additions, exact-name history ordering and unrelated labels. Opt-out remains earlier than token minting and API reads.

### 2. Capture immutable evidence before coalescing live-state evaluation

A global replacement of `queue: max` would lose a unique Approved webhook and its immutable head. Split the operations rather than treating event payloads as interchangeable.

1. Extract the existing approval-capture operation into an idempotent event-preserving ingress phase. Capture the exact authorized external Approved event/head using the existing App-authored durable approval record; never bind a historic assignment to today's head. Native reviews remain durable GitHub evidence. Preserve revocation/reopen/changes-requested ordering and source event-id/timestamp checks. Capture must not modify stage assignments.
2. Keep any required event-preserving capture serialization separate from the coalesced assignment-writer group, with `cancel-in-progress: false`; a later recomputation cannot cancel capture. A capture failure is visible, not reported as successfully superseded. Do not infer approval if a capture is unavailable or delayed. Completing capture schedules a fresh live-state evaluation, including when a prior evaluator deferred awaiting capture.
3. Place only level-triggered, current-state reconciliation in one per-repository/PR writer lane with one running and one replaceable pending request, never canceling the running writer. Prefer GitHub's default single pending slot (remove `queue: max`) with `cancel-in-progress: false`, but validate cancellation/check-publication behavior across the separate label evaluator and delivery readiness/closure fallback before choosing the final YAML. Required delivery jobs and repository-wide definition/reference queues are unchanged. In particular, a canceled differently named advisory check must not strand proven-zero-context readiness: every other latest advisory check remains a gate, and only the provenance-verified current evaluator is excluded. If raw cross-workflow concurrency replacement violates that invariant, coalesce requests through a lightweight successful superseded-ingress path before expensive writer setup instead; do not broaden check exclusions or accept canceled evidence to hide scheduler artifacts.
4. A pending job is a wake-up for **current state**, not a replay of its original event's desired label. All source-specific immutable facts must already be captured. Delayed discovery or reverse queue arrival therefore cannot discard the latest state: even if an older wake-up replaces a newer one, the surviving writer reads the current PR head, closure, delivery, review evidence and latest check attempts. Do not carry an old workflow-run pending/head constraint into this level-triggered evaluation. Candidate association validation still prevents writes to unrelated repositories/PRs.
5. Every writer starts by checking current closure and performs closure cleanup when needed, regardless of which event survived. Thus replacing a queued closed-event cleanup cannot cause labels to be restored to a closed PR. Reopen is evaluated from fresh state and cannot restore old approval.
6. On `changed-before-label`/`changed-after-label`, discard the computed snapshot and re-evaluate fresh facts with bounded backoff instead of silently consuming the final wake-up. Preserve coherent pre/post-write guards and cleanup. Bound attempts/time and emit an explicit exhausted/failure disposition without certifying Ready; never pretend persistent API failure or perpetual churn converged. Under delivered events, available API evidence and a quiescent final state, the last accepted wake-up must reach a fresh evaluation. Platform cancellation, workflow disablement, exhausted retries and GitHub delivery outages remain reported limits, not guarantees of timed recovery.

No caller-level cancel-in-progress, timer, broad workflow dispatch, cross-controller lock or synthetic required check is introduced. Existing installed delivery callers keep their limited read ceilings and fallback behavior; expanded label callers retain full read-only evidence. Do not deduplicate away that expanded evaluator in favor of a legacy fallback that cannot read checks.

### 3. Sanitized failures and bounded secondary-limit retries

- Extend the shared label API boundary to retain structured method, trusted relative request path, HTTP status, explicit credential role (`readiness-evidence`, `delivery-app`, or signed-in CLI), and an allowlist of response headers: `x-ratelimit-limit`, `x-ratelimit-remaining`, `x-ratelimit-used`, `x-ratelimit-reset`, `x-ratelimit-resource`, `retry-after`, and `x-github-request-id`.
- Preserve exact safe diagnostic routes for evidence endpoints, including safe pagination/filter parameters; redact arbitrary query values and label-name path segments that could contain sensitive or annotation-active text. Never include tokens, Authorization/cookies, subprocess environments, request/response bodies, PR bodies or arbitrary server messages. Escape workflow-command syntax, newlines and summary Markdown; cap every field and notice length. Use response bodies only internally for classification, never to construct the notice.
- Carry the metadata through advisory `readiness-unavailable`, protection-unknown and terminal automation warnings/summaries, including discovery, approval capture and cleanup/write failures. A 403 must identify its actual request/credential role, not speculate about missing grants.
- Distinguish ordinary permission refusals from secondary limits (403/429 plus Retry-After or recognized GitHub secondary-limit response), and primary quota exhaustion. Retry secondary limits using the **same credential role**: honor Retry-After (seconds/date), otherwise wait at least 60 seconds, then exponential backoff with bounded jitter. Use injectable clock/sleep/random and a small total attempt/time budget fitting the job timeout (initial request plus at most two retries, five-minute cumulative wait ceiling). If the server requires a delay outside the remaining budget, fail explicitly rather than retrying early. Report attempt/delay and sanitized headers.
- Retry only safe reads and operations demonstrated idempotent at their call site (exact label assignment add/remove with absence confirmation). Never blindly retry approval-comment creation or other non-idempotent POSTs after an ambiguous failure; reread the durable event key before a duplicate write. No retry loop for ordinary authorization refusals. Primary exhaustion is reported with reset metadata, not hammered as a secondary limit.
- Preserve #59's semantics: forbidden certification GETs remain advisory after guarded stale-Ready cleanup and never certify Ready; cleanup/App writes still fail on refusal/exhaustion. No write-token certification fallback or permission broadening.

## Expected runs and latency

Counts distinguish workflow records, runner jobs and actual writer executions. GitHub still records skipped workflows/jobs for own-label events; an early guard does not erase their workflow records. Concurrent activity and generated delivery commits add events, so the historical 108/40 windows cannot be converted into a claimed exact after-count without replaying payloads.

Let W be subscribed producer workflow attempts, P relevant PR lifecycle/body/draft events, L external label events, A App-authored open-PR label events, R review events, C non-Actions check-run events, S suite events and T legacy status events. The old caller requests approximately `3W + P + L + A + R + C + S + T` workflow runs (requested is absent for reruns). The new caller requests `2W + P + L + A + R + C + T`; A produces no expensive reconciliation jobs, and a burst of live-state requests executes at most the running writer plus one pending writer at a time. Immutable captures are additional, explicitly counted operations, not canceled work. Delivery fallbacks are separate jobs in their pre-existing Delivery runs, coalesced into the same writer lane.

Illustration, not a measured adopter lifecycle: one CI and one Delivery attempt (W=2), four relevant PR events (P=4), two external additions (L=2), four App additions/removals (A=4), and no native review/external checks/statuses. Before: 16 Review labels workflow records and up to 16 expensive requests, plus four existing delivery fallback jobs. After caller adoption: 14 workflow records, 10 expensive requests before coalescing, plus the same four fallback requests; the four own-write records do not start expensive discovery/evaluation. Two producer attempts contribute four rather than six Review labels runs. With a continuously busy writer, intermediate pending requests collapse to one final current-state evaluation instead of an unbounded FIFO backlog; spaced independent events still each merit evaluation. Legacy callers retain 16 records in this illustration but shared early filtering/coalescing reduces their expensive work.

Expected final-event queue latency is the remainder of one running writer plus normal startup and a fresh evaluation, not N queued historical evaluations. Do not promise a fixed GitHub scheduling SLA or Ready after merge. The implementation report must include deterministic burst/ordering replay results and count the event-preserving capture jobs separately.

## Exact caller changes and compatibility

Read-only default-branch contents were inspected for all seven named repositories during planning; all now have the expanded caller, including a1 and xrbuild.dev. This supersedes older rollout inventory. No external files were edited.

For **each** row, edit only `.github/workflows/review-labels.yml`: change `on.workflow_run.types` from `[requested, in_progress, completed]` to `[in_progress, completed]`; delete the entire `on.check_suite` mapping; add the immediate `jobs.review-labels.if` own-App guard from the template. Retain all other event families, permissions, secrets, job name, trusted reusable reference and the producer list shown. Do not add a caller concurrency block. These edits are recommendations for separately authorized adopter changes, not prerequisites for shared-workflow compatibility.

| Repository | Preserve exact `on.workflow_run.workflows` |
| --- | --- |
| `timurproko/xrbuild` | `[CI, Delivery]` |
| `timurproko/crew` | `[CI, Delivery]` |
| `timurproko/a1` | `[Development validation, Delivery, Full regression, Complete regression implementation, Stable candidate validation]` |
| `timurproko/herdr-app` | `[CI, Delivery]` |
| `timurproko/MyConfigs` | `[CI, Delivery]` |
| `timurproko/.xrbuild` | `[Workspace CI, Delivery, MANO plugin contracts, SOMA harness contracts]` |
| `timurproko/xrbuild.dev` | `[CI, Delivery]` |

Update this repository's template and `.github/workflows/self-review-labels.yml` with the same three edits, retaining self producers `[Test, Delivery (this repository)]`. Moving-main callers receive shared changes on their next event with no required new inputs or scopes. Pinned installations must update both reusable `uses` and matching `tools_ref` together to a revision containing the change. Legacy labeled-only callers retain documented partial reevaluation behavior. No settings/declaration/Actions-policy application is included; an existing superset event allowlist need not be reduced.

## Implementation outcomes (PR order)

### 1. Per-PR live-state writers coalesce without losing approval capture or final-state reconciliation

- Extract capture from stage writes in the ready-label runner/evaluator; keep immutable head/event records and revocation semantics.
- Separate non-discardable capture from the single-pending writer lane across label reconciliation and delivery readiness/closure; preserve exact advisory check identity/provenance handling.
- Evaluate live state independent of wake-up ordering, retry changed snapshots, and reconcile closure after any surviving wake-up.
- Add deterministic scheduler/runner tests: A running/B pending/C latest (A finishes, B superseded, C evaluates); reverse discovery/enqueue order; completion arriving during write; final event with no later traffic; approval followed by CI/push/closure; pending capture followed by capture completion; duplicate capture; same-head rerun; old-head completion; close/reopen/late additions; cross-PR independence; delivery-fallback interleaving; bounded churn/exhaustion. Replay both protected and proven-zero-context check sets, including differently named superseded advisory jobs, without weakening current-evaluator-only exclusion or accepting canceled latest checks.

### 2. Label ingress avoids redundant setup while compatible callers retain every independent readiness signal

- Narrow template/self subscriptions and add safe early filtering/own-App guards, retaining non-Actions checks/statuses and same-head pending invalidation.
- Keep unknown identities conservative, closed late-addition cleanup intact, and opt-out before token/API work.
- Extend YAML/graph and candidate tests for old installed callers, labeled-only callers, new callers, exact producer lists, excluded evaluator workflows, no caller-level cancellation, read-permission ceilings and label isolation from required delivery/test graphs.
- Publish the exact seven-repository recommendations, count model and latency/cancellation limits in README, delivery-label documentation, rollout documentation and the maintained shared skill; update contracts that currently require a shared FIFO queue.

### 3. Refused and rate-limited label requests report sanitized context and retry secondary limits safely

- Implement structured API metadata and credential-role propagation through discovery, capture, evidence and writes; update refusal notices/warnings/summaries without weakening advisory/failure boundaries.
- Add bounded, injectable secondary-limit retry and idempotency guards, preserving safe request handling and current permission ceilings.
- Add focused tests for evidence/App/CLI roles, normal 403 no retry, 429/secondary 403 with and without Retry-After, date headers, primary exhaustion, eventual success, budget exhaustion, duplicate-comment prevention, safe writes, redaction/injection/length limits and unavailable-evidence cleanup.

## Implementation notes

Outcome 1 uses the plan's successful-superseded-ingress alternative, not raw pending-job cancellation. The existing per-PR `queue: max` remains a write mutex; queued obsolete wake-ups check for a positively proven newer pending same-PR writer and finish successfully before Node/dependency setup and reconciliation token minting. This logically coalesces expensive evaluations without introducing canceled latest advisory gates. Lightweight checkout/API jobs still drain through the physical queue; there is no claim of a native one-slot queue or fixed scheduling latency. Missing Actions read/provenance, unrecognized caller paths, bounded-search exhaustion or missing delivery PR associations fall back to current-state evaluation, never lost work. A terminal/canceled/failed candidate cannot suppress the last wake-up.

Immutable external approval and synchronize-head evidence are persisted before coalescing; push records prevent a completion wake-up from retaining Review that predates a current-head push. Stage writers use fresh evidence and retry changing snapshots at most three times. Capture has a distinct event-preserving per-PR lane and failed capture never becomes a successfully superseded source event. Existing exact reconciliation/advisory check names and the current-evaluator-only exclusion are unchanged.

Outcome 1 targeted validation: `npx vitest run test/ready-label-coalescing.test.ts test/ready-label.test.ts test/ready-label-events.test.ts test/ready-label-runner.test.ts test/delivery-workflow-events.test.ts test/review-label-workflow-isolation.test.ts test/review-label-sweep-workflow.test.ts test/ready-label-unprotected.test.ts` — 176 tests passed. No full local suite was run.

Outcome 2 includes the coordinator's additional herdr-app #178 acceptance point: App 4942462 (`openspec-ci[bot]`) open-PR assignment events fail immediate job-level guards on every shared job and the new caller. This identity was verified read-only in all seven repositories. No runner, discovery or per-PR concurrency admission occurs; adding Ready yields only immediately skipped advisory entries, not a pending reconciliation check. Human/other-bot label changes and closed-PR late additions remain admitted. Unknown custom App identities conservatively take the existing downstream guarded path; no new variable/settings change is required. The executable YAML-expression contract exercises each shared job with otherwise successful dependencies, so it checks the sender guard itself rather than relying only on skipped dependencies.

## Targeted validation after approval

Run only relevant files, selected per outcome, such as:

- `npx vitest run test/ready-label-events.test.ts test/ready-label-runner.test.ts test/ready-label.test.ts` plus new coalescing/ordering tests.
- `npx vitest run test/delivery-workflow-events.test.ts test/review-label-workflow-isolation.test.ts test/review-label-sweep-workflow.test.ts test/label-contract.test.ts` for graph/concurrency/documentation changes.
- `npx vitest run test/repository-labels.test.ts test/ready-label-permission-boundaries.test.ts` plus new transport/retry tests.
- `delivery check-body --body-file <task-folder>/pr-body.md` before plan publication; final preflight with `--final` only after implementation outcomes/Acceptance are complete.

Use fake transport/timers and synthetic event sequences; do not create live reruns, mutate consumer labels, exercise real rate limits or run the full suite. Record exact targeted commands/results and base-health snapshot in the implementation handoff. No local server or application is needed.
