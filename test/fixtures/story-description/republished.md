## Why

Hand input counts pinches per hand identity, but the readers still clicked when a hand came back after a loss or after a seek, and merged two quick pinches into one click\.

## What changed

- A hand that returns after tracking loss no longer presses or clicks where it reappears\.
- A pinch replayed during a seek's warm\-up no longer clicks\.
- Two quick pinches between two render frames give two clicks\.

## Before and after

**Before:** A hand lost for over 400 ms and found again open produced a full press and click, a seek replayed an old pinch when the first reader frame was the first visible frame, and two quick pinches gave one click\.

**After:** Each of those cases now behaves as the hand did: no ghost click after loss or seek, and one click per quick pinch\.

This changes how pinch counts are read by the hand readers; nothing on screen is drawn differently, so there is no picture\.

## Checked

- [x] Seven reported cases plus one new control, run against main and against the fix: Four of eight fail on main and all eight pass with the fix, ten runs in a row
- [x] Full runtime test suite and type check: 443 pass, 1 skipped, 0 fail; tsc passes

<details>
<summary>How it was checked</summary>

node tools\/test\-runner\/run\.mjs \-\-exec \-\- tsx \-\-test test\/hand\-pinch\-counts\.test\.ts in packages\/runtime

pnpm check:types

</details>

## Proposal

A hand that returns after a loss with the same identity, or a pinch replayed after a seek, no longer presses and clicks, and two quick pinches between two render frames give two clicks\. Readers of the pinch and grab counts now start from the hand's counts when they first see it and press once per completed pinch\.

## Implementation

\- \[x\] An edge cursor's first read starts from the hand's current counts, so earlier pinches and grabs are history and a held pinch still counts as a start\.

\- \[x\] The Interactor and the pointer press once for each pinch that opened and closed between their frames, and drop a pinch they could not press for\.

\- \[x\] The hand\-input spec gains the requirement through the OpenSpec change count\-each\-pinch\-once, with tests for each case\.

## Acceptance

\- A hand lost past the tracking grace period that returns with the same identity and an open hand presses and clicks nothing\.

\- A pinch reconstructed in a seek's warm\-up window is not replayed as a click, even when the first reader frame is the first visible frame\.

\- Two quick pinches between two render frames give the Interactor two target starts and ends, and the pointer two presses with two clicks\.

\- A pinch made away from every control is not replayed when the hand later moves over one\.

## Automation

&lt;details&gt;

&lt;summary&gt;Used by CI to link this PR to its OpenSpec change&lt;\/summary&gt;

\`\`\`openspec\-implementation

\{

"version": 3,

"change": "count\-each\-pinch\-once",

"archive": "openspec\/changes\/archive\/2026\-12\-18\-count\-each\-pinch\-once\/"

\}

\`\`\`

&lt;\/details&gt;

### Risk

Risk above low: Blast radius, medium — Both hand readers change how they read pinch counts; Evidence, medium — Driven end to end by tests with the real readers, no headset run

<details>
<summary>Full risk assessment</summary>

| Dimension | Level | Why |
| --- | --- | --- |
| Blast radius | medium | Both hand readers change how they read pinch counts |
| Behavior | low | Fixes ghost and lost clicks; one\-change\-per\-frame behavior is unchanged |
| Undo | low | Revert the commit |
| Evidence | medium | Driven end to end by tests with the real readers, no headset run |
| Sensitivity | low | No data, keys or settings touched |
| Novelty | low | Edits the existing edge cursor and its two readers |
| Dependencies | low | No dependencies added |

</details>

<details>
<summary>Not done</summary>

CI: one control\-panel browser test file \(design\-gallery\-browser\.test\.ts\) failed in three attempts at this head with different timing errors, unrelated to the changed files; the identical code passed that job at the previous head and main passes it\.

</details>