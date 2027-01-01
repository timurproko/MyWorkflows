# Delivery status: waiting, superseded events and repair

The shared **Promote or finalize the delivery** job writes one line per PR to its summary:

- **Waiting**: expected unfinished draft work. Green notice, no error annotation and no promotion, push, archive
  or body edit. Examples: `PR stays draft: 3 of 6 outcomes are open (Implementation).` and
  `PR stays draft: planning files are still missing: openspec/changes/example/design.md. Complete and stage the plan, then run delivery check-body. No promotion or writes.`
- **Repair**: an invalid input or operational refusal. Red, with its reason, a one-line fix and sanitized diagnostic
  detail. Unknown reasons fail closed; an arbitrary `skipped` or `blocked` disposition is not enough for green.

## Waiting reasons (green)

| Reason | Summary / evidence required |
| --- | --- |
| `draft`, `draft-implementation-progress-incomplete` | N of M Implementation outcomes remain open. |
| `batch-accumulating` | An opted-in small-change draft is accumulating, even if all outcomes are checked. The bot takes no action until the maintainer requests a seal and Acceptance is added. |
| `draft-tasks-incomplete` | N of M OpenSpec tasks remain open. If PR outcomes are all checked, the summary identifies that mismatch rather than claiming no open work. |
| `draft-artifacts-incomplete` | A structured list names missing required planning files: metadata, proposal, design, tasks or required deltas. A draft with all PR outcomes checked still waits without promotion. |
| `closed`, `unassociated`, `legacy-version-1`, `legacy-version-2` | Not a delivery candidate; nothing to promote or finalize. |
| `draft-ineligible-identity` (fork or non-target) | Outside App promotion; nothing changed. |
| `draft-head-changed`, `draft-changed-before-ready`, `draft-target-changed` | Draft snapshot changed; no stale write. |
| `head-changed-before-inspection` | Ready candidate changed before Git inspection; a fresh same-PR/ref/repository read proves a different full head SHA. Without that proof the original failure stays red. |
| `target-changed-before-push`, `head-changed-before-push`, `body-changed-before-update`, `head-changed-before-body-update` | Reconciliation snapshot changed; no stale write. |

Counted waiting requires valid structured counts. Missing-file waiting requires a bounded, coherent list of known
planning paths from repository-local spec-driven inspection. A bare `artifacts-incomplete` code without that evidence,
unsupported schema/home, malformed content, missing association and strict-validation failure are **not** waiting.

## Publication and promotion use the archive's artifact contract

Create a change with `delivery openspec new change <change-id>` and retain `.openspec.yaml`. Complete proposal,
design, tasks and required deltas before the first plan push. Design is mandatory for shared delivery even if upstream
calls it conditional. Deltas may be omitted only if the pinned tool explicitly reports specs skipped.

Stage the complete change directory, including dotfiles, then run `delivery check-body`. Untracked authoring is
supported, but ignored required files and partially staged plans are rejected with named paths. Strict validation
and upstream file-existence status alone do not guarantee this delivery contract.

The same mandatory-file list is used by promotion/finalization and local/remote archive verification. The archive
still requires `.openspec.yaml`, `proposal.md`, `design.md`, `tasks.md` and `acceptance.md`. Missing ready artifacts
remain red; CI never fabricates metadata to make a plan pass. Restoring a missing archive input needs trusted
refinalization, not a forged acceptance record.

## Exact-head required checking

**Delivery check** runs **after** finalization. Its explicit status-function guard still runs it when finalization
fails or is intentionally skipped (for example Dependabot); failed dependencies cannot silently skip the merge gate.
The default-target conditions and required check name remain. Open drafts also check reserved live markers and
changed [repository policy and skill references](delivery-repo-rules.md). Invalid inputs stay red; an ordinary clean
draft waits successfully without deliverability certification. An opted-in accumulating batch waits successfully
while draft, but fails with `batch-unsealed` if made non-draft without valid Acceptance. Check jobs retain latest-run
cancellation; the serialized publication job is not cancelled while it pushes the branch. Finalization never edits
the PR description: the check reads whether the change is finalized from the exact head's tree.

A PR edit runs the finalization job only when the edit can change what it does: a new target, a draft's body
(promotion reads its Implementation checklist) or a body that names OpenSpec before or after the edit (the link and a
linked change's sections feed finalization). A title edit, or a body edit of a ready PR that names no OpenSpec on
either side, skips that job, so **Delivery check** starts at once instead of first waiting for a runner for it. The
check itself runs on every edit: its verdict reads the title and body, and GitHub counts a skipped required check as
passed. A body edit that adds, changes or removes the OpenSpec link still runs finalization before the check, as a
push does.

The check pins one PR/head/body/target snapshot, including the validator's otherwise independent PR read, and
re-reads before returning either success or refusal:

- Same-head body/draft/target mutation or a ready head the bot has not yet finalized gets bounded settling.
  A target that moves during verification is also retried, not mistaken for an immutable missing artifact.
- If GitHub's prospective policy merge is stale, the check computes a merge tree from the verified live target
  and exact PR head. It can pass without an update to the PR branch. A conflict or invalid policy stays red.
  A temporarily missing test merge or a moving ref waits with `repository-rules-merge-pending`; after nine total
  attempts by default it fails closed. After repairing a conflict or restoring stable inputs, open the failed
  **Delivery** run for the current head in Actions and choose **Re-run failed jobs** (or `gh run rerun <run-id>
  --failed`). The read-only `delivery check-body --pr <number> --final` preflight does not republish a required check.
- Adopting callers forward `auto_merge_enabled` and `auto_merge_disabled` to the required check. The arming
  event itself or an armed state on either read refuses a policy-changing PR, including after a prior green
  result. Disarm and use the fresh disable-event result; do not rerun an old arming event to clear it.
- A trustworthy same-repository PR read with a different full head retires the **obsolete event** as `superseded`
  with `head-replaced` and a notice. This is not a deliverable pass for either head. The event head is no longer the
  mergeable PR tip; the replacement receives its own exact-head required check. No successor check is invented,
  dispatched, or certified by the old run. This terminal notice avoids a false red even when cancellation arrives late.
- Unknown/malformed replacement identity remains red. A still-current ready head without valid finalization remains
  red after bounded settling. Missing immutable archive files, invalid digests, scope/association violations and
  strict-validation errors are never waved through as races.
- The check has its own deadline: its GitHub reads stop 3.5 minutes after the step starts, inside the job's
  five-minute limit, so slow reads end in a red `archive-deadline` verdict instead of a silent job cancellation.
  Its detail names the elapsed time, the number of GitHub reads and the busiest routes. Settling starts no retry
  whose wait would end past the deadline; it keeps the last verdict. While it works, the step log prints a start
  line, a progress line with the first read after each 15 seconds, each settling retry and a closing summary.

A required-check success for a deliverable candidate still means that exact head passed all validators. A green
**draft waiting** notice never authorizes readiness or merge, and a superseded event cannot authorize its replacement.

## Repairs that remain red

| Refusal | One-line fix |
| --- | --- |
| Committed live marker | Remove `.delivery-live` from publication and introduced commits with explicit permission for any history repair. |
| Invalid repository rules or catalog | Run `delivery instructions`, then repair the named path or schema key without editing the managed template. |
| Pending prospective policy merge after retries | Rerun the failed required check on the current head once GitHub has current evidence. |
| Check deadline reached (`archive-deadline`) | Rerun the failed job. If it stops again, the progress lines in its log name the reads that are slow; fix their cause, not the deadline. |
| Auto-merge armed on a policy PR | Disarm it. Use the disable-event result and run fresh preflight before a serialized manual merge. |
| Unsealed or out-of-scope batch | Keep accumulating work draft until the person says seal. Move policy, instruction or active OpenSpec changes into a separate PR. |
| Missing/unpublished planning files | Restore the named files, stage the entire change directory including metadata, and run `delivery check-body`. |
| Missing ready archive artifact | Restore the named artifact and rerun trusted finalization; do not remove the archive guard. |
| Body or Automation layout/JSON | Repair the shared body format and run `delivery check-body`. |
| Missing/multiple/mismatched association or unrelated OpenSpec paths | Link exactly the carried change and split/remove unrelated deliveries. |
| Pinned OpenSpec diagnostic | Fix that diagnostic and rerun `delivery openspec validate <change> --type change --strict --no-interactive`. |
| Real merge conflict | Resolve the conflict and push; no provenance-only refresh or settings change. |
| Open tasks/outcomes on a ready PR | Finish the actual work or return unfinished work to draft; do not blindly tick boxes. |
| Manifest/digest/spec-base drift | Repair the named input and rerun trusted finalization. |
| Unknown identity/API/tooling failure | Restore trustworthy evidence/access and rerun; no fallback credential or green default. |

Finalizer, required-check and refresh reporting retain safe diagnostic detail and one-line repairs. Refresh continues
independent candidates after a candidate failure and still aborts on rejected credentials/read authorization. Its
existing blocked/deferred behavior is unchanged; missing/invalid ready deliveries remain blocked by the required gate.

## Evidence and regression coverage

[The 40-run audit](plans/delivery-spec-false-reds.md) classifies every observed failure. In particular xrbuild run
46731653400 was not an archive race: its finalized tree lacked metadata, which an author commit subsequently added.
GitHub's historical run metadata records that run's `head_sha` as the same `98e1825a...` expected by its check, not
a replacement PR tip; retiring an obsolete event does not publish a result for the new head. Nine direct
`delivery-artifact-missing` check heads in the sample had the same metadata defect. Publication/promotion now
catch it before readiness instead of producing an archive that the strict gate refuses.

The first classification in `docs/plans/delivery-draft-not-failure.md` is amended by this follow-up: structured absent
draft planning files are waiting, not repair. `scripts/delivery-status.mjs` holds the explicit code-to-action policy.
Reason-table tests cover both classifications and the fail-closed fallback; pinned-tool, publication, check, workflow
and refresh tests cover real paths, race controls, summary/CLI output and no-mutation refusals.

## Consumer rollout

Callers using `delivery.yml@main` with tooling defaulting to `main` receive the shared logic on their next forwarded
Delivery event. Repositories adopting policy must first forward the auto-merge events from the updated caller.
Historical reds are not recoloured, idle consumers wait, and an existing genuinely incomplete consumer plan still
needs its author's repair. Pinned consumers align the reusable-workflow reference and matching `tools_ref` together. Shared and
regenerated OpenSpec guidance reaches machines through `delivery update` or normal managed refresh. No protection,
permission, required-check-name, label or test-trigger migration is needed.
