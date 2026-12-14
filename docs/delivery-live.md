# Live folders

The shared [change-delivery skill](../skills/change-delivery/SKILL.md#live-folders), not consumer repository
prose, defines the exemption. This document describes the local commands. No XR Build detection, app manifest,
consumer configuration, agent PID or session token is involved.

## Request once; let explicitly briefed workers reuse it

The person or coordinator explicitly requests live work in one folder of the primary checkout. An agent may
run `delivery live on` only on that request, never just because a marker exists or normal delivery is inconvenient.
Each worker's brief must say **live**, name the exact folder and carry any exclusions or server restrictions.
For example:

> Work live in `apps/example` in the primary checkout at the supplied absolute repository path. The coordinator
> has enabled that folder. Edit only this subtree; do not write its runtime/library copies or restart the existing
> server. Run only the app's safe targeted tests/build, leave changes uncommitted and report the live folder.

Those exclusions are task constraints, not special rules built into the general mechanism. The same request may
serve several fresh workers in sequence or parallel until expiry or revocation; they inspect status rather than
re-enable it. The marker alone does not grant another worker permission without an explicit live-folder brief.
Live mode does not coordinate concurrent edits: workers still need separate file ownership and must preserve
one another's changes. Outside the folder use a separate normal-flow task, not a mixed live/PR delivery.

## Commands

Run in the primary checkout; relative folders resolve from the current directory:

```bash
delivery live on apps/example
delivery live on apps/example --for 30m
delivery live status apps/example --json
delivery live status
delivery live off apps/example
```

All commands support `--json`. Success prints one version-1 object with `repository` and `folders`; each folder
has `folder`, `state`, `owner`, `createdAt` and `expiresAt`. Text mode quotes paths/owner names. Invalid arguments
or unsafe/failed operations exit 2; JSON errors are one `{version:1,ok:false,error}` object. Status does not renew
or remove files and can report `active`, `expired`, `revoked`, `missing`, `off` or `unexplained`.

Default lifetime is **8 hours**; `--for` accepts positive whole `m` or `h` values up to **24 hours**. `on` refuses
an existing/overlapping authorization rather than silently extending it. A new explicit request can first use
`off`, then `on`. Clock reversal/future-created state is unexplained, not active.

Expiry ends live permission immediately whenever status/eligibility is checked. Physical removal is lazy: a
later mutating live operation removes expired owned registrations, or cleanup apply removes them. There is no
background daemon or exact-time deletion promise. Stop live edits when status is no longer active; obtain a new
person request or return to normal delivery. `off` is idempotent when already absent, and revokes before deleting
so failed deletion cannot leave a valid authorization behind. If the owner already deleted the scope or an
ancestor, off/expiry cleanup retires only its owned receipt after verifying absence through safe ancestors; it
never recreates folders or treats a redirect, non-directory or ambiguous read error as absence. A later unrelated
activation can reclaim that absent scope without waiting for expiry.

## Local storage and containment

- `.delivery-live` is an exclusively created regular JSON file in the selected folder. Schema v1 records a random
  request ID, canonical repository/common directory and folder, Git-directory filesystem identity, configured person
  identity/host, creation time and absolute UTC expiry. Owner text is an audit record, not remote authentication.
- A matching receipt lives under the primary's own `.git/delivery-live/state.json`; copied/hand-written markers
  do not qualify. Only regular, bounded, non-hardlinked metadata files are accepted. Root folders, linked worktrees,
  nested repositories, traversal and redirected directories/metadata are refused. Folder validation uses native
  canonical paths and path components, including Windows case handling, not a string-prefix test.
- `on` appends an owned `.delivery-live` ignore block to `.git/info/exclude`, preserving existing bytes. It never
  edits `.gitignore`, Git config, refs, index or source. It verifies effective ignoring; a higher-precedence negation
  refuses activation rather than rewriting the repository. Tracked/staged markers cannot enable valid live state.
- The ignore block intentionally remains after revocation/expiry: it prevents accidental publication and grants
  no authority. Only the marker, receipt, lock/atomic temporary metadata and local ignore block are written by the
  live lifecycle. Permissions request owner-only access where the platform supports Unix-style modes; Windows
  inherits local ACLs. The mechanism is not a security boundary against a hostile same-user process.
- Mutations use one primary-local lock; a stale lock needs a person, not age-based stealing. Writes are atomic or
  exclusive, and removal rechecks the exact marker content/identity. Unexplained/replaced/redirected markers are
  reported, not overwritten, followed or deleted. Failed revocations retain a revoked recovery receipt for retry.

Agents must still recheck scope before every edit/command, including new files' existing ancestors and command
output paths. This tool is not a filesystem sandbox for arbitrary agent tools. No Git staging/commits/pushes,
resets/stashes/checkouts or equivalent mutations are allowed in live work. No existing server/panel restart
without separate explicit permission. Report **live**, the exact folder, changed files, behavior, targeted
commands/results, uncommitted state and known gaps; do not create a PR or checkpoint commit for live edits.

## Cleanup and publication

`delivery cleanup` previews revocation; `--apply` revokes/removes all verified registered markers in that
repository, including unexpired ones, never source. `--path <worktree>` leaves primary live state out of scope.
Unknown markers (including empty directory-shaped markers inside ignored parents) and failed removals are
listed with reasons. Local discovery examines directory names without following links, entering nested Git
repositories, or reading marker-directory contents. It is bounded at 100,000 directories and 1,000,000 entries;
unreadable or over-limit discovery refuses primary advancement rather than certifying absence. The `live` phase
and extensible `live-marker` items retain the existing cleanup JSON version/keys and pending-journal retry rules. A marker encountered in a cleanup
run vetoes primary fast-forward even after removal; advancement also holds the activation lock across a fresh
scan and the Git operation. See [cleanup details](delivery-cleanup.md).

The **Delivery check** rejects `.delivery-live` path components at any depth/case, including binary files,
symlinks, directory entries and markers added then deleted in introduced PR commits. It reads pinned tree/history
metadata, never marker blobs. A marker inherited in the base may be removed by a clean remediation without
retroactively scanning inherited history; new/modified marker content in introduced history still fails. Open
drafts are checked too: marker-free drafts wait successfully without deliverability certification. Incomplete
or truncated tree/history evidence blocks; the bound is 1,000 introduced commits and 100,000 tree entries.
No new credentials or repository grants are required, and unknown access never certifies absence.

`delivery check-body` also refuses reserved paths in the local index; its remote form checks immutable head and
introduced history. A local index check is not a certificate for unpushed commit history: run the remote check
for that snapshot. A committed marker is repaired by removing it from publication/history with the person's
explicit permission for any history rewrite, never by publishing live source or weakening the check.
