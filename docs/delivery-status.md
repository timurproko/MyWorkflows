# Delivery status: waiting versus repair

The shared **Promote or finalize the delivery** job (`finalize` in `.github/workflows/delivery.yml`, run by
`scripts/publish-openspec-finalization.mjs`) writes one line per pull request to the job summary. Its exit status
now distinguishes two kinds of "PR stays draft":

- **Waiting**: expected, nothing to repair. The job succeeds (green) with a plain notice and no `::error`
  annotation. Example: `PR stays draft: 3 of 6 outcomes are open (Implementation).`
- **Repair**: a worker or the person must fix something. The job fails (red) with one line naming the reason
  code and what to do, plus sanitized diagnostic detail where available. Example:
  `PR stays draft (draft-delivery-target-stale): Reconcile the unfinished delivery with the current default branch and rerun delivery; never refresh a clean ready head just for provenance.`

Only the colour of the check changes. Every guard still applies: a waiting pull request is never promoted, marked
ready, pushed to or edited. The required **Delivery check**, ready-PR finalization and merge gating are unchanged.

## Waiting reasons (green)

| Reason | Summary |
| --- | --- |
| `draft`, `draft-implementation-progress-incomplete` | `PR stays draft: N of M outcomes are open (Implementation).` |
| `draft-tasks-incomplete` | `PR stays draft: N of M outcomes are open (OpenSpec tasks).` When every PR Implementation box is ticked but tasks.md is not, the line adds that the PR outcomes are all checked and the OpenSpec tasks remain open. |
| `closed`, `unassociated`, `legacy-version-1`, `legacy-version-2` | Not a delivery candidate; nothing to promote or finalize. |
| `draft-ineligible-identity` (fork or non-target) | Outside App promotion; nothing changed. |
| `draft-head-changed`, `draft-changed-before-ready`, `draft-target-changed`, and the ready-side `*-changed-before-*` snapshot races | Snapshot changed during inspection; no stale write; the next delivery event retries. |

Counted waiting needs structured open/total counts from the parser. Without valid counts the result is not
treated as waiting.

## Repair reasons (red)

Everything else fails, including any reason not listed here: an unknown reason never turns green. Typical repairs:

- Body format (Implementation, Acceptance, layout, malformed Automation JSON): fix the body and run
  `delivery check-body`. Malformed metadata used to be a silent skip; it now fails.
- Association (`missing-implementation-association`, change count/paths): link exactly one OpenSpec change.
- `draft-delivery-target-stale`: reconcile the unfinished branch with the current default branch.
- Artifacts (`delivery-artifact-missing`, deltas, specs, tasks.md format) and OpenSpec validation
  (`draft-openspec-operation`, `draft-openspec-version`): restore the artifact or fix the reported diagnostic and
  rerun `delivery openspec validate <change> --type change --strict --no-interactive`.
- Archive, integrity, manifest and drift codes: repair the named input and rerun trusted finalization.
- Operational codes (GitHub API, App credentials, Git, identity): restore access or the trusted identity and rerun.

`scripts/delivery-status.mjs` holds the complete code-to-action table; `docs/plans/delivery-draft-not-failure.md`
holds the approved classification. `test/delivery-status-reasons.test.ts` asserts every reason's exit status,
annotation and summary text and fails if the plan names a reason the tests do not cover.

A thrown failure on a ready pull request (for example `tasks-incomplete` during finalization) always fails; the
waiting rules apply only to drafts that correctly stay drafts.

## Consumer rollout

Callers that use `timurproko/MyWorkflows/.github/workflows/delivery.yml@main` with `tools_ref` omitted or `main`
(herdr-app, xrbuild, .xrbuild and crew) need no change: they get the new reporting on their next forwarded delivery
event after the merge. Earlier red runs are not recoloured. Pinned callers update the workflow reference and the
matching `tools_ref` together. The shared skill text reaches agents through `delivery update`.
