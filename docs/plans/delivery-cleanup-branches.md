# Repository-wide delivery cleanup without per-repository setup

## Proposal and approval boundary

Extend the shared `my-git-workflows` command `delivery cleanup` into safe repository maintenance with explicit `--apply` and a versioned `--json` contract: reclaim stale local branches and excess idle pool slots, verify GitHub's retained pull-request heads before local deletion, fast-forward a safe primary default checkout, enforce one worktree solution, and keep a durable, visible record of everything left alone. Every adopter receives the behavior through the managed workflow update; no adopter file or repository-specific setting is required.

This repository has no `openspec/` directory, so this document is the complete plan and the draft PR omits Automation. Do not initialize OpenSpec just for this change.

### Scope decision: treehouse is not changed

The first approved version of this plan required new treehouse capabilities. **Owner decision (2026-12-13): treehouse will not be changed.** The change is reduced to what the installed treehouse (v3.1.8) and delivery already support. Every outcome that needed a new treehouse capability is dropped or reworked below; everything else is kept. The single all-in-one outcome is split into five outcomes so each can be ticked as it lands:

1. Cleanup deletes gone-upstream local branches only with verified merged-PR source proof or an exact closed retained PR head, keeping and reporting every other branch with its reason.
2. Cleanup fast-forwards a clean primary checkout that is on the default branch, and reports behind, ahead and refusal counts without touching any task checkout.
3. Cleanup keeps a machine-set number of idle pool slots (default two) and removes only the excess through treehouse's safe single-slot destroy, listing leased slots with holder and age.
4. Start uses one worktree solution: a pooled machine never falls back to .worktrees and refuses a legacy checkout; cleanup prunes verified stale registrations and an empty .worktrees folder.
5. Cleanup prints one summary and a reasoned left-alone list, emits a versioned JSON envelope with 0/1/2 exit codes, and records kept or failed items in a durable pending journal with first-seen age.

### Dropped, because each needs a treehouse capability that will not exist

| Dropped item | Missing treehouse capability | What remains instead |
| --- | --- | --- |
| Automatic reclaim of expired, dead-holder or holderless leases (cleanup and start's reclaim-before-refusal) | `treehouse return` terminates lingering processes; there is no atomic idle/clean/no-kill, expected-HEAD conditional return | Leased slots are listed with holder, lease time, age and running processes; nothing is returned automatically except today's explicit merged-task return (`finish`, and cleanup of a merged leased slot with no running process) |
| Lease owner registry with PID/start/boot identity and `start --owner-pid/--task-id` | Only consumer was automatic reclaim | None; no registry is written |
| Stale `.git/index.lock` recovery | No recovery inside treehouse's allocation/return critical section | A lock is never removed by delivery |
| Damaged/abandoned slot reconciliation | No proof-bearing `reconcile` operation; safe destroy excludes unverified content | Damaged slots stay as treehouse reports them; delivery never deletes pool folders |
| Empty pool registration retirement | No atomic `pool forget --if-empty` | None |
| Duplicate/superseded pool identity and alias migration | No stable local-lineage/canonical repository identity contract | None |
| Machine-wide `cleanup --machine` / `pool --machine` inventory | `treehouse status` reports only the current repository's pool; no structured all-pool discovery | Repository-scoped cleanup only |
| Machine slot cap `poolMaxSlots` and generated `treehouse.toml` | No `get --max-trees` override; generating a per-repository file contradicts no-setup rollout | `delivery pool` shows total, leased and idle slots; the cap stays treehouse's own configuration |
| Ignored-only cleaning to unblock a return | No guarded ignored-only clean in treehouse | Ignored caches are kept as today |
| Pending notices, acknowledgement and crew/a1 caller integration, `pending explain/retry` | Notices existed to escalate the dropped reclaim/reconcile paths; crew integration is separate caller work | `delivery pending [--json]` read-only list and the `needs-person` mark with a concrete next step |

The scratch follow-up in [delivery-task-scratch.md](delivery-task-scratch.md) stays a separate, unapproved follow-up; its references to the dropped owner registry must be re-planned before it starts.

## Baseline

Inspected at `9b0afd7`. `bin/delivery.mjs` cleanup parses only `--apply`/`--path`, calls `cleanupWorktrees` and appends `misplacedReport()` prose. `scripts/worktree-cleanup.mjs:cleanupWorktrees` iterates linked worktrees only; orphan local branches and the primary checkout are never inspected; no fetch/prune, default update or pool trim. `scripts/worktree-pool.mjs:defaultPool.version()` catches every failed probe into `null`, so a broken or missing treehouse silently selects `.worktrees` even with `pooledWorktrees: true`; `startWorktree` returns an existing checkout before checking the machine mode; `scripts/worktree-guard.mjs:misplacedWorktrees` exempts `.worktrees` unconditionally. `defaultPool.slots` turns every error into `[]`.

## Outcome 1: branch cleanup

- Preview is the default. Both preview and apply first run `git fetch --prune origin` (remote-tracking metadata only). Fetch failure is an error, never proof that an upstream is gone: the branch and default phases are skipped and the run exits 1. No origin is a reported unavailable phase.
- The default branch is the remote's HEAD symref (`git ls-remote --symref origin HEAD`), which on GitHub is the repository default; never `main` by assumption or `DELIVERY_BASE_BRANCH`.
- Enumerate `refs/heads` with `for-each-ref` (NUL-separated fields: ref, OID, upstream, upstream remote, committer date). Never select the default branch or any branch checked out in any worktree.
- Kept with a reason: no upstream (`no-upstream`, with last commit date), upstream on another remote (`other-remote`), upstream still present (`upstream-present`).
- A gone origin upstream asks GitHub for every same-repository PR with that head branch in all states. Open PR, no terminal PR into the default branch, cross-repository heads or a failed lookup keep the branch.
- MERGED: every local commit must be in the PR's source head (equal, or ancestor of it). The PR head is read from origin's retained `refs/pull/<n>/head` (it must equal the API head) and fetched for comparison; squash-merge ancestry into default is not needed.
- CLOSED: the local tip must **equal** the API head, which must equal the retained `refs/pull/<n>/head`. Otherwise keep and report `extraCommits` (`rev-list --count <pr-head>..<tip>`, null when unknown).
- Deletion rechecks the worktree list and uses compare-and-delete `git update-ref -d refs/heads/<b> <expected-oid>`; a moved tip is kept as `changed-during-cleanup`. Cleanup never pushes.
- `finish` keeps today's behavior (deletes only its own merged branch); it runs no repository-wide branch sweep.

## Outcome 2: primary default checkout

Report `ahead`/`behind` of local default against freshly fetched `origin/<default>`. Apply `git merge --ff-only <origin-oid>` only when the primary checkout is on the default branch, has no tracked, staged or untracked changes, no merge/rebase/cherry-pick/revert in progress, and local is an ancestor of origin. Otherwise report the counts and the refusal reason. Never stash, switch, reset or rebase. A missing local default is reported, not created.

## Outcome 3: idle pool slots

- Machine setting `cleanupIdleSlots` (default 2) in the same settings file as `pooledWorktrees`; `delivery pool --keep-idle <n>` sets it, preserving other keys. Malformed, negative or fractional values refuse the trim phase.
- The pool is inspected only when a linked worktree lies outside `.worktrees` (as today, so a repository that never used the pool gets no treehouse state). Inspection is strict: a failed or malformed `treehouse status --json` is an error, never an empty pool.
- Idle slots are `available` with no running process. The lowest-numbered `cleanupIdleSlots` are kept as `warm-reserve`. Each excess slot must also pass delivery's guards (clean status, no `.artifacts/KEEP`, no nested repository), then is removed with `treehouse destroy <slot-path> --yes` — never `--all`, `--include-*`, prune or raw deletion. Treehouse's own refusal keeps the slot with its message. A rescan confirms removal; only confirmed removals count, with a bounded, non-link-following size estimate.
- Leased slots are reported with holder, lease time, age and running processes. A merged leased slot with a running process is kept (`slot-in-use`), because `treehouse return` would terminate it.

## Outcome 4: one worktree solution

- Mode: explicit `pooledWorktrees: false` is plain; explicit `true` is pooled even when treehouse is missing or broken (start refuses with the probe reason); absent setting is plain only when treehouse is positively not installed (ENOENT), pooled when the probe works, and pooled-unavailable when the installed tool fails. Never a silent plain fallback.
- Start continues an existing checkout only in the mode's location; a `.worktrees` checkout on a pooled machine (or a checkout outside `.worktrees` on a plain machine) is refused with its path and `delivery finish`/`cleanup` advice. Never adopted or moved.
- Guard reports name `.worktrees` checkouts as policy violations on a pooled machine, without relocation advice.
- Cleanup removes merged clean legacy worktrees with today's guards, reports unregistered folders under `.worktrees` as unverified, nonrecursively removes an empty `.worktrees` parent, and prunes stale registrations (`git worktree prune --expire now`) only when every prunable record is unlocked, its path is positively absent (ENOENT) and is not a pool slot.

## Outcome 5: report, JSON, exit codes and pending journal

- Text: one first summary line (mode, worktree solution, branches deleted, worktrees removed, slots returned/trimmed, registrations pruned, default commits advanced, kept, errors, pending count and oldest age), then actions and a **Left alone** list with one reason per item.
- `--json`: exactly one JSON object on stdout, version 1, always with keys `version, repository{root,defaultBranch}, mode, scope{worktree}, status (ok|partial|error), worktreeSolution{mode,source,available,reason,legacyCount,outsideCount,exclusive}, pool, summary{...counters, planned{...}}, pending{available,total,needsPerson,oldestAgeSeconds,warning,deferred,items}, items[], errors[]`. Items carry `kind, name, path, head, upstream, lastCommitAt, pull, extraCommits, action, result, reasonCode, reason, ahead, behind, bytes`. Misplaced worktrees are structured items, never appended prose.
- Exit codes: 0 complete (ordinary keeps are normal), 1 operational/verification error or partial apply, 2 usage/configuration error before any operation; with `--json` every path prints the envelope.
- Pending journal: `~/.workflow/state/cleanup-pending.v1.json` (ignored by Git). Every run records each kept or failed item per repository with `firstSeenAt`, `lastSeenAt`, observation count and reason; items no longer present resolve. An item is `needs-person` after 5 observations or 7 days unless it is policy-retained (warm reserve, no-upstream branch, explicit KEEP); a warning shows when the oldest unresolved item is 3 days old. A corrupt journal is never overwritten: the run reports an error and exits 1.
- Scope: every cleanup run without `--path` re-inspects its repository, which is the automatic retry. Start does not replay pending work.
- **`--path` boundary.** `delivery cleanup [--apply] --path <worktree>` limits **every destructive phase** to that one checkout and its own branch: it never deletes another branch (even an eligible gone-upstream one), never fast-forwards the primary default, never trims or destroys pool slots, never prunes other registrations and never removes the `.worktrees` parent. Those phases are reported as `out-of-scope` (no planned actions, no counters). `--path` and `finish <task>` update **only** that task's pending records (its worktree path and branch); every other pending item is left untouched and counted as `deferred`.
- `delivery pending [--json]` lists the journal read-only.

## Files

- New `scripts/branch-cleanup.mjs` (outcome 1), `scripts/repository-cleanup.mjs` (orchestration, default FF, legacy/registration phase, report/JSON/exit), `scripts/pool-cleanup.mjs` (outcome 3), `scripts/cleanup-pending.mjs` (journal).
- `scripts/worktree-pool.mjs`: mode resolution, strict probe and inspection, `cleanupIdleSlots` setting, `destroySafe`. `scripts/worktree-cleanup.mjs`: in-use leased slots kept; finish updates its own pending records. `scripts/worktree-guard.mjs`: mode-aware reports. `bin/delivery.mjs`: `cleanup --json`, `pool --keep-idle`, `pending`.
- `skills/change-delivery/SKILL.md` section 7, `README.md`, new `docs/delivery-cleanup.md`, `.gitignore` (`state/`).

## Tests (targeted)

`test/branch-cleanup.test.ts`, `test/repository-cleanup.test.ts`, `test/pool-cleanup.test.ts`, `test/cleanup-pending.test.ts`, plus `test/worktree-pool.test.ts`, `test/worktree-cleanup.test.ts`, `test/worktree-guard.test.ts`. Disposable local bare origins with pushed `refs/pull/<n>/head`, fake PR lookups and a fake treehouse; never production pools, branches or settings. Named cases include: preview never deletes; merged source tip deleted only with retained head; unpushed or extra commits kept with counts; closed tip deleted only at exact head; checked-out, no-upstream, other-remote, open and failed-lookup branches kept; failed fetch is not gone; clean default fast-forwarded, dirty/elsewhere/ahead refused; two warm slots kept and only excess destroyed with exact argument arrays; treehouse refusal kept; malformed status refuses trim; pooled preference with failed probe never creates `.worktrees`; legacy continuation refused; empty parent removed only when empty; stale registration pruned only when absent; JSON envelope and 0/1/2 codes; journal keeps first-seen age, resolves gone items, never overwrites a corrupt file, and finish/`--path` leave other repositories' and tasks' records deferred; `path scope leaves unrelated maintenance unchanged`: `cleanup --apply --path <one-task>` with an eligible unrelated gone-upstream branch, a clean primary default behind origin and excess idle slots removes only the named task and leaves that branch ref, the primary HEAD and every slot unchanged (no `update-ref`, `merge` or `destroy` call).

```bash
npx vitest run test/branch-cleanup.test.ts test/repository-cleanup.test.ts test/pool-cleanup.test.ts test/cleanup-pending.test.ts test/worktree-pool.test.ts test/worktree-cleanup.test.ts test/worktree-guard.test.ts
```

## Done criteria

- Gone-upstream merged branches are deleted only with verified PR-source preservation; closed branches only at the API-confirmed retained head; everything else is listed with a reason, date or extra-commit count; no push.
- Only a clean primary default advances, by pure fast-forward.
- Treehouse's safe single-slot destroy alone removes idle excess and keeps the configured warm reserve; leases are never returned or destroyed by trim.
- A pooled machine never allocates in `.worktrees`; legacy entries are removed only when safe; empty parents and positively stale registrations are cleared on apply.
- `--path` and `finish` act only on the named task; an unrelated eligible branch, a behind default and excess slots stay unchanged.
- One summary line, reasoned left-alone list, parseable JSON v1 on every exit path, stable 0/1/2 codes, and a durable pending journal whose task-scoped updates never touch other tasks' records.
