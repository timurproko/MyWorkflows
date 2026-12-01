# Pinned OpenSpec validation before publication

## Proposal and boundary

Make local delivery checks reject the same OpenSpec mistakes as CI using the single `package.json` pin (currently 2.1.1). Never update the global installation. This repository has no OpenSpec root, so this plan and its draft PR have no Automation block. Implementation waits for approval; no consumer edits, readiness or merge are authorized.

## Implementation outcomes

1. **Pinned local validation and single-change scope (implemented).** Extend `delivery check-body`, for plans and `--final`, with pinned `validate <change> --type change --strict --no-interactive`. Share validation/scope logic with promotion/finalization and retain the actual validator diagnostic instead of only `draft-openspec-operation`. Count changes carried by base/head paths, including renames, not unrelated active changes inherited from base. Reject multiple changes and missing/mismatched association consistently. Body-file checks inspect the local plan, including new files; `--pr` validates that PR's head, not an unrelated checkout. Preserve plain deliveries and finalized verification. Focused regressions prove pin selection, old-validator-compatible overlong MODIFIED text failing locally, and two-change rejection without false positives for inherited changes.
2. **Read-only global-version warning (implemented).** At CLI startup, boundedly probe PATH's `openspec --version`; emit one stderr line on mismatch naming both versions and `delivery openspec`. Missing/unprobeable commands must not break delivery; preserve stdout/exit contracts and lightweight guard/non-blocking bootstrap behavior. Cover mismatch, matching, absent and failed probes.
3. **Pinned worker instructions that refresh.** Update the delivery skill, README and relevant docs/examples: prohibit global validation, use `delivery openspec` for validation/status, require `delivery check-body` before plan publication/final completion, and explain one change per linked PR and introduction limits. Normalize upstream-generated skills and revise cache invalidation so existing 2.1.1 installations receive corrected wording without a pin bump. Cover generation, unchanged-pin refresh and installation propagation. Publish rollout and consumer-audit findings without editing consumers.

## Findings informing implementation

- `check-delivery-body.mjs` currently validates only body/progress. Finalization already runs pinned strict validation; `openspec-archive-staging.mjs` discards its diagnostic. The shared action reads the manifest pin.
- 2.1.1 warns for ADDED introductions over 500 characters; MODIFIED introductions warn when over 500 **and longer than the current introduction**. Strict mode fails warnings. Move examples into scenarios or split behaviors; inherited long text is not unconditionally rejected.
- Other observed pinned checks: MODIFIED blocks dropping existing scenarios, missing WHEN/GIVEN or THEN, empty scenarios, ignored/orphaned requirements, unapplied prose, malformed headings and unpaired renames. Compare against 1.14.1 using disposable fixtures before claiming which are newly stricter; unused constants are not evidence.
- Skills are user-level links into `~/.workflow`, not repository copies. Managed refresh occurs hourly or on `delivery update`; bootstrap/install generate and link OpenSpec skills. Real directories are skipped for owner reconciliation. Unchanged-pin generated caches need explicit refresh. Moving-main workflow consumers receive logic on their next event; pinned callers align workflow/tooling refs separately.
- Read-only audit of a1, herdr-app and xrbuild: their inspected AGENTS/CLAUDE files prescribe no bare validation/status. **Consumer follow-up:** `a1/docs/validation.md:34` recommends `npx openspec validate`; replace it separately. `herdr-app/docs/TESTING.md:2027` already uses the wrapper; inspected herdr-app/xrbuild validation and CI docs yielded no other bare commands. Search is index-limited, not exhaustive; expand this bounded audit during implementation.

## Targeted validation and handoff

Run relevant body-check, version, skill-generation, install/bootstrap and touched finalization tests only; no full suite. Keep comparison fixtures/scratch in the crew task folder. Fail closed on missing required snapshot/tool evidence without modifying specs or archiving plans. Push normally and report immediately without waiting for CI. Planning validation covers body format and whitespace only; behavior tests follow approval.
