# Stop routine review-label check cancellations

Status: proposed; implementation waits for approval. MyWorkflows has no OpenSpec root, so this is the repository-local plan and the draft PR has no Automation section.

## Problem and evidence

On [xrbuild PR #247](https://github.com/timurproko/xrbuild/pull/247), `gh-axi pr checks` reported one cancelled check and zero failures; the cancelled check was `review-labels / Reconcile managed review labels (advisory) (247)`. GitHub presents the cancellation as a red X even though this job is not a gate. The default concurrency queue keeps one pending job; `cancel-in-progress: false` saves the running job but does not stop a new pending job from replacing the old one. On the inspected default head, only the assignment writer uses the single-slot queue: `capture` already uses `queue: max` and shares that separate per-PR group with Delivery's push capture.

Dry analysis of the current YAML and [GitHub's documented queue rules](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency): with A running and B, C and D admitted before A finishes, the writer runs A and D and cancels B and C. With `queue: max`, all four can finish without scheduler replacements. Capture already follows that second case. This models admission, not a live workflow run or a guarantee about job execution order.

## Implementation outcome

Use `queue: max` for the reusable review-label reconciliation job, retaining its per-repository/PR key and `cancel-in-progress: false`. Keep the capture queue and capture-before-write dependency intact. The approved normal path is to let superseded wake-ups finish as fresh, idempotent reconciliations rather than make a possibly stale newest-run lookup decide which work to discard. Preserve single-flight writes: removing the mutex would expose avoidable overlapping writes to a non-atomic read/DELETE boundary. Immutable evidence and cleanup-only admission are not interchangeable with normal wake-ups and must not be dropped. Leave the reconciliation policy, retry limits, check names, token permissions, advisory identity and own-check exemptions unchanged.

Leave discovery and its guards unchanged. The template already subscribes only to completed CI/Delivery runs plus relevant PR/review events, and the reusable workflow already skips the legacy caller's check/status and non-completed workflow events before allocating a runner. Keep the own-App and opt-out guards, closed-PR recovery, and external label events intact. No further trigger narrowing is needed to fix this cancellation mechanism.

The trade-off is that more jobs may wait and run, and pending advisory checks can delay Ready under its existing policy until the burst drains. Every normal writer reads fresh state at execution, so reverse discovery order does not replay an old desired stage. Keep the strict zero-required-context policy and the protected GitHub policy as-is. The guarantee is no **pending-slot replacement** in normal operation (up to 100 pending jobs per native group), not no cancellation ever: platform overflow, manual/caller cancellation and genuine failures remain possible. No new store, permissions, scheduling SLA or live migration.

## Other concurrency audited (out of scope)

| Workflow and jobs | Finding |
| --- | --- |
| `delivery.yml`: `finalize`, `refresh`, `branch-cleanup` | Default single pending slot with `cancel-in-progress: false`; susceptible to pending replacement within their groups. Publication, refresh and branch lifecycle have separate correctness contracts. |
| `delivery.yml`: `check` | Default pending slot and `cancel-in-progress: true`; intentionally supersedes running work as well. This is a required check, not an advisory assignment writer. |
| `delivery.yml`: `label-sync`, `readiness`, `review-label-cleanup`; `review-label-sweep.yml`: `sweep`; `reference-labels.yml` (workflow level) | Already use `queue: max` with `cancel-in-progress: false`; overflow limits still apply. |

Do not change any of those groups. The fix is only for Review labels; a syntactically similar edit does not establish safe publication, branch cleanup or required-check behavior for Delivery.

## Verification and rollout

Update the existing YAML-aware scheduling contract and replace its single-slot example with a burst regression driven by the parsed config. Model reversal of event discovery and drain, assert no cancellation for both Review labels lanes on a normal burst, and exercise last-live-state convergence and successful settled checks with the existing readiness rules. Keep historical cancellation fixtures for policy regressions; verify capture ordering, cleanup-only and early skips still work. Run only the repository's targeted Vitest tests (`test/ready-label-coalescing.test.ts`, `test/ready-label-capture-workflow.test.ts`, `test/ready-label-ingress.test.ts`, `test/ready-label-unprotected.test.ts`, `test/ready-label-runner.test.ts`, `test/review-label-workflow-isolation.test.ts` and `test/review-label-sweep-workflow.test.ts`), not the full suite. Update the active README, label contract, rollout and shared-skill scheduling guidance; leave historical plans intact.

xrbuild and other callers using `@main` pick this up on new invocations after merge with no caller edit or permission change. Existing cancelled checks are not retroactively rewritten. An immutable pin must update the reusable reference and matching `tools_ref` together to take the fix. Legacy subscriptions may still create skipped workflow records; the completed-only template remains the optional caller-side noise reduction. No consumer is edited or triggered for validation.
