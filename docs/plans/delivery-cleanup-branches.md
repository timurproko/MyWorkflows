# Repository-wide delivery cleanup without per-repository setup

## Proposal and approval boundary

Extend the shared `my-git-workflows` command `delivery cleanup` into a safe, repository-wide maintenance report, with explicit `--apply` and a versioned `--json` contract. Reclaim stale local branches and excess idle pool slots, preserve closed/deferred work remotely before local deletion, and fast-forward a safe primary default checkout. Every adopter receives the behavior through the managed workflow update; no adopter file or repository-specific setting is required.

**Plan only; implementation requires maintainer approval.** This repository has no `openspec/` directory, so this document is the complete planning artifact and the draft PR omits Automation. Do not initialize OpenSpec just for this change. There is exactly one Implementation outcome:

- [ ] Repository-wide cleanup safely reclaims stale branches and excess idle slots, preserves deferred work, updates a clean default checkout, and reports every action or refusal in text and JSON.

All implementation tasks below belong to that single outcome. They remain unstarted in this PR.

## Problem and baseline

The owner's 2026-12-13 observation: two primary checkouts retained 28 and 14 local branches after their remote refs disappeared, and were 27–30 commits behind. Squash merges defeat `git branch --merged`. One closed/deferred PR's local branch was the only surviving copy after remote deletion. One pool grew to 16 slots and about 72 GB despite only 6–8 simultaneous users. These are motivation, not authorization to clean those machines during implementation.

Baseline inspected at commit `9b0afd7` (`main` at task start). Exact current entry points and quotations:

| File / functions | Current behavior, quoted from implementation |
| --- | --- |
| `bin/delivery.mjs`, cleanup command arm and `USAGE` | `cleanup [--apply] [--path <worktree>]` is described as `Report, or with --apply remove, merged clean worktrees; a pool slot is returned to its pool instead`. Parses only `apply` and `path`, calls `cleanupWorktrees`, prints `formatReport`, then appends `misplacedReport()` to stdout. No JSON or failure aggregation. |
| `scripts/worktree-cleanup.mjs`, `cleanupWorktrees` | Iterates `worktrees.slice(1)`; the primary checkout and orphan local branches are never inspected. Applies `discard(...)` then `git(primary.path, ["branch", "-D", worktree.branch])`. No fetch/prune of origin, default-branch update or pool trim. |
| Same file, `inspectWorktree`, `isMerged`, `contains`, `defaultFindMergedPull` | `locked`, `prunable`, current checkout, nested repository, detached HEAD, dirty/untracked files and `.artifacts/KEEP` block ordinary removal. The pool guard says `a pool slot that no task holds (${slot.status}); \`treehouse prune\` reclaims it`. Lookup is `gh pr list --head <branch> --state merged --limit 1 --json number,headRefOid`. Local HEAD must equal the PR head or be its ancestor; `contains` fetches `refs/pull/<number>/head`. Unknown comparisons keep the worktree. |
| Same file, `discard`, `defaultRemove` | For a pool slot, `await remove(join(worktree.path, ".artifacts")); await pool.giveBack(worktree.path, { force });`; otherwise recursively removes the folder. Then `git worktree prune`. `defaultRemove` uses Node `rm` with retries, not shell deletion; junction targets survive. |
| Same file, `finishWorktree`, `findWorktree`, `formatFinish` | `Finish one task: remove its worktree and, when its pull request merged, its local branch.` Resolves path, `.worktrees/` folder name or branch among linked worktrees only. `--force` can discard files but retains commits not proven merged; current checkout, locks and nested repositories cannot be forced. No matching linked checkout is an error. CLI exits 1 on non-removal/failure. |
| Same file, `formatReport`, `parseWorktrees`, `canonical`, `samePath` | Reports each linked checkout, or `No linked worktrees.`; no single summary/count/space contract. Parses non-NUL porcelain, uses native realpath with fallback, and compares paths case-insensitively on Windows. |
| `scripts/worktree-pool.mjs`, `SETTINGS_FILE`, `adoptLegacySettings`, `readSettings`, `readPoolSetting`, `writePoolSetting`, `poolState`, `formatPool` | Settings live at `join(managedRoot(), "settings.local.json")`, normally `~/.workflow/settings.local.json`, ignored by Git. Legacy `~/.config/delivery/settings.json` is adopted. `pooledWorktrees !== false` enables pooling; `active: enabled && Boolean(version)`. Writers preserve unrelated keys. There is no idle retention setting. |
| Same file, `startWorktree`, `startingPoint`, `defaultBranch` | `A branch that already has a worktree is continued there.` New tasks use a leased slot when pooling is active, otherwise `.worktrees/<name>`. New branches start at freshly fetched `origin/<default>` or named base; without origin use local. Existing local branches are reused. Plain new branches use `--no-track`. Default name comes from `origin/HEAD`, with `remote set-head origin --auto` fallback. |
| Same file, `defaultPool.version`, `.slots`, `.lease`, `.giveBack` | `treehouse status --json` supplies slots; `.slots` currently catches every error and returns `[]`. Lease is `treehouse get --lease --json`; return is `treehouse return [--force] <path>`. No destroy adapter, strict inspection or retained-count control. |
| `scripts/worktree-guard.mjs`, `misplacedWorktrees`, `formatMisplaced`, `misplacedReport` | Lists worktrees outside `.worktrees/` and known pools, with replacement instructions; never removes them. Cleanup currently appends this prose, which would corrupt JSON. |
| `skills/change-delivery/SKILL.md`, section 7; `README.md`, local setup | Skill says `Both remove a worktree and its local branch only when its PR merged` and `A pool slot is returned to its pool, not deleted`. README cleanup row says `List merged, clean worktrees that can be removed; --apply removes them, and returns pool slots to their pool`. Both need correction with implementation, not in this plan PR. |

Current coverage is in `test/worktree-cleanup.test.ts`, `test/worktree-pool.test.ts`, and `test/worktree-guard.test.ts`. Existing dependency injection (`git`, `findMergedPull`, `remove`, `pool`, settings `file`) is the model for deterministic tests.

## Safety and command contract

### Modes, scope and ordering

- `delivery cleanup [--apply] [--json]` works from any checkout of one repository, discovering its primary checkout through Git metadata. It never sweeps other repositories or machine-global pools. All Git mutations run against that primary identity with repository-local Git environment selectors cleared using `managedGitEnvironment`; preserve authentication/user configuration. Revalidate canonical common-dir identity before mutations.
- Preview is the default: it may fetch/prune **remote-tracking metadata** and read PR/treehouse evidence, but never deletes local branches or folders, pushes parked refs, advances the checked-out branch, returns leases, or writes settings. Document this fetch exception to “report only.” Apply recomputes evidence; it does not consume an old preview as authorization.
- Fetch `origin` with `--prune` before classifying gone upstreams or behind counts. Failure is unknown, not proof of gone/merged: keep affected resources and record an error. No origin is a reported unavailable branch/default phase, not a reason to guess. Independent safely verified phases may still finish; return partial/error status honestly.
- Preserve `--path <worktree>` compatibility: it limits **all destructive scope** to that checkout and its branch. Do not advance primary default, sweep unrelated branches or trim pools in this mode. Its JSON scope records the restriction. Ordinary no-path cleanup performs the full sweep.
- Order: identify repository/settings and fetch; inspect linked worktrees with existing guards plus pool live-state protection; remove only eligible ordinary worktrees; rescan worktrees/branches; classify and apply orphan branch actions; update default checkout when eligible; inspect/trim this repository's pool; aggregate. Do not count one branch twice when worktree removal already deleted it.
- No new automatic scheduler, crew implementation, live cleanup, cross-repository config, `treehouse.toml`, protection edit, credential expansion, or risky force option is included.

### Local branches and deferred work

Local branches belong to the common repository, not a particular linked checkout. Enumerate `refs/heads` from the primary using structured `for-each-ref` fields (ref, OID, upstream ref/remote, commit ISO date); compare to freshly fetched refs, not localized `[gone]` text.

1. Never select the actual default branch for deletion, any branch checked out in **any** remaining worktree (including primary, detached/caller/locked/prunable records as applicable), or a branch with unresolved identity. Conservatively keep all checked-out branches rather than attempting to decide an ordinary worktree is idle. Rescan immediately before deletion. An unrelated idle branch is not blocked merely because primary is dirty, but primary itself must never be switched or reset.
2. Automatic stale-branch candidates have a configured **origin** upstream which no longer exists after successful prune. Upstream still present, tracking another remote, or inconsistent upstream metadata means keep with a reason. No-upstream branches are retained, even when a PR is found; list their last commit date and optional PR state. In particular no-upstream/no-PR branches must never be deleted. This conservative boundary matches the requested gone-upstream rule and protects plain `start --no-track` tasks until they are published; explicit `finish` retains its existing merged-task behavior.
3. Query PRs by exact head branch across **all states**, with pagination, repository identity, head repository, head OID, base ref, number and state/merged evidence. Do not reuse the existing merged-only `--limit 1` lookup for this classification. Reject fork/name collisions, ambiguous/reused branch histories, open/reopened PRs and uncertain/failed lookup. Require a matching same-repository terminal PR into the actual default branch. Unknown is never CLOSED or MERGED. A branch reused across multiple PRs must have a uniquely proven relevant head/history, otherwise keep.
4. **MERGED:** prove every local commit belongs to the source head of that merged PR, by exact OID or ancestry. Fetch and verify the origin PR head ref before using it as surviving remote source evidence, so squash merge ancestry into default is not required. Extra/unpushed local commits, missing PR objects, mismatched source head or unknown ancestry mean keep. If unique commits have no verified surviving remote source, keep; merged PR state alone is not data preservation. No `git branch --merged` heuristic.
5. **CLOSED, not merged:** preserve the **entire observed local tip**, including any unpublished commits, at `refs/heads/parked/<original-name>` on origin before local deletion. Example `feature/deferred` maps to `parked/feature/deferred`. Check validity with Git, then `ls-remote` the exact destination. Existing same OID: skip push but still confirm the ref. Existing different OID or prefix/ref-name conflict: keep and report; never overwrite or invent a second parking name silently. If absent, push the captured full OID with an explicit destination ref and a create-only empty expected-ref lease, so a concurrent creator cannot be overwritten (no history rewrite). This is not permission for force-pushing existing work.
6. After a successful parked push, independently read the remote exact ref and require equality to the captured local OID. Recheck PR remains closed/unmerged, local OID is unchanged and no worktree checked it out. Only then delete the local branch. Failed push, successful push with failed/mismatched confirmation, reopening, ref movement or authentication/network error leaves the local branch intact. Record parked success even if subsequent local deletion fails; retries then skip the identical push. Never remove the parked branch in cleanup.
7. Branch deletion uses fresh checked-out protection and expected-tip validation; retain Git's own refusal for checked-out branches. Do not rely on an earlier worktree snapshot or unconditionally run `branch -D` on an old name. Implement expected-ref locking/compare-and-delete without weakening checked-out checks; where concurrency cannot be positively excluded, keep and report `changed-during-cleanup`. Git/other tools do not offer a global cross-controller checkout transaction: recheck immediately at the mutation boundary, fail on contention, and document that external simultaneous Git mutation must not be initiated during apply.

### Primary default branch

- Discover the actual GitHub default branch, not `main`, `develop`, the current branch, or only a possibly stale `origin/HEAD`; require its freshly fetched origin ref. Report exact local default versus origin ahead/behind counts using `rev-list --left-right --count`. A missing local default is reported, not created or checked out.
- Apply fast-forward only if primary is currently on that default branch, has no tracked/staged/untracked changes, no operation/lock in progress, and local default is an ancestor of the fetched origin tip. Recheck checkout, cleanliness and OIDs immediately before `merge --ff-only <captured-origin-tip>` from primary. Never stash, checkout another branch, rebase, merge-commit or reset. Git refusal (including ignored-file overwrite) is reported without a fallback.
- Preview says “would fast-forward N commits.” Dirty checkout, another checked-out branch, detached primary, local-ahead/diverged history, uncertain history, missing default ref or failed fetch means leave alone and report counts when known. A clean branch already equal to origin is a no-op; local-ahead is not a fast-forward candidate. Cleanup from a task checkout must not modify that task's HEAD/index/files.

### Pool retention and treehouse-only safe removal

Read `treehouse destroy --help` and `treehouse prune --help` on the implementation machine before changing the adapter. Observed `treehouse v3.1.8` help states:

> A bare destroy removes only the genuinely disposable set (merged, clean, idle, unleased) and SKIPS everything else, telling you which flag would include it.

> `treehouse destroy <pool-path> --all` targets all worktrees in THAT pool; `--yes` executes. Bulk skips exit zero; a single-target skip exits nonzero.

> Prune is a dry run by default. `--prune-orphans` includes backing-repository-missing orphans as **unverified** candidates.

- Add machine setting `cleanupIdleSlots`, default **2**, in the same `SETTINGS_FILE` JSON object as `pooledWorktrees`. Add `delivery pool --keep-idle <nonnegative-integer>` to display/set it without changing pool on/off. Existing commands/settings remain compatible; missing value defaults to 2, malformed/negative/fractional values refuse trim rather than coerce. Preserve unknown settings and legacy adoption. This is a per-machine retention target applied independently to each repository pool, not a global two-slot quota.
- Inspect any existing pool for this repository even if new-task pooling is currently off; do not enable pooling or create a missing pool just to inspect/clean it. Strict inspection must distinguish no pool/no executable from failure/malformed evidence; do not reuse `.slots` silently returning `[]` for dangerous decisions. Missing tool is a reported unavailable phase; broken installed-tool evidence is an error.
- Treehouse owns safety classification, pool identity and final removal, not delivery's interpretation of a directory name or a clean Git status. Obtain a safe **dry-run destroy preview** and status, validate pool membership/canonical paths, and retain every unsafe slot with treehouse's exact diagnostic reason. Unknown format/version or missing safety evidence fails closed. Never infer that a lease disappeared because `status` failed.
- Retain up to `cleanupIdleSlots` from the positively disposable idle set, deterministically by numeric slot identity (path tie-breaker). Retained slots get reason `warm reserve`; unsafe/leased/in-use/dirty/unmerged/unverified/damaged/orphaned slots do not consume the warm reserve quota. Do not create slots to reach the quota. Record pre/post counts; concurrent activity can leave more than the target but must never trigger forced deletion.
- **Retaining two is incompatible with blindly destroying all eligible slots.** Use the supported narrow safe operation `treehouse destroy <excess-slot-path> --yes`, with **no `--include-*` flags**, for each excess slot. This has the same safe classification as the requested `treehouse destroy <pool> --all --yes`, without removing the retained reserve. For an explicit keep-idle value of zero, the repository-scoped bulk command is permitted, also without include flags. Never temporarily lease/return reserve slots just to protect them from bulk deletion.
- Recheck each target with treehouse at execution; let treehouse refuse if it becomes leased or in use. Treat single-target refusal as kept with treehouse's reason, distinguish unexpected execution errors, and rescan afterwards rather than interpreting exit-zero bulk skips as removal. No `--include-unlanded`, `--include-in-use`, `--include-leased`, `--force`, `--prune-orphans`, global prune, raw `rm` or manual Git removal for trim. Do not stop a process, return another task's lease, touch an unsafe slot, or bypass a keep marker/nested repository. Apply delivery's KEEP/nested-repository guard as an additional refusal even if treehouse considers a slot disposable.
- Broad cleanup must not route a leased/in-use/unknown pool slot through the old `discard`/`giveBack` path to circumvent safe trim. Report these as kept. Explicit `delivery finish <owned-task>` remains the separate existing authorized return operation; it is not pool trimming, and its force semantics are not expanded. Ordinary non-pool merged-worktree cleanup retains all existing refusals.
- Size reporting is best effort. Use treehouse-provided byte evidence where available, or bounded Node metadata traversal before removal that never follows symlinks/junctions/reparse targets. Only count confirmed removed folders. Mark approximate logical bytes as estimates, not guaranteed filesystem free-space deltas (hardlinks/compression/open handles can differ); use null when unknown. Returned slots are not freed space. Size lookup failure must not relax safety or hide removal failures.

### Text, JSON and exit status

One first text summary line reports preview/apply, branches deleted/parked, ordinary worktrees removed, slots returned/trimmed, default commits advanced, kept/error totals and freed bytes where known. Then show actions and a **Left alone** list with a reason per branch/worktree/slot/default item, including dates for unpublished branches. Zero worktrees must not suppress branch/default/pool reporting.

`--json` writes exactly one JSON object and newline on stdout, never appended misplaced-worktree prose, banners or mixed subprocess output. Warnings/update notices stay on stderr. Add misplaced worktrees as structured kept entries, deduplicating resources already reported. Propose this stable v1 shape (all keys present, nullable values explicit):

```json
{
  "version": 1,
  "repository": { "root": "C:/repos/example", "name": "owner/example", "defaultBranch": "main" },
  "mode": "apply",
  "scope": { "worktree": null },
  "status": "ok",
  "summary": {
    "branchesDeleted": 0, "branchesParked": 0,
    "worktreesRemoved": 0, "slotsReturned": 0, "slotsTrimmed": 0,
    "defaultCommitsAdvanced": 0, "kept": 0, "errors": 0,
    "freedBytes": null, "freedBytesEstimated": false,
    "planned": {
      "branchesDeleted": 0, "branchesParked": 0,
      "worktreesRemoved": 0, "slotsReturned": 0, "slotsTrimmed": 0,
      "defaultCommitsAdvanced": 0
    }
  },
  "items": [],
  "errors": []
}
```

Each `items[]` uses fixed fields: `kind` (`branch|worktree|slot|default`), `name`, `path`, `head`, `upstream`, `lastCommitAt` (ISO date or null), `pull` (null or `{number,state,head}`), `parkedRef`, `action` (`delete|park-delete|remove|return|trim|fast-forward|keep|noop`), `result` (`planned|applied|kept|failed|noop`), `reasonCode`, `reason`, `ahead`, `behind`, `bytes` (nullable). A parked-ref confirmation followed by deletion failure remains represented in item/error details and accurate summary, not falsely reported deleted. `errors[]` uses `{phase,code,item,message}` with sanitized messages and no credentials. Sort items deterministically by kind/name/path; preserve treehouse's human reason alongside stable delivery reason codes. Preview uses planned items and **zero actual removal counters**, with proposals in the fixed `summary.planned` action counters shown above. Apply retains the observed plan counters and separately increments actual counters only on confirmed success. Do not overload “removed” to mean “would remove.” `summary.planned` is always present, all counters default zero.

Exit codes: **0** = complete trustworthy report/apply (ordinary safety keeps/no-op/remaining reserve are normal); **1** = operational/verification error or partial apply, with any earlier successes preserved; **2** = usage/configuration/repository-identity failure before safe operation. JSON error paths use the same envelope with `status: error|partial`, even for argument errors when `--json` was requested. Unavailable configured capabilities and GitHub verification failures are explicit errors; absent optional treehouse/no existing pool is a normal kept/unavailable item. Crew can call `delivery cleanup --apply --json` once per project, relay `summary`, `items` and nonzero status, and must not retry with stronger flags.

### Decision on finish

Yes: share the **targeted branch inspection/deletion primitive** with `finishWorktree` after its successful worktree removal/return. It already deletes the merged branch today; the refactor should prevent divergence and make a retained branch's reason explicit, not invoke a repository-wide sweep. Preserve its ability to finish a proven merged branch with no upstream. Do not auto-park unrelated branches, advance default, trim pools, or add closed-worktree forced removal through finish. Preserve CLI exit 1 for failed/kept finish. A removed checkout whose branch cannot safely be deleted reports that partial result; forced finish still never deletes unmerged commits. No new automatic invocation from `start`.

## Files and functions to change after approval

Names below are proposed public/helper boundaries, not claims that they already exist.

| File | Changes |
| --- | --- |
| **New** `scripts/repository-cleanup.mjs` | `cleanupRepository` orchestrates phases/scope; `inspectDefaultCheckout` / `advanceDefaultCheckout`; `cleanupExitCode`, `formatCleanupReport`, `serializeCleanupReport`, `emptyCleanupReport` own v1 output/error aggregation. Accept injected Git, PR, pool, settings and size providers. |
| **New** `scripts/branch-cleanup.mjs` | `listLocalBranches`, `findBranchPullRequests`, `inspectLocalBranch`, `cleanupLocalBranches`, `parkClosedBranch`, `deleteVerifiedBranch` implement fresh-origin classification, terminal PR/head proof, confirmed create-only parking and final checked-out/tip guards. Keep provenance checks separate from mutation. |
| **New** `scripts/pool-cleanup.mjs` | `inspectPoolCleanup`, `trimPool`, `measureSlotBytes` handle retention planning and safe treehouse calls, reasons, bounded non-following size estimates and post-state accounting. Never remove slots via Node rm. |
| `scripts/worktree-cleanup.mjs` | Retain `cleanupWorktrees`, `inspectWorktree`, `discard`, `finishWorktree`, `contains`, `formatFinish`, `canonical`, `samePath` APIs as needed for compatibility; add live leased/in-use/unknown protections to broad sweeps and route branch deletion through the shared safety primitive. Preserve KEEP/nested/current/lock/force boundaries, record partial worktree success before branch failure. Replace/extend `parseWorktrees` callers with NUL-safe porcelain parsing for spaces, quotes and Unicode paths. |
| `scripts/worktree-pool.mjs` | Add `readCleanupIdleSlots`, `writeCleanupIdleSlots`; extend `poolState`/`formatPool` and preserve settings/legacy behavior. Add strict `defaultPool.inspectCleanup`, `defaultPool.previewDestroy`, `defaultPool.destroySafe` methods with injected command runner; canonical membership checks, no include flags and reason-preserving failures. Leave `startWorktree`, `startingPoint`, `defaultBranch` behavior unchanged, apart from shared parser compatibility. |
| `bin/delivery.mjs` | Extend USAGE/cleanup parser with `--json`; invoke `cleanupRepository`, print one format, set stable exit code. Add `pool --keep-idle` validation and display. Ensure cleanup JSON errors are serialized rather than falling through generic text-only catch. Integrate `misplacedWorktrees` as data, not `misplacedReport` stdout. |
| `scripts/git-environment.mjs` | Reuse `managedGitEnvironment` at the new cross-checkout Git boundary; no relaxation of the shared managed-copy sanitizer. |
| `skills/change-delivery/SKILL.md` | Update section 7 and command references: preview fetch exception, branch classification/parking confirmation, refusal handling, default FF, warm reserve machine setting, cleanup JSON/exit meanings, targeted finish and treehouse-only internal safe trim. Replace “pool slot never deleted” with return-versus-safe-excess-trim distinction. Retain the prohibition on agents manually returning/pruning/destroying slots or changing pooling without permission. Edit the repository source, never installed user skill links. |
| `README.md`; **new** `docs/delivery-cleanup.md` | Correct command table/local setup, settings example and no-config rollout. Detail preservation/recovery (`parked/<name>` can be fetched/restored), no-upstream dates, safety refusals, default behind counts, JSON v1/codes, scope/finish semantics and Windows support. Link detailed docs from README; document ordinary kept outcomes versus errors and non-atomic concurrent Git limitations. |
| `test/worktree-cleanup.test.ts`, `test/worktree-pool.test.ts`, `test/worktree-guard.test.ts`; **new tests below** | Disposable repository/remote/home fixtures and fake gh/treehouse adapters; adapt old expectations only where the approved contract intentionally changes idle/leased behavior. No weakening of existing data-preservation assertions. |

Avoid a new import cycle: the existing cleanup/pool modules already import one another. Keep branch and pool-trim modules dependency-injected and independent of the coordinator; pass low-level dependencies down instead of importing orchestration back into them. Refactor shared parsing/path utilities into **new** `scripts/worktree-git.mjs` if needed to break that existing cycle; preserve re-exports for current tests/callers.

## Windows and path requirements

- Support real Windows paths longer than 260 characters, spaces, Unicode and junctions. Use `execFile` argument arrays (`shell: false`), native canonical paths for identity and forward slashes only for display/JSON. Use NUL-delimited Git porcelain/ref data, not shell quoting or line splitting that loses filenames.
- Use command-scoped `git -c core.longpaths=true` for new cleanup Git operations; never modify a user's global or adopter repository configuration. Node filesystem calls may use `path.toNamespacedPath` internally on Windows; never pass `\\?\` display paths blindly to gh/treehouse or compare namespaced/non-namespaced strings as different slots. Fail closed if a path cannot be inspected.
- Delegate pool removal to treehouse even for long paths; a treehouse long-path failure means keep/error, never shell `rm -rf`, PowerShell force deletion or a retry with include flags. Preserve junction/symlink targets in size traversal and ordinary worktree deletion.
- Task scratch, fixtures, isolated homes and logs for this implementation belong outside the checkout in the crew task directory. Existing production primary checkouts, pools, branches, settings and the managed home are never destructive test targets. Clean only created disposable fixtures, using bounded retrying Node removal; stop every spawned process/server before reporting.

## Named tests and what each must prove

Use local bare origins plus primary/linked/disposable other clones (the existing pool test fixture already publishes a newer default). Fake PR and treehouse providers for unit tests; add child-process fake `gh`/`treehouse` executables for CLI tests so argument parsing and stdout/exit contracts are exercised without GitHub or production pool mutations. Fixtures capture refs, HEADs, status, index/working-file bytes and leases before/after refusal paths. Isolate HOME/USERPROFILE and managed update stamps, seed any tool caches; no test may auto-update the real managed copy.

### New `test/branch-cleanup.test.ts`

- `reports gone-upstream squash-merged branches without deleting in preview`: real squash merge, deleted origin head, actual fetch/prune; PR-head proof schedules deletion without default ancestry and leaves local ref/files unchanged.
- `deletes only a verified merged source tip after apply`: exact PR head and ancestor cases pass; no surviving remote source proof keeps the local ref.
- `keeps merged branches with unpushed commits`: add a post-PR local commit; snapshot shows no delete/park/push and reason names unpublished work.
- `parks a closed deferred branch before deleting its only local copy`: gone remote, CLOSED PR, unique local work; exact remote parked ref exists before local deletion and all work can be cloned back.
- `skips an identical parked push and refuses a conflicting parked ref`: same OID is idempotent and confirmed; different OID/prefix collision never overwrites.
- `keeps the branch when parked push or confirmation fails`: inject rejection, disconnect and mismatched/read-failed confirmation; original local tip remains, successful partial park is reported honestly.
- `keeps branches in use in any worktree`: primary, caller, linked leased/locked worktree and late checkout; no ref delete regardless of PR state.
- `keeps no-upstream no-PR branches and reports last commit dates`: include old and recent private branches; dates stable, no age-based deletion; also prove no-upstream terminal-PR branches remain conservatively reported.
- `keeps open ambiguous foreign-head and unknown-PR branches`: pagination/reused names/forks/reopened PRs and API failure never become terminal evidence.
- `failed fetch is not upstream gone`: live remote remains protected when fetch/prune fails; other-remote and still-present-upstream branches kept.
- `ref movement during apply aborts deletion`: local-tip change, PR reopening and parked-ref race are detected; no stale-name deletion or remote overwrite.

### New `test/repository-cleanup.test.ts`

- `fast-forwards only the clean primary default checkout`: origin ahead, nonstandard default name, preview/apply and already-current no-op; task checkout unchanged.
- `reports dirty checkout without stashing or advancing`: staged, unstaged, untracked and operation-in-progress variants; correct behind count, index/worktree bytes unchanged.
- `refuses non-fast-forward local-ahead and diverged defaults`: counts are accurate; no reset, merge commit or rebase.
- `reports behind when primary is elsewhere or default evidence is unknown`: other branch, detached, missing local default, stale origin HEAD and failed default lookup; no implicit checkout.
- `works without linked worktrees and deduplicates removed branches`: orphan branches still cleaned; no doubled actions/counts.
- `path scope cannot trigger repository-wide maintenance`: unrelated branches/default/slots unchanged, only named task eligible.
- `partial apply preserves earlier successes and reports remaining failures`: ordinary worktree removed but branch kept, or parked ref created but local delete fails; truthful counters/nonzero status.
- `foreign Git selectors cannot redirect cleanup`: inherited foreign GIT_DIR/index/common-dir/config injection cannot mutate a second disposable repository; transport settings survive sanitization.

### New `test/pool-cleanup.test.ts` and extensions to `test/worktree-pool.test.ts`

- `retains two disposable warm slots and destroys only safe excess`: mixed 16-slot fake pool with leased/in-use/dirty/unmerged/unverified/damaged/KEEP/nested entries; only excess verified idle slots targeted, stable reserve selection, every keep has reason.
- `safe destroy command never contains include or force flags`: assert exact argument arrays for single excess-slot and keep-idle-zero scoped bulk forms; no global prune, return, manual rm or config file write.
- `leased slot and a slot leased after preview are never trimmed`: fake treehouse changes state between preview/execute; single-target skip retained with treehouse reason and unchanged lease/worktree.
- `dry run and unparseable treehouse evidence cannot delete`: preview makes no state changes; unknown version/output/status failure refuses trim rather than reporting empty.
- `absent treehouse or pool does not create one`: no state directory or settings writes; disabled pooling still allows inspection of an existing pool without enabling it.
- `idle retention settings default to two and preserve machine keys`: valid 0/2/N, display/JSON, legacy migration, on/off independence, bad JSON/negative/fractional/text values rejected.
- `reports only confirmed space estimates without following junctions`: unknown bytes use null; partial failure counts only confirmed removed targets, returned slots contribute no freed bytes; external target files unchanged.
- `finish reuses a retained warm slot without changing start semantics`: after trim the next `startWorktree` still leases an existing reserve; new task starts at published default, existing-task continuation unaffected.
- Extend cleanup/finish tests: broad cleanup leaves leased/in-use/unknown slots alone; explicit owned merged-task finish still returns its slot, clears scratch, deletes only its verified merged branch; forced finish never deletes unmerged branch work.

### New `test/cleanup-cli.test.ts`; existing guard/cleanup regressions

- `json stdout is exactly one versioned envelope`: fake gh/treehouse/misplaced worktrees, preview/apply/no-op and no-linked-worktree cases; all keys/types/order/counters/date/reason codes verified, notices only stderr.
- `exit codes distinguish ordinary keeps partial failures and invalid input`: assert 0/1/2 and structured JSON errors, including unknown flag, corrupt setting, fetch/PR failure, failed parked push and failed safe destroy.
- `text begins with one summary and lists every left-alone reason`: summary bytes unknown/known, planned versus applied, no mixed misplaced prose in JSON.
- `finish branch cleanup is limited to the just-finished branch`: no unrelated PR query/push/delete/default-update/pool-trim; finish's no-upstream merged task and --force refusal semantics remain.
- `long paths spaces Unicode and junctions preserve identity and external data`: >260-character disposable path, Windows case and namespaced identity checks, canonical pool membership, no link traversal. Run actual long-path Git/Node subprocess coverage on Windows, not only mocked path strings; non-Windows covers long names and symlinks.
- Retain existing tests for KEEP, nested repositories, lock/current checkout, detached/prunable records, post-merge extra commits, limited worktree scope, plain-versus-pooled start, misplaced reporting and guard behavior.

## Implementation sequence within the one outcome

1. Add report/schema and disposable fixtures; implement branch inspection/preservation with mutation-boundary refusals.
2. Add default inspection/FF and coordinate existing safe worktree behavior, including strict leased-state protection and targeted finish reuse.
3. Add machine retention setting, strict treehouse adapter/preview parsing, excess-only safe trim and space accounting.
4. Wire CLI scope/text/JSON/error paths; update source skill, README and detailed docs; complete the named targeted tests. Keep the one PR outcome unchecked until **all** behavior, tests and docs are implemented.

If a required treehouse safety signal cannot be established from its installed CLI, report a blocking dependency and stop that implementation path; do not guess, add a per-repository config, or silently replace treehouse safety with raw removal. Safe per-path destroy is already supported in the inspected help, so positive idle retention does not depend on a treehouse change.

## Commands, repository checks and publication

This package requires Node **>=24**, ESM and pinned OpenSpec 2.3.0; dependencies are installed with `npm ci --ignore-scripts`. Vitest config is `vitest.config.ts`; it sets `DELIVERY_BASE_BRANCH=develop`, intentionally different from this repository's real GitHub default `main`. New default-branch tests must prove discovery does not accidentally use that environment value.

After approval run only the touched groups, for example:

```bash
npx vitest run test/branch-cleanup.test.ts test/repository-cleanup.test.ts test/pool-cleanup.test.ts test/cleanup-cli.test.ts
npx vitest run test/worktree-cleanup.test.ts test/worktree-pool.test.ts test/worktree-guard.test.ts
```

Use a file/test-name filter during iteration. Do **not** run the whole local suite or `node test/generated-palettes.mjs`; that script itself runs the entire suite repeatedly. Windows long-path tests need a real Windows targeted run; existing CI is Linux-only, so explicitly report this local evidence, not an imaginary Windows CI job. Add a focused Windows cleanup job to `.github/workflows/test.yml` during implementation if local Windows execution cannot provide repeatable evidence; do not change unrelated required gates.

Existing CI-critical checks, unchanged by this plan:

- `.github/workflows/test.yml`: Node 24 on `ubuntu-24.04`, `npm ci --ignore-scripts`, `npm test` (`vitest run`), then `node test/generated-palettes.mjs`; job/check **Delivery tooling tests** on push and pull_request.
- `.github/protection.json`: requires **Delivery tooling tests**, with shared **delivery / Delivery check** added by the default policy; do not rename gates or weaken protection.
- `.github/workflows/self-delivery.yml` calls `.github/workflows/delivery.yml`: trusted-base validation, **Promote or finalize the delivery**, **Delivery check**, advisory policy/default-health and label jobs. A plan with the single outcome open remains draft; no manual readiness/merge.
- `git diff --check`; `delivery check-body --body-file C:/Users/tprokopiev/.crew/tasks/delivery-cleanup-branches/pr-body.md` before plan publication. No Automation means no repository OpenSpec validation to invent. At implementation completion, add Acceptance and run the same body check with `--final` before ticking the outcome.
- Before the final publication push, read `delivery base-health --repo timurproko/MyWorkflows` **once**; report exact default-head SHA/status/run links, including unknown/failing. It is advisory, never permission to bypass a required check. Do not poll CI or bot readiness.

Plan publication: stage only this complete plan, commit as the configured maintainer, push `feature/delivery-cleanup-branches`, open a draft PR to GitHub's discovered default `main` with Proposal and the one unchecked Implementation outcome. Proposal links this document so a fresh agent can resume. Scratch/body/report live in the assigned crew task folder. Publish, write `Plan: <PR link>` plus five summary lines to `report.md`, run `crew done delivery-cleanup-branches`, and stop for approval. Never implement, mark ready, merge or run cleanup against this checkout as part of this planning task.

## Done criteria after approval

- One shared release and no adopter configuration make preview/apply work across repositories and machines; existing path-scoped cleanup and targeted finish remain bounded.
- Gone-upstream merged branches are removed only with verified PR-source preservation; closed work is remotely parked and independently confirmed before deletion; private/no-upstream, checked-out, ambiguous and unpushed merged work remains listed with dates/reasons.
- Only a clean primary default advances, by pure FF, otherwise behind/ahead and refusal are visible without changing task checkout state.
- Treehouse's safe mode alone removes verified idle excess, preserves the machine's default two warm slots, and never bypasses leased/in-use/dirty/unverified/KEEP/nested protections. The next start reuses a reserve.
- Text has one summary and reasoned left-alone entries; JSON v1 is parseable on every exit path with truthful actual/planned counters, nullable space evidence and stable 0/1/2 exit meanings for crew.
- Named refusal tests, real disposable remote parking/restore tests, start/finish regressions and actual Windows long-path coverage pass; no production refs/pools/settings or unrelated repositories were mutated by tests. Documentation and the source change-delivery skill match the implemented contract.
