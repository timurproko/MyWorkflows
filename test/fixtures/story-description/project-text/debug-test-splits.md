## Proposal

Each Debug Test over five minutes is split into tests that run some of its steps, so the person at the headset or the cameras waits at most five minutes from Play; the camera tests ask before they close a running app.

## Implementation

- [x] A split test runs only its own steps of its family, and Quest connection is a Cable test and a Wi-Fi test
- [x] Play on a sleeping headset ends its off-head wait a minute after adb reads the Quest asleep, at most 3 minutes
- [x] Live Pointer and Input is two tests: Live Pointer, and Realistic models with Live Input
- [x] Headset Render variants is two tests: Anti-aliasing with Render scale, and Foveation
- [x] Hand shake by speed is two tests, Sync and Smoothing, and only Smoothing needs the Smoothing layer
- [x] Turn wait is a TensorRT and a CUDA test replaying the kept Camera recording, and camera tests ask before closing an app
- [x] Tracker tuning is a fresh frames test and a sweep test per engine, each replaying the kept Camera recording

## Acceptance

- Quest connection, Play on a sleeping headset, Live Pointer and Input, Headset Render variants, Hand shake by speed and Turn wait each fit in five minutes from Play
- A split test keeps its family's id and number for its first part, and its other parts take new numbers beside it
- The Turn wait and Tracker tuning tests record nothing and list Camera recording under Prerequisites until one is kept
- Camera recording, Turn wait and Tracker tuning ask before they close an app running at Play, and No ends the test with the app open
- The Tracker tuning sweep tests stay on the over-limit list with the bench:hands option that would split them further

## Automation

<details>
<summary>Used by CI to link this PR to its OpenSpec change</summary>

```openspec-implementation
{
  "version": 3,
  "change": "split-debug-tests-under-five-minutes"
}
```

</details>


## Why

The person at the headset or the cameras should wait at most five minutes from Play\. Seven Debug Tests ran longer, so each is split into tests that run some of its steps\.

## What changed

- Quest connection, Live Pointer and Input, Headset Render variants and Hand shake by speed are each two tests under five minutes
- Play on a sleeping headset ends its off\-head wait a minute after adb reads the Quest asleep, at most three minutes
- Turn wait is a TensorRT and a CUDA test, and Tracker tuning a fresh frames and a sweep test per engine, each replaying the kept Camera recording listed under Prerequisites
- Camera recording, Turn wait and Tracker tuning ask before they close an app running at Play
- The first test of each split keeps its old id, number and saved results

## Before and after

**Before:** Seven Debug Tests took 5:18 to 90:40 from Play, and Turn wait and Tracker tuning recorded the cameras again each run\.

**After:** The tests made from them are expected at 0:40 to 5:00 from Play, except the two Tracker tuning sweep tests at 35:20, which stay on the over\-limit list\.

### Debug Tests list

<table><tr><th>Before</th><th>After</th></tr><tr><td width="50%">

<a href="https://github.com/user-attachments/assets/b1e9c97e-9984-4980-bded-6c376faa8fab"><img src="https://github.com/user-attachments/assets/b1e9c97e-9984-4980-bded-6c376faa8fab" alt="Before: Cases 27, with Quest connection by cable and Wi-Fi, Live Pointer and Input, Headset Render variants with 9 steps, Turn wait with 3, Tracker tuning with 7 and Hand shake by speed with 5" width="320"></a>

</td><td width="50%">

<a href="https://github.com/user-attachments/assets/e2ec8311-1be7-437d-97ab-c8a93541aea8"><img src="https://github.com/user-attachments/assets/e2ec8311-1be7-437d-97ab-c8a93541aea8" alt="After: Cases 35, with Quest connection by cable and over Wi-Fi, Live Pointer, Realistic models and Live Input, Headset Render Anti-aliasing and Render scale, Foveation, Turn wait on TensorRT and on CUDA, four Tracker tuning tests and Hand shake by speed Sync and Smoothing" width="320"></a>

</td></tr></table>

### Tracker tuning

<table><tr><th>Before</th><th>After</th></tr><tr><td width="50%">

<a href="https://github.com/user-attachments/assets/6f454db4-7ae7-4477-89a5-3a29b34e609a"><img src="https://github.com/user-attachments/assets/6f454db4-7ae7-4477-89a5-3a29b34e609a" alt="Before: Tracker tuning lists 7 steps from Record cameras to the CUDA sweep, and Prerequisites has no recording row" width="320"></a>

</td><td width="50%">

<a href="https://github.com/user-attachments/assets/33458b9e-4b21-426c-8092-d0eb4168c053"><img src="https://github.com/user-attachments/assets/33458b9e-4b21-426c-8092-d0eb4168c053" alt="After: Tracker tuning: Fresh frames on TensorRT has one step, and Prerequisites ends with Camera recording, Run Camera recording first, Not ready" width="320"></a>

</td></tr></table>

### Turn wait

<table><tr><th>Before</th><th>After</th></tr><tr><td width="50%">

<a href="https://github.com/user-attachments/assets/ff0506cb-359c-4ac1-ba19-dbd337d9a719"><img src="https://github.com/user-attachments/assets/ff0506cb-359c-4ac1-ba19-dbd337d9a719" alt="Before: Turn wait lists Record cameras, TensorRT and CUDA steps, and Prerequisites has no recording row" width="320"></a>

</td><td width="50%">

<a href="https://github.com/user-attachments/assets/3aba5552-ec83-4a21-a817-a9d3ad78a341"><img src="https://github.com/user-attachments/assets/3aba5552-ec83-4a21-a817-a9d3ad78a341" alt="After: Turn wait on TensorRT has one step, and Prerequisites ends with Camera recording, Run Camera recording first, Not ready" width="320"></a>

</td></tr></table>

## Checked

- [x] Engine tests for every split test, run by name: 39 passed, 0 failed, including the ask before closing a running app and the replay of the kept recording
- [x] Time limit, split catalog, Quest connection and sleeping headset tests: All passed; the time limit test fails any test over five minutes that is not on the over\-limit list
- [x] Panel Prerequisites tests, 3 runs: 5 of 5 each run: Turn wait needs a kept recording, a sweep test refuses Play without the sweep command
- [x] Debug Tests layout, header and step label browser tests in Chrome, 3 rounds: 7 of 7 each round

<details>
<summary>How it was checked</summary>

node \-\-test with name patterns over the engine and WebXR Hands tests for every split test: 39 passed, 0 failed

node \-\-test over the connection, splits, durations and wake tests: all passed

The panel test runner over the Prerequisites and needs tests: 6 passed; the Chrome browser tests: 7 of 7 in 3 rounds

Type checks, name, temp\-folder and file\-size checks: passed

OpenSpec validate of the change, strict: valid; the pull request body check: complete

</details>

### Risk

Risk above low: Blast radius, medium — Seven Debug Tests' catalog, runners and Prerequisites change; apps are untouched; Behavior, medium — New test ids, fewer steps per test; camera tests replay a kept recording; Evidence, medium — Unit, engine and browser tests pass; no run on a real Quest or the cameras; Novelty, medium — A new split catalog shared by every split test; Dependencies, medium — The sweep tests need a new bench:hands option to fit in five minutes

<details>
<summary>Full risk assessment</summary>

| Dimension | Level | Why |
| --- | --- | --- |
| Blast radius | medium | Seven Debug Tests' catalog, runners and Prerequisites change; apps are untouched |
| Behavior | medium | New test ids, fewer steps per test; camera tests replay a kept recording |
| Undo | low | Reverting the commits restores the old tests; saved results keep their ids |
| Evidence | medium | Unit, engine and browser tests pass; no run on a real Quest or the cameras |
| Sensitivity | low | Test tooling only; no secrets, accounts or user data |
| Novelty | medium | A new split catalog shared by every split test |
| Dependencies | medium | The sweep tests need a new bench:hands option to fit in five minutes |

</details>

<details>
<summary>Not done</summary>

The two Tracker tuning sweep tests still take about 35 minutes each: bench:hands sweep runs its 7 latency variants at both tracking rates in one call, and needs an option to run chosen variants at one rate before they can split under five minutes

None of the split tests has run on a real Quest or with the cameras; their times are the expected figures in the time limit table, and the Turn wait tests sit at exactly five minutes

</details>