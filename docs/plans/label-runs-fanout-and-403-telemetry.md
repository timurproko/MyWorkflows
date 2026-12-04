# GitHub-owned Ready, coalesced label runs and refusal telemetry

Status: all three revised outcomes implemented after explicit approval by the person through the coordinator. Earlier commits implemented the original plan; incompatible parts are removed rather than retained as competing modes.

## Problem and scope

The ready-label diagnosis measured 108 Review labels runs in 23 minutes on herdr-app (23 PR events, 85 workflow events), 40 in 20 minutes on xrbuild, and a 7m37s queue delay. Final post-CI evaluations crossed merge and returned `changed-before-label`. The historical 403 discarded the request and response metadata; its underlying cause remains unproven.

The person redirected this change after xrbuild PRs 119 and 124 showed GitHub CLEAN/able-to-merge while our separate latest-attempt policy selected a red workflow_dispatch check. GitHub must own protected merge readiness, not a second local interpretation of required checks.

This repository has no OpenSpec root. The committed plan and draft PR carry the proposal without Automation. Scope is MyWorkflows only: no settings, grants, secrets, live label operations, sweeps, consumer edits, required-check changes or product CI changes. Keep trusted tooling checkout and existing credential ceilings. Never mark this PR ready or merge it.

## Revised rule

Ready requires an open non-draft same-repository/default-target PR, complete delivery through the existing deliverable validator, and GitHub's head-bound GraphQL mergeability/state: MERGEABLE plus CLEAN or HAS_HOOKS qualifies; UNSTABLE qualifies only when every nonpassing check/status is non-required and positively identified as our own advisory check. BLOCKED/BEHIND/DIRTY/DRAFT do not qualify. UNKNOWN gets bounded short retries because GitHub computes lazily. Positively proven zero-required-context repositories instead retain PR #59's all-head success/skipped policy, success-only statuses and a real non-evaluator CI success witness; unknown protection remains unknown. Review/Approved evidence, vetoes and coverage stay unchanged; Build or Approved can become Ready when delivery and the applicable readiness rule qualify.

## Outcome 1: Head-bound GitHub readiness and native per-PR coalescing preserve immutable review evidence and the unprotected fallback

- Add a small GraphQL merge-state query bound to repository, PR number, exact head and base. CLEAN/HAS_HOOKS does not enumerate check attempts. Remove the protected `requiredChecksResult`/`requiredChecksGreen` policy and its obsolete tests; latest-attempt grouping survives only in the proven-zero-context fallback.
- For UNSTABLE alone, paginate GitHub's head check rollup and use its per-PR `isRequired` flag. Every nonpassing item must be a non-required CheckRun from GitHub Actions with an exact owned advisory job name and matching repository/head, App, suite, current run attempt, Actions job/check URL and trusted shared reusable-workflow provenance. External failures, required failures, unknown producers, statuses or incomplete pagination never qualify.
- Keep existing review vetoes, active Review precedence, immutable source-head capture and coherent pre/post-write guards. Persist authorized label approvals and synchronize-head evidence before coalescing; never bind an old assignment to today's head. Duplicate capture rereads the source key, and failed capture is visible rather than successfully discarded.
- Use GitHub's native **single pending slot** on the sole live-state assignment evaluator, with `cancel-in-progress: false` and no `queue: max`: A running finishes, C replaces pending B, and the survivor reads current state. Reverse discovery/arrival order cannot replay an old desired stage. Remove the superseded Actions-run-scanning coalescer.
- Simplify Delivery's redundant readiness writer to immutable push capture only, sharing the capture mutex but not publishing an independent readiness judgement or writing stages. Retain closure recovery in its own closure-only group; it cannot cancel differently named open-PR advisory jobs. Every surviving evaluator checks live closure, including old/late wake-ups. No auxiliary canceled check is ignored in the zero-context fallback; same-named superseded evaluator attempts are superseded by the current evaluator naturally.
- Retry changed snapshots up to three fresh evaluations. Retry GitHub UNKNOWN after short 1s/2s delays, then report exhaustion without Ready certification. Capture failures, persistent churn, missing subscriptions, platform cancellation and API outages remain visible limits, not a scheduling SLA.
- Targeted fixtures: xrbuild #124 dispatch-red/PR-green/reported-CLEAN, draft, BLOCKED/BEHIND/DIRTY/HAS_HOOKS, UNKNOWN retry/exhaustion, UNSTABLE own-only versus external/required/unproven failures, unchanged unprotected fallback, capture ordering, closure and native queue contracts. The #124 open/CLEAN envelope is explicitly a generated regression input representing the person's observation; current post-merge API evidence is MERGED/UNKNOWN and cannot recreate historical live state.

## Outcome 2: Completed-only compatible ingress skips own label writes before queue admission and documents exact adopter changes

- Use `workflow_run: completed` only. Remove check_run/check_suite/status subscriptions and shared pending/check ingress. Keep PR lifecycle/body/draft/head, submitted/dismissed review events and people/other-bot label changes. Retain explicit relevant CI/Delivery producer names; never subscribe Review labels or a wildcard. Pending same-head reruns alone no longer wake the label workflow; the completion event recomputes GitHub's state as explicitly requested.
- Immediate job-level guards reject own **open-PR** label writes before discovery, runners, matrix/concurrency admission or token minting. Bind the existing configured App id 4942462 to Bot login openspec-ci[bot], not a generic bot test or editable label name. All seven named repositories' existing App ids were verified read-only. Unknown/custom identities take the normal conservative downstream guard path; no new variable or required caller input.
- Apply guards to every shared job so installed callers benefit without edits; add the caller-level guard to the template/self-caller to skip the whole invocation. Closed-PR late additions still run cleanup; people and other bots still trigger evaluation. Opt-out precedes API reads and token minting.
- After the App adds Ready, only immediately skipped advisory entries (or a skipped caller) appear from that own-write webhook, not a queued/pending reconciliation check behind the mutex. With other checks complete, the checks list remains settled rather than showing non-required work still in progress solely because Ready was added. This does not claim unrelated CI is complete.
- Publish the rule in one paragraph in README/rollout guidance, exact consumer changes, before/after counts and remaining event/API/platform limits. Remove obsolete protected-check/pending-trigger/FIFO guidance.

### Exact caller updates (recommendations; no external edits)

For each row, edit only `.github/workflows/review-labels.yml`: set `on.workflow_run.types: [completed]`; delete `on.check_run`, `on.check_suite` and `on.status`; add `opened` to PR types if absent; add the `jobs.review-labels.if` own-App guard from the template. Preserve all remaining PR/review events, read permissions, secrets and the exact producer list below. Do not add caller-level concurrency. Moving-main installed callers remain valid and shared guards filter their redundant ingress immediately. Pinned installations align reusable `uses` and `tools_ref` together.

| Repository | Preserve `on.workflow_run.workflows` |
| --- | --- |
| `timurproko/xrbuild` | `[CI, Delivery]` |
| `timurproko/crew` | `[CI, Delivery]` |
| `timurproko/a1` | `[Development validation, Delivery, Full regression, Complete regression implementation, Stable candidate validation]` |
| `timurproko/herdr-app` | `[CI, Delivery]` |
| `timurproko/MyConfigs` | `[CI, Delivery]` |
| `timurproko/.xrbuild` | `[Workspace CI, Delivery, MANO plugin contracts, SOMA harness contracts]` |
| `timurproko/xrbuild.dev` | `[CI, Delivery]` |

Update this repository's template and `.github/workflows/self-review-labels.yml`, preserving self producers `[Test, Delivery (this repository)]`. Existing superset Actions-policy allowlists need not be changed; no declaration or live settings apply is included.

### Expected runs and latency

Let W=producer attempts, P=relevant lifecycle/body events, L=external labels, A=own App labels, R=reviews, C=check-run events, S=suite events and T=statuses. Old Review labels workflow records are approximately `3W+P+L+A+R+C+S+T` (requested is absent for reruns); after adoption they are `W+P+L+A+R`. A still creates workflow records but all jobs immediately skip. Example W=2, P=4, L=2, A=4, others zero: 16 → 12 records and 16 → 8 expensive requests before native coalescing, with immutable capture jobs counted separately. For P=synchronize/edited/ready_for_review/closed, Delivery's three former open-PR evaluations are removed; one push-capture job and its existing closed-PR cleanup fallback remain separately counted. Legacy callers keep their workflow-record volume until edited, but shared filtering/coalescing reduces expensive work immediately.

A burst has one running writer plus one replaceable pending writer, not a historical FIFO backlog. After the final accepted event, expected queue delay is the remainder of one running writer plus normal startup and a fresh evaluation. No fixed GitHub scheduling SLA, timed recovery from API/platform failures, or Ready-after-merge guarantee is claimed.

## Outcome 3: Refused and rate-limited label requests report sanitized context and retry secondary limits safely

- Preserve structured method, sanitized relative path, HTTP status, explicit credential role (`readiness-evidence`, `delivery-app`, `signed-in-cli`) and allowlisted rate-limit/retry/request-id headers. Preserve safe diagnostic pagination/filter/head parameters; redact arbitrary query values and label-name path segments. Never print tokens, Authorization/cookies, subprocess environments/errors, request/response bodies or arbitrary server messages. Escape annotations/Markdown/control characters and bound fields/notices.
- Carry metadata through discovery/capture, advisory readiness-unavailable/protection-unknown results and terminal cleanup/write warnings/summaries. A 403 names the actual request/credential boundary, not a guessed missing grant.
- Distinguish ordinary permission refusals, primary exhaustion and secondary 403/429 limits. Retry safe reads (including read-only GraphQL queries) and demonstrated-idempotent exact assignment writes with the same credential. Honor Retry-After seconds/date, otherwise start at 60s with exponential backoff and bounded jitter. Use injectable transport/clock/sleep/random; allow at most two retries and enforce time/wait budgets. Never retry early because a server delay exceeds the remaining budget.
- Do not blindly replay comment creation or other non-idempotent POSTs after ambiguous failure. Capture rereads durable source keys before a later retry; preserve failure when safe replay cannot be proven. Ordinary permission refusals are not retried. Primary exhaustion is reported with reset metadata, not hammered as a secondary limit.
- Preserve #59's boundaries: refused certification reads are advisory after guarded stale-Ready cleanup and cannot certify Ready; cleanup/App writes still fail on refusal/exhaustion. No credential fallback or permission broadening.

## Implementation validation

The final targeted label/transport/policy/runner/workflow/reference/pruning set passes 639 tests across 23 explicitly selected files; this is not the full repository suite. New deterministic cases cover reported xrbuild #124 CLEAN despite a later red dispatch, lazy-state retries, strict unprotected fallback, native pending supersession, immediate own-write skips, all actual shared advisory identities, sanitized headers/roles, bounded secondary-limit delays, write fresh-state guards and duplicate-comment prevention. The exact GraphQL advisory query was also accepted in a read-only request for already-merged PR #124 (current UNKNOWN; no live readiness assertion).

No caller, label, setting, grant or external repository was modified. Remaining limits are explicit: GitHub scheduling/delivery/API availability, bounded retry exhaustion, unknown/custom App identity taking the conservative path, and completion-only subscriptions not waking on pending reruns or arbitrary external status changes. Exact seven-repository recommendations and counts are above and in the rollout guide. Historical 403 cause remains unknown; new diagnostics preserve the request boundary without guessing it.

## Validation and delivery

Use only targeted ready-label policy/runner/capture/coalescing/permission tests, workflow/graph/ingress/documentation contracts and new transport/retry tests. Use fake transport/timers, not live rate limits, reruns, label mutations or the full suite. Check PR body before publication/final tick; record exact commands/results and one default-head base-health snapshot before the final push. Publish each outcome and tick it as it lands. Report the revised summary immediately after the final push, without waiting for CI/review. No app/server/browser instance is needed.
