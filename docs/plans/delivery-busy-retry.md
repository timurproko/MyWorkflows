# Keep busy Treehouse slots pending until a later cleanup run

The maintainer reduced PR #70 to record-and-retry-later. There is no OpenSpec root in MyWorkflows. This plan supersedes the scoped wait and guarded return proposal.

## Behavior

- Use the existing `delivery cleanup` command, including its existing `--path` scope. A keep because a slot is busy yields `result: deferred`, `reasonCode: slot-in-use` and `policy: false`. Report only the observed holder PIDs and executable names. The run is not `ok` while a busy keep is present: exit 1 with `status: deferred`, unless an error or partial apply takes precedence.
- Record the current task and its process details in `delivery pending`. A fresh observation replaces the previous record; a different branch at the same path does not inherit the previous task's holders or age. An idle preview for the same task leaves the retry pending without stale holder details. Uninspected tasks are not treated as resolved.
- Once the slot is idle, a later ordinary `delivery cleanup --apply` reruns the existing guards and, if eligible, performs the same return/branch cleanup as on main. The journal is diagnostic, not authority to return a slot, and no background retry is scheduled. There is no new flag, wait, scoped return primitive, branch deletion path, alternate plain-worktree classification or additional Treehouse status probe. The stronger Treehouse refuse-if-busy mode is separate backlog work. There is no A1 declaration change.

## Targeted proof

Check scoped and bulk busy results and exit status; journal and report show current PID/name without argv; a replacement task gets a fresh record; an idle preview leaves the retry pending without stale holders; and a later ordinary apply retries and settles the record. Verify existing idle trimming and ordinary worktree cleanup behavior in focused tests. Use only disposable repositories, pools and journals in the checkout's ignored `.artifacts/`.
