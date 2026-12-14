# Revised plan: explicit, ephemeral live folders

## Scope and approval boundary

This revision supersedes the XR Build-specific proposal in draft PR #69. The coordinator requested a general
mechanism on behalf of the person; the earlier approval does not cover this design. **Plan only; stop for approval.**
No XR Build detection, app manifests, panel markers or hard-coded project layouts remain in the design.
This repository has no OpenSpec directory; the PR uses Proposal/Implementation without Automation.
No mechanism, marker, repository configuration or installed skill is changed by this planning commit.

## Product contract

The shared workflow may allow direct edits to one explicitly requested folder in a repository's **primary
checkout**. It is not a repository-defined delivery rule: this skill defines eligibility and a local, ignored
`.delivery-live` file records a temporary permission. Repository prose and a marker found on disk are never
sufficient authorization. Outside the selected subtree, the existing worktree/branch/plan/PR flow is unchanged.

### Explicit request and session binding

- The person must request live work and identify the folder, for example "work live in <folder>". A coordinator
  must carry that explicit request and exact folder in the task brief. Agents never enable live mode merely
  because they find a marker, read repository documentation, or want to avoid delivery checks.
- Proposed commands: `delivery live on <folder> [--for <duration>]`, `delivery live off <folder>`, and
  `delivery live status [<folder>]`, each supporting `--json`. Relative paths are resolved from the caller's cwd;
  results show the absolute canonical folder and primary checkout so there is no task-checkout guesswork.
- `on` requires that the caller is in the primary checkout; it does not silently forward a linked task checkout's
  path to the primary. Verify canonical top-level, primary worktree registration and its own Git/common directory.
  Reject bare repositories, linked worktrees, redirected metadata and nested repositories within the chosen path.
- Bind the marker to the current task session as well as an expiry. `on` creates a random session capability if
  caller-set `DELIVERY_LIVE_SESSION` is absent, returning it only in that command's result with caller-side export
  guidance. Subsequent eligibility checks require that capability and the current brief's explicit live request.
  Store only its digest in marker/local receipt; do not print the capability in status, logs or reports. CLI children
  cannot export to the parent. Never identify the session by the short-lived `delivery` process PID.
- A later session does not adopt an unexpired marker. Another session's marker is reported, not overwritten;
  a fresh explicit person request may revoke it with `off` and create a new authorization. `on` never silently
  renews an existing expiry. Copying a marker to another folder/repository/session grants no permission.

### Scope and live behavior

- The folder must exist and be a proper descendant of the primary checkout. Do not mark the repository root,
  Git metadata, a linked worktree, a nested repository, or paths reached through symlinks/junctions. Refuse nested
  or overlapping live roots rather than merging their authority. Check path components and native canonical
  paths, including Windows case handling and sibling-prefix traps. Nonexistent files may be created only beneath
  verified existing ancestors; revalidate scope before writes and before running commands.
- Inside the valid, explicitly requested live folder: no task worktree, branch, plan, draft PR or OpenSpec change.
  Never stage, commit, push, reset, stash or checkout, nor use equivalent restore/clean/switch/merge/rebase/ref or
  index mutations. Read-only Git inspection is allowed. The owner/coordinator commits checkpoints separately.
- Keep every edit and test/build output in the selected subtree. Preserve unrelated work; do not change another
  folder or follow a link out of scope. A general marker does not override task-specific restrictions: a brief
  may exclude runtime/library copies or forbid restarting an existing panel/server, and those limits still apply.
  Run only targeted safe tests/builds; do not restart an existing live server without separate explicit permission.
- Split mixed-scope work: stop and report an outside dependency, then request a separate normal-flow task.
  Do not carry live changes into a task branch or publish them to satisfy the normal handoff. Report **live**, the
  exact folder, changed files, behavior, commands/results, uncommitted state and gaps; no fabricated PR requirement.

## Outcome 1: a local-only, bounded live-folder lifecycle

Implement CLI routing in `bin/delivery.mjs` and an isolated module, proposed `scripts/live-folders.mjs`, with
injectable filesystem/Git/clock/session providers. No daemon, package install hook, global Git config or consumer
repository file is required.

- Marker schema v1 records canonical repository/common-dir and folder identity, random authorization ID,
  owner (configured person identity and host), session digest, createdAt and expiresAt. Owner text is audit data,
  not authentication. Also keep a narrowly scoped local receipt under the verified primary `.git/delivery-live/`;
  a hand-written marker without a matching receipt is unexplained and never enables live mode.
- Default lifetime: **2 hours**. `--for` accepts positive whole `m` or `h` values up to **24 hours**; reject zero,
  negatives, overflow, unknown units and unbounded durations. Expiry is absolute UTC, not extended by reads.
  A changed Git/common-directory identity, session mismatch, invalid clock range, future creation date, malformed
  schema or missing receipt is invalid. No automatic renewal or later-session inheritance.
- Before creating a marker, append a small owned block ignoring the exact basename `.delivery-live` at every
  depth to the primary's `.git/info/exclude`. Preserve every existing byte outside that block. Do not touch
  `.gitignore`, tracked files, Git config, refs or index. Refuse symlinked/redirected exclude storage. Verify effective
  ignoring and that the path is untracked before creation; a higher-precedence negation or tracked marker refuses
  activation, rather than rewriting the repository to make it work.
- The ignore rule intentionally remains after `off`/expiry, preventing accidental publication of a later stray
  marker. It grants no live authority. Creation/removal of the marker, the receipt and this local exclude block
  are the only metadata exceptions to the live task's no-Git-state-mutation rule; refs/index/history stay untouched.
- Use exclusive creation and restrictive permissions, per-repository locking, atomic receipt updates and
  compare-before-unlink identity checks. Partial failures invalidate authority and report recoverable local state;
  never overwrite an arbitrary marker. Protect concurrent `on`, `off` and cleanup from deleting a renewed marker.
- `off` revokes the exact verified registration and removes only its owned regular marker/receipt, never app files.
  It is idempotent when already absent. Unknown/malformed/symlinked markers are not followed or deleted blindly;
  report the reason and require person intervention. Status shows active/expired/other-session/unexplained/missing
  states with owner, scope and timestamps, never marker contents or session secrets.
- Expiry revokes permission immediately on every eligibility check, even if a stale file remains. Physical removal
  is lazy at the next mutating live operation or `cleanup --apply`; read-only status reports expired state. There
  is no exact-time background deletion promise. Agents stop live edits at expiry and use normal flow unless the
  person explicitly renews with a new authorization.

## Outcome 2: cleanup revokes markers without touching live source

Extend `scripts/repository-cleanup.mjs`, its reporting helpers and `docs/delivery-cleanup.md`:

- Add a local live-marker phase before primary-checkout advancement, independent of GitHub/network availability.
  Enumerate only registered paths under the verified primary checkout; do not crawl unrelated drives, linked
  worktrees or nested repositories. Status may flag unregistered marker files but never adopt them.
- Ordinary `delivery cleanup` previews marker revocation/removal without changing disk. `cleanup --apply` revokes
  and removes all verified registered markers in that repository, including unexpired ones; list each action.
  `cleanup --path <worktree>` leaves the primary's markers out of scope, like other repository-wide phases.
- Immediately invalidate a revoked authorization even when marker deletion fails; retain a recovery receipt and
  report the failure for retry. Never delete sources or discard dirty work. Recheck identity under the same lock.
- Any active, expired, unexplained or failed-removal marker encountered in the primary blocks its fast-forward
  for that cleanup run, even if cleanup has just removed it. Live-folder work must not be overwritten as a side
  effect of revocation; keep existing dirty/unpublished/operation protections. No reset, stash or branch switching.
- Add `live-marker` items and a `live` phase to the existing version-1 extensible report; retain all existing keys,
  counts and exit meanings. Add no new required summary keys: actions are counted in existing generic kept/error
  totals and detailed items. Teach the pending journal's kind-to-phase mapping about these records, including
  deferred/out-of-scope and failed phases, so failed revocations remain visible and retryable. Update schema docs
  and focused consumers/tests if they assume a closed item-kind enumeration.

## Outcome 3: committed markers cannot pass delivery

Add a shared reserved-marker path predicate and a check module, proposed `scripts/live-marker-check.mjs`,
called by `scripts/delivery-check.mjs` with a dedicated `live-marker-committed` reason/repair action.

- Refuse a `.delivery-live` path component at any depth (case-insensitive for cross-platform safety), including
  renamed, binary and symlink entries. Do not read or print marker content; only bounded paths/commit identities.
- Inspect the immutable PR head tree and commits introduced by the PR, so adding a marker and deleting it in a
  later commit does not evade the check. Exclude inherited base history: a deletion-only remediation of a marker
  already in the base is allowed once the proposed head is clean. Incomplete/truncated API trees, missing commits
  or failed reads block, never silently certify absence. Use existing reader/credential boundaries; no new grants.
- Run the check for open drafts as well as ready PRs, before the draft waiting shortcut, so a committed marker
  produces an actual failure rather than a green waiting notice. Closed-PR behavior remains unchanged. Preserve
  exact-head/body snapshot coherency and superseded-event handling.
- Reuse the local predicate in `scripts/check-delivery-body.mjs` publication preflight (local and remote forms)
  to refuse staged/tracked reserved marker paths without requiring a valid marker or enabling live mode.
  Document explicit removal from publication/history as the repair;
  never auto-reset, rewrite or publish a live folder. Existing attribution, instruction and PR-body rules still run.

## Outcome 4: one short skill section and consistent guidance

Add one short **Live folders** section before Start in `skills/change-delivery/SKILL.md`, with minimal precedence
wording: eligibility comes from the explicit current person request plus verified session-bound unexpired marker;
inside that folder the normal delivery steps do not apply; outside they do. State the Git/server/scope limits and
live-folder reporting requirement. Keep all other skill text unchanged and keep repository delivery rules void.

`templates/AGENTS.md` only points to the skill's live-folder eligibility section; do not restate a separate rule.
Update `README.md` and add `docs/delivery-live.md` for command syntax, caller-side session export, schema/lifetime,
ignore behavior, revocation/recovery, cleanup interaction and coordinator brief examples. Explain that a task brief
must say **live**, name the folder and carry any exclusions/server limits. No XR Build detection or per-repository
opt-in file is added. Do not edit installed skills or another repository during implementation.

## Targeted proof after approval

All new fixtures, isolated homes, Git repositories, test output and logs belong under ignored `.artifacts/`.
Use local bare origins and injectable clocks/session values; never create a live marker in a production checkout,
change real Git excludes/settings, exercise cleanup against the real home, or touch the owner's running panel.

Proposed focused files:

- `test/live-folders.test.ts`: explicit activation/receipt and session lifecycle, finite duration parsing, expiry,
  later-session refusal, unexplained/copied markers, tracked markers, effective ignore/negation, byte preservation,
  interrupted/concurrent creation/revocation, permissions, canonical containment, linked/nested repositories,
  root rejection, Windows sibling/case/junction behavior, and preservation of source/index/refs/unrelated dirty data.
- `test/live-folders-cli.test.ts`: on/off/status, actual Git primary identity, argument/error/JSON behavior,
  caller-side export (no parent mutation), secret-redacted status and cleanup preview/apply/path-scope integration.
- `test/live-marker-check.test.ts`: head-tree and introduced-commit enforcement (including add-then-delete),
  inherited-base remediation, renamed/binary/symlink/case variants, failed/truncated reads, open-draft failure,
  exact-head drift/supersession, and normal marker-free delivery. Test local preflight with the same predicate.
- Extend `test/repository-cleanup.test.ts` and `test/cleanup-pending.test.ts` for local revocation without network,
  preview and --path preservation, active-marker fast-forward veto, recovery receipts, failures and report contracts.
- `test/live-app-exemption.test.ts` (guidance contracts only): general live-folder rules, explicit coordinator brief,
  no XR Build dependency, session/expiry/containment, report requirements and a short skill section. Extend
  `test/repository-instructions.test.ts` to retain unchanged-template and no repository-defined exception invariants.
- Extend `test/delivery-status-reasons.test.ts` for the committed-marker repair and `test/check-delivery-body.test.ts`
  for local/remote marker preflight. These tests prove policy/check behavior, not a universal filesystem sandbox
  for arbitrary agent tools.

Run only the touched groups, not the full suite, for example:

```bash
npx vitest run test/live-folders.test.ts test/live-folders-cli.test.ts
npx vitest run test/live-marker-check.test.ts test/repository-cleanup.test.ts test/cleanup-pending.test.ts
npx vitest run test/live-app-exemption.test.ts test/repository-instructions.test.ts test/delivery-status-reasons.test.ts test/check-delivery-body.test.ts
```

Also run `git diff --check` and `delivery check-body --body-file .artifacts/pr-body.md`; before the last outcome
tick use `--final` with Acceptance.
Implement the four outcomes in order, committing/pushing/ticking each as it lands after approval. Keep this revision's
outcomes unchecked. Read default-head health once before final publication, report immediately without waiting for
CI, and never mark ready or merge. This revision must stop for approval before any implementation.
