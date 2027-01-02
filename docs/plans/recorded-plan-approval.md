# Opt-in recorded plan approval

Status: approved by the maintainer before implementation; implemented in the pull request that adds this file.
Amended since: for work without a real choice the maintainer's request is the recorded approval, so only a plan that
holds a real choice stops for approval. The shared skill states the current rule.

## Problem and boundary

The shared skill requires every planned change to open as a plan-only draft PR before code. An agent host that already records the maintainer's approval of an exact plan revision, and that creates its own worktree and branch, cannot open that draft, so planned work in such a repository cannot be delivered. This adds an opt-in second way to review a plan; the default stays the draft-first PR.

No change to `templates/AGENTS.md`, workflows, hosted checks or the bot. The bot already finalizes finished non-draft PRs. Hosted checks cannot see the approval; the host's record is the evidence.

## Policy point

`.delivery/repo.json` accepts a top-level `planning` object with only `review`: `"draft-pr"` (default) or `"recorded-approval"`. `null`, non-objects, unknown keys and other values are refused with the `repository-rules` error. The schema stays version 1. An invalid or unavailable policy withholds recorded approval, so the builder reports it instead of opening a draft on its own.

## Skill rules under recorded approval

- Section 1: a host-made worktree and branch are kept; no second worktree and no `delivery start`.
- Section 2 (now "Plan before code"): the plan is checked as before and approved in the host; after approval only the branch is pushed (no PR), so GitHub keeps the plan.
- Section 3: ticks go to `.artifacts/pr-body.md`; a scope change needs a re-approved revision.
- Section 4, recorded order: compare plan files and body with the approved revision (only ticks may differ), run the final body check, tick the last outcome, pull and push, then open one non-draft PR with every outcome ticked.
- Cleanup messages and section 7 leave a host-made worktree to its host and direct mixed checkouts to per-task finish.
- Section 5: plan handoff, in either mode, stops for approval.

## Implementation outcomes (approval scope)

- [ ] A repository can select recorded plan approval in its delivery policy, with the draft-first plan remaining the default and invalid choices refused.

## Targeted verification after approval

`test/repository-rules.test.ts`: the default reports `draft-pr`, `recorded-approval` is accepted, and null, a string, an array, an unknown key and unknown or null review values are refused. The core example in `docs/delivery-repo-rules.md` is pinned to `test/fixtures/repository-rules/xrbuild.json`. Full suites run on hosted CI.

## Rollout

Other repositories keep `draft-pr`. xrbuild core opts in by a separate PR after this merges, because its Delivery check runs this validator from the default branch.
