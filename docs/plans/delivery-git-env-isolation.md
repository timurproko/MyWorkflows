# Isolate managed-copy Git operations from caller repositories

## Proposal and boundary

Prevent the shared workflow's self-update from selecting a caller repository through inherited Git environment variables. Every managed-checkout Git subprocess must use an isolated repository-local environment, and every hard reset must first establish the managed checkout's canonical worktree and metadata identity.

This repository has no `openspec/` directory. This file is the approved plan; its draft PR omits Automation. The maintainer explicitly approved implementation, and all four outcomes below are delivered. Do not mark the PR ready, arm auto-merge or merge.

## Confirmed failure

`scripts/managed-copy.mjs` runs `git fetch` and `git reset --hard @{upstream}` with only `cwd` set. A hook's inherited absolute `GIT_DIR` can select another repository's branch/index while Git writes its tracked tree into `~/.workflow`. Checking the path argument or `--show-toplevel` alone cannot distinguish this case. `templates/workflow-bootstrap.mjs` currently passes the same contaminated environment to both clone and delivery bootstrap.

The read-only investigation records occurrences on November 26, November 30 and December 3, 2026. Its report and proof are task evidence outside this repository; no reproduction or cleanup against the real `C:/Users/tprokopiev/.workflow` is authorized. Renaming that legitimate managed location or changing a CLI-home input variable does not fix repository selection.

## Implementation outcomes (approval scope)

### 1. Managed-copy Git subprocesses ignore caller repository selection (implemented)

- Build a fresh child environment at the central Git subprocess boundary in `scripts/managed-copy.mjs`, without mutating `process.env`. Apply it to clone, fetch, identity probes, HEAD reads and reset, for both `ensureManagedCopy` and `refreshManagedCopy`.
- Remove Git's repository-local environment set (`git rev-parse --local-env-vars` or an explicit equivalent): `GIT_DIR`, `GIT_WORK_TREE`, `GIT_COMMON_DIR`, `GIT_INDEX_FILE`, object/alternate/shallow variables, `GIT_PREFIX`, implicit-worktree/graft/replace variables and config injection variables. Remove indexed `GIT_CONFIG_KEY_*` and `GIT_CONFIG_VALUE_*` entries as well as `GIT_CONFIG_COUNT`, `GIT_CONFIG_PARAMETERS` and `GIT_CONFIG`. Handle environment-key casing appropriately on Windows.
- Deliberately retain authentication and transport configuration, including SSH command/agent and askpass settings, credentials/proxy environment and normal user Git configuration discovery. Do not indiscriminately remove every `GIT_*` variable or disable user configuration needed to reach the remote.
- Extend `test/managed-copy.test.ts` with real-child-Git disposable managed/upstream and foreign repository fixtures. Cover initial clone and both update entry points with absolute and relative `GIT_DIR`, explicit `GIT_WORK_TREE`, foreign index/common-dir, object/alternate/shallow and config-injection contamination, including indexed config entries. Exercise combinations as well as individual selectors.
- For every successful update case, assert the managed checkout receives exactly its own upstream content/HEAD. Snapshot the foreign symbolic branch and HEAD, all refs, index bytes, tracked/untracked working-tree bytes and status before/after; include staged and unstaged foreign edits and a local commit ahead of upstream so an accidental reset cannot pass unnoticed. Assert those snapshots remain unchanged and transport settings survive sanitization.

### 2. Hard reset requires the managed checkout's own canonical identity (implemented)

- Before any reset, resolve the intended managed root and its own `.git` directory canonically. With the sanitized environment, obtain both Git's canonical worktree identity and its actual absolute metadata directory; check the common directory too so metadata redirection cannot select foreign state.
- Require the worktree to be the canonical managed root and metadata/common directory to be that standalone managed clone's own `.git`. Reject foreign gitfiles, redirected/symlinked metadata and worktree configuration mismatches instead of trusting `cwd` or `--show-toplevel` alone. Preserve legitimate canonical path handling on Windows.
- Perform identity checks before fetching where practical and recheck immediately before reset. Fail closed on missing, unresolvable or mismatched identity; never run reset after a refusal. Keep the existing one-line, non-blocking refresh/bootstrap failure reporting; explicit ensure/install callers retain their existing error contract.
- Add disposable mismatch regressions, including a foreign metadata pointer that still reports the managed path as its worktree, a foreign worktree configured in managed metadata, and metadata/common-directory redirection. Assert refusal and unchanged managed/foreign branch, refs, index and working-tree state. Retain normal clone/update and hourly-throttle controls.

### 3. Adopter bootstrap clears hook-local Git state before launching children (implemented)

- Update the standalone `templates/workflow-bootstrap.mjs` so both its clone subprocess and delivery-bootstrap child receive the same repository-local environment isolation. It must remain self-contained when copied into an adopter that does not yet have the shared checkout; keep its removal contract aligned with the central implementation and cover that alignment in focused assertions.
- Preserve authentication/SSH configuration, CI and `WORKFLOW_BOOTSTRAP_SKIP` behavior, stderr output, timeouts and the promise never to fail the caller. This is defense in depth: old carried templates still need central protection, and direct CLI calls must be safe too.
- Add the required end-to-end case in `test/managed-copy.test.ts`: a disposable adopter repository pushes to a disposable remote through a real `pre-push` hook running the copied template and real delivery bootstrap. Give it an isolated `HOME`/`USERPROFILE`, a disposable managed checkout/upstream, foreign hook-style Git selectors and an expired fixture `FETCH_HEAD` stamp. Use local origins only; no real-home access, production installation or external network is needed.
- Assert the push/bootstrap path runs the due managed update, installs only its own upstream, and leaves caller local branch, refs, index and working tree unchanged. The receiving disposable push remote may gain the intentionally pushed commit; that expected effect is distinct from forbidden caller mutation. Cover relative and absolute selector behavior across the direct-child and hook cases. Keep existing template skip/offline controls.

### 4. Shared guidance explains safe managed-home invocation and rollout (implemented)

- Correct the `~/.workflow` paragraph in `skills/change-delivery/SKILL.md`, not its installed user-level copy. Retain the legitimate shared checkout location and hourly-update behavior; explain that invoking delivery can update it and hook/cross-repository callers must clear repository-local Git variables while retaining authentication settings.
- Document the central isolation and reset-identity boundary, disposable integration-test setup and template rollout in the existing managed-copy/bootstrap guidance in `README.md` as needed. A CLI-home variable is an input tool location, not an adopter output destination; relocating production home is not a workaround.
- Existing installed shared copies receive central protection through the normal update path after merge. Adopters carrying the bootstrap template need to copy the corrected template separately for pre-download/old-version defense. No adopter repository edit, home repair, ignored-state cleanup, protection change or credential expansion is part of this PR.

## Targeted verification after approval

- `npx vitest run test/managed-copy.test.ts`: real-Git contamination matrix, canonical identity refusals, untouched foreign snapshots and disposable pre-push/bootstrap integration.
- `npx vitest run test/bootstrap.test.ts`: touched standalone template behavior and non-blocking/skip controls.
- Run only specific install/skill tests affected by the implementation or wording changes, if needed; never run the full suite.
- `git diff --check` and `delivery check-body --body-file C:/Users/tprokopiev/.crew/tasks/delivery-git-env-isolation/pr-body.md` before plan publication; final body validation before completing implementation.
- All disposable repositories, home directories, proof and scratch for this task live under `C:/Users/tprokopiev/.crew/tasks/delivery-git-env-isolation`, outside the working copy. Keep cleanup scoped to fixtures created by this task and stop every started process/server before reporting.

## Publication and handoff

Work only in `C:/Users/tprokopiev/.treehouse/MyWorkflows-a72bb3/1/MyWorkflows` on `fix/delivery-git-env-isolation`. Publish through the repository's normal checked draft-PR flow. Use `WORKFLOW_BOOTSTRAP_SKIP=1` for every push while the defect is unfixed, and verify local branch HEAD and the remote branch head equal the intended commit after each push. Read default-head health once before the final push and report the exact snapshot without polling CI.

The plan was published alone with all four outcomes unchecked in PR #54, then explicitly approved. Implementation delivered and ticked those outcomes in order. All regression fixtures used disposable homes and repositories; no scope expansion, real-home reproduction or cleanup was performed. Central protection still requires deployment through the normal managed update, and adopters must copy the corrected template separately. Report the pushed implementation without waiting for CI or bot readiness.
