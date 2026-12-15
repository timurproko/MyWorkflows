# Delivery cleanup

`delivery cleanup` keeps one repository on this machine tidy without losing work. It previews by default;
`--apply` acts. It never pushes, and it never needs a repository file or a per-repository setting.

## What it does, in order

0. **Live folders (local, before network access).** Preview lists registered `.delivery-live` markers; `--apply`
   revokes their requests and removes only verified owned markers/receipts, including unexpired requests. It never
   removes source. Unexplained/replaced/redirected markers are left for a person. Failed removals retain revoked
   receipts for retry. A marker encountered in this run prevents primary fast-forward even if it was just removed;
   a final scan and the shared activation lock also protect against a new live request during advancement.
1. **Task worktrees.** A linked worktree and its branch go only when the branch's pull request merged and the
   checkout holds nothing else (today's rule). A pool slot is returned instead, unless a process still runs in it
   (`slot-in-use`): `treehouse return` would terminate it, so `delivery finish` is the explicit way.
2. **Fetch.** `git fetch --prune origin` (remote-tracking metadata only). The default branch is origin's `HEAD`
   symref. A failed fetch is an error, never proof that an upstream is gone: the branch and default phases are
   skipped and the run exits 1. A repository without `origin` reports those phases as unavailable.
3. **Branches whose upstream is gone.** Every same-repository pull request with that head branch is read, in all
   states. A **merged** one must contain every local commit (the tip equals, or is an ancestor of, the pull
   request's head). A **closed** one must have exactly the local tip as its head. Either head must equal origin's
   retained `refs/pull/<n>/head`, which is how the branch is restored. Deletion is compare-and-delete
   (`git update-ref -d`); a tip that moved meanwhile is kept. Kept with a reason: the default branch and branches
   checked out anywhere (not listed), never published (`no-upstream`, with its last commit date), tracking another
   remote, still published, open pull request, no terminal pull request into the default branch, a failed lookup,
   an unverified retained head, and extra commits (`unpublished-commits`, with `extraCommits`).
4. **Default branch.** The primary checkout's default branch is fast-forwarded to origin only when the checkout is
   on it, clean (no tracked, staged or untracked change), has no merge, rebase, cherry-pick or revert in progress,
   and is behind without being ahead. Otherwise `ahead`, `behind` and the refusal are reported. It never stashes,
   switches, resets or rebases. The checkout's branch and the default tip are read again right before the merge;
   a change refuses with `changed-during-cleanup`, and success is reported only once the default ref holds origin's tip.
5. **Idle pool slots.** Only when a linked worktree lies outside `.worktrees/`, and only if `treehouse status --json`
   reads cleanly. The lowest-numbered `cleanupIdleSlots` idle slots (default 2) stay as the warm reserve. Each
   other idle slot must be clean, unmarked and without a nested repository, then goes through
   `treehouse destroy <slot> --yes`: never `--all` or `--include-*`. Treehouse's refusal keeps the slot with its
   message; a rescan confirms each removal. Leased slots are listed with holder, lease time, age and processes,
   and are never returned or destroyed here.
6. **Registrations and `.worktrees/`.** Stale records are removed one by one, each by its own path with
   `git worktree remove`, only when every prunable record is unlocked, its folder positively absent and not a pool
   slot; one unverified record keeps them all. No phase runs a repository-wide `git worktree prune`: removing one
   task's worktree removes only that task's registration. A folder in
   `.worktrees/` that Git does not know is reported as unverified and left alone. An empty `.worktrees/` that no
   registration points into is removed, never recursively.

`--path <worktree>` limits every destructive phase to that task: the live-folder phase and phases 2 to 6 are
reported as `out-of-scope`; primary live requests are not revoked by task-scoped cleanup.

### Opt in to waiting for one verified completion

The flag requires both `--apply` and `--path`. **The current Treehouse adapter always defers**, leaving a pending
record and returning exit 1. Treehouse v3.1.8 can release an unrelated lease while listing status. Its ordinary
lease-guarded return can discard files written by checkout hooks during detach, and a failure after detach can
strand the lease on a detached HEAD. The caller must not automatically fall back to `finish`. A `.worktrees/`
path may also be a slot, so the flagged path will not delete it as a plain worktree on the basis of location.
Unflagged cleanup and manual `finish` keep their existing behavior.

A supported backend must provide a non-mutating selected-slot probe and a return that revalidates the pinned
lease, branch, HEAD and cleanliness after detach/hooks and before any cleanup, without stranding a changed
lease on failure. Delivery's retry logic then waits about ten seconds, rechecks its existing guards and runs
one last process check before asking to return. A busy final scan yields `deferred` with PID/name (no argv).
An advertised refuse-if-busy flag alone cannot satisfy the write and rollback guards. The branch and ignored
`.artifacts/` are retained: neither branch checkout checks plus ref deletion nor scratch deletion are atomic
with the corresponding guards here. The journal schedules nothing.

Once an adapter for that backend exists, A1's completion declaration should pass
`delivery cleanup --apply --path "{worktree}" --wait-for-idle` from the primary checkout after detaching.
Do not enable it in A1 with the current adapter.

## One worktree solution

`pooledWorktrees: false` in `~/.workflow/settings.local.json` means plain worktrees. `true` means pooled, even
while treehouse is missing or broken: `delivery start` then refuses with the reason. Without the setting, a
treehouse that is positively not installed means plain; one that is installed but fails is pooled and unavailable.
`delivery start` continues a checkout only in the mode's place and names the other with `delivery finish` advice.
`delivery pool --keep-idle <n>` sets `cleanupIdleSlots`, keeping the file's other keys.

## Report

The first text line summarizes the run: status, worktree mode, branches deleted, worktrees removed, slots returned
and trimmed, registrations pruned, default commits advanced, kept, errors and pending count with the oldest age.
Then the actions, and a **Left alone** list with one reason per item.

`--json` prints exactly one object, also for a usage error:

```text
version 1, repository{root,defaultBranch}, mode (preview|apply), scope{worktree}, status (ok|deferred|partial|error),
worktreeSolution{mode,source,available,reason,legacyCount,outsideCount,exclusive}, pool, summary{...,planned{...}},
pending{available,total,needsPerson,oldestAgeSeconds,warning,deferred,items}, phases, items[], errors[]
```

Every item carries `kind, name, path, head, upstream, lastCommitAt, pull, extraCommits, action, result, reasonCode,
reason, ahead, behind, bytes`; unknown is `null`. The extensible version-1 item kinds include `live-marker`;
its `remove` action appears in detailed items, not the existing folder/worktree counters. The `live` phase and
pending-journal mapping preserve failed/deferred marker revocations without changing existing summary keys. A
scoped busy slot has `result: deferred`, `reasonCode: slot-in-use` and `processes` with `{pid,name}` entries.
Exit codes: 0 complete (ordinary keeps are normal), 1 deferred, failed or partial, 2 a usage or configuration
error before anything was done.

## Pending journal

`~/.workflow/state/cleanup-pending.v1.json` (ignored by Git) records every kept or failed item per repository with
`firstSeenAt`, `lastSeenAt`, observations and reason. A run without `--path` re-inspects the repository, which is the
retry; items it no longer sees are resolved. Records of a phase that was skipped or failed (a failed fetch, say) are
not re-inspected, so they stay as they were and count as `deferred`. An item needs a person after 5 observations or 7 days, unless it is
kept on purpose (warm reserve, an unpublished branch, a keep marker); a warning shows once the oldest is 3 days old.
`--path` and `delivery finish` update only that task's records and count the rest as `deferred`. A journal that
cannot be read is never overwritten: the run reports an error and exits 1. `delivery pending [--json]` lists it.
A preview does not clear a scoped deferred record, and a later bulk observation that only repeats the ordinary
busy policy keep does not hide it. `delivery start` does not replay pending work.
