## Proposal

Give every Debug Test window one layout with one status line, a result screen after a run ends, and one row of dots for the whole test.

## Implementation

- [x] Every test window shows the test name, step title, step count with whole-test dots and one status line
- [x] Problems show what broke on the status line and what to do in a warning block
- [x] A run that ends by itself keeps its window with the outcome, the reason and a Close button
- [x] Every Debug test reports its substeps as one row for the whole test

## Acceptance

- Every test window shows one status line under the step count and whole-test dots
- A problem shows what broke on the status line and what to do in a warning block
- A run that ends by itself keeps a result screen with the outcome and a Close button
- Every Debug test reports its substeps as one row for the whole test

## Automation

<details>
<summary>Used by CI to link this PR to its OpenSpec change</summary>

```openspec-implementation
{
  "version": 3,
  "change": "consistent-debug-test-windows"
}
```

</details>


## Why

Test windows showed two competing secondary titles and differed from test to test\. They now share one layout with one status line that says what is happening or what broke\.

## What changed

- Each window shows the test name, the step as its title, the step count with one row of dots for the whole test, and one regular\-weight status line that updates as the run moves\.
- Problems show what broke on the status line and what to do in a warning block; waits show a countdown or Nothing to do\.
- A run that ends by itself keeps a result screen with the outcome, what broke and Close\.
- Answers and the Other field are 44px; every row scales with the window's resize handle\.
- Every Debug test now reports its steps as one row of dots for the whole test\.

## Before and after

**Before:** A window showed a bold second title, a Running pill and per\-step dots only for some tests, and a failed run closed with no reason\.

**After:** Each sampled window has one status line at 18\.4px regular, whole\-test dots, 44px answers, and a Close result screen after a run ends\.

### A question step at the default size

<table><tr><th>Before</th><th>After</th></tr><tr><td width="50%">

<a href="https://github.com/user-attachments/assets/b4c60a8f-d090-49de-aff3-38475cec9ac6"><img src="https://github.com/user-attachments/assets/b4c60a8f-d090-49de-aff3-38475cec9ac6" alt="Question window with Step 1 of 1 and no dots" width="320"></a>

</td><td width="50%">

<a href="https://github.com/user-attachments/assets/215d26e7-12b5-4b6a-9e13-8333faf0d52a"><img src="https://github.com/user-attachments/assets/215d26e7-12b5-4b6a-9e13-8333faf0d52a" alt="Question window with 2 of 3, 12 dots, status line as the question and 44px answers" width="320"></a>

<a href="https://github.com/user-attachments/assets/d02d05fb-e104-4306-b64f-6c94ae1a2c09"><img src="https://github.com/user-attachments/assets/d02d05fb-e104-4306-b64f-6c94ae1a2c09" alt="Approved prototype page for comparison" width="320"></a>

</td></tr></table>

### The same question scaled up with the resize handle

<table><tr><th>Before</th><th>After</th></tr><tr><td width="50%">

<a href="https://github.com/user-attachments/assets/9e9bc224-03ca-4c65-8c58-9ccdd7c2f396"><img src="https://github.com/user-attachments/assets/9e9bc224-03ca-4c65-8c58-9ccdd7c2f396" alt="Scaled question window" width="320"></a>

</td><td width="50%">

<a href="https://github.com/user-attachments/assets/253662d4-ee7d-4c28-8e44-6ded12d30d1b"><img src="https://github.com/user-attachments/assets/253662d4-ee7d-4c28-8e44-6ded12d30d1b" alt="Scaled question window where every row grew in proportion" width="320"></a>

</td></tr></table>

### A timed wait

<table><tr><th>Before</th><th>After</th></tr><tr><td width="50%">

<a href="https://github.com/user-attachments/assets/02ea9c67-d5fe-4134-99a2-00de27309e8b"><img src="https://github.com/user-attachments/assets/02ea9c67-d5fe-4134-99a2-00de27309e8b" alt="Wait with bold title, Step 1 of 3 and at most label" width="320"></a>

</td><td width="50%">

<a href="https://github.com/user-attachments/assets/b6546b84-2cfe-4e2b-b704-e14ab8b04ab7"><img src="https://github.com/user-attachments/assets/b6546b84-2cfe-4e2b-b704-e14ab8b04ab7" alt="Wait with whole-test dots, status line, Nothing to do spinner and a large countdown with no label" width="320"></a>

</td></tr></table>

### A run that ended by itself

<table><tr><th>Before</th><th>After</th></tr><tr><td width="50%">

<a href="https://github.com/user-attachments/assets/aebe946c-56ca-448f-be2b-aa35b7b21505"><img src="https://github.com/user-attachments/assets/aebe946c-56ca-448f-be2b-aa35b7b21505" alt="Failed run showing only See the log for details" width="320"></a>

</td><td width="50%">

<a href="https://github.com/user-attachments/assets/38dce288-5adb-422a-b2b0-8aa6bf26768c"><img src="https://github.com/user-attachments/assets/38dce288-5adb-422a-b2b0-8aa6bf26768c" alt="Result screen with outcome badge, the reason in a red warning block and Close" width="320"></a>

</td></tr></table>

## Checked

- [x] CI on the pull request at the final head: CI required, Control\-panel tests, Node tests, Name guard, leak gates and delivery checks all passed
- [x] Browser tests in Chrome: dialog samples, layout, Other answer, resize, gallery pages: passed locally and in CI

<details>
<summary>How it was checked</summary>

pnpm exec tsc for the panel, gallery and checkjs projects: no errors

node \-\-test on the window, layout, Other\-answer, resize, gallery and countdown browser tests with Chrome: pass

CI at the final head: all checks green

</details>

### Risk

Risk above low: Blast radius, medium — Every Debug Test window and every check's substeps report change; Behavior, medium — New status words, result screen and whole\-test dot counts; Evidence, medium — Headset runs not tried; gallery samples and browser tests only

<details>
<summary>Full risk assessment</summary>

| Dimension | Level | Why |
| --- | --- | --- |
| Blast radius | medium | Every Debug Test window and every check's substeps report change |
| Behavior | medium | New status words, result screen and whole\-test dot counts |
| Undo | low | Plain revert; no saved data format changes |
| Evidence | medium | Headset runs not tried; gallery samples and browser tests only |
| Sensitivity | low | No secrets, accounts or data touched |
| Novelty | low | Built from existing design\-system parts |
| Dependencies | low | No dependency changes |

</details>

<details>
<summary>Not done</summary>

Differences from the prototype: no Preparing screens \(preparation moved to Prerequisites before Play, so the plan's preparation kinds do not exist\), no page header strip \(out of scope\), and a resize handle at the window's bottom right\.

Questions with answers other than Yes or No are not yet reworded in the engine \(26 questions\)\.

The package build reason from the other open change is not in the warning block yet\.

The WebXR Hands browser step still shares App launch's step id; failing runs still show Measurements recorded; Quest connection Wi\-Fi copy still conflicts\.

</details>