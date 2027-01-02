## Proposal

Group Voice Assistant's settings into the small tabs General, Audio, Performance and Debug, remove its Voice switch, and name the library Voice Assistant for apps that use it.

## Implementation

- [x] Declare the four small tabs and remove the Voice switch, ignoring a saved Voice value.
- [x] Draw the Models row at the end of Performance with its attention dot, without an On this PC label.
- [x] Name the library Voice Assistant; the app's own card keeps APP.

## Acceptance

- The App card shows General, Audio, Performance and Debug with two switches sharing a column.
- Missing or downloading models put the warning dot on Performance and on the tab holding it.
- An app.json that still saves a Voice value opens without an error.

## Automation

<details>
<summary>Used by CI to link this PR to its OpenSpec change</summary>

```openspec-implementation
{"version": 3, "change": "voice-settings-small-tabs"}
```

</details>


## Why

Voice Assistant's App card listed 14 settings in one place, so the captain asked for them in small tabs like Controller's Left and Right, and for the VOICE tab to read APP\.

## What changed

- Voice Assistant's settings sit in four small tabs: General, Audio, Performance and Debug, with the Models row at the end of Performance\.
- The Voice switch is gone because voice is always on; an app\.json that still saves a Voice value opens as before\.
- Switches share a column two at a time, and the Models row no longer says On this PC when every file is present\.
- A missing or downloading model puts the warning dot on Performance and on the APP tab\. The app's own card reads APP by the shared rule; an app that uses Voice Assistant shows it as VOICE ASSISTANT\.

## Before and after

**Before:** One list of 14 settings under four sub\-headings, a Voice switch, and the Models row with an On this PC label\.

**After:** Four small tabs of 2 to 5 settings each; General shows the paired switches and Performance ends with the Models row and its dot\.

### Voice Assistant's App card in an app that uses it, models missing

<table><tr><th>Before</th><th>After</th></tr><tr><td width="50%">

<a href="https://github.com/user-attachments/assets/952d640d-a3d3-45e8-89cb-72ea5fc39df7"><img src="https://github.com/user-attachments/assets/952d640d-a3d3-45e8-89cb-72ea5fc39df7" alt="The card as one list with Languages, Understanding, Performance, Diagnostics and Models sub-headings" width="320"></a>

</td><td width="50%">

<a href="https://github.com/user-attachments/assets/f5cda394-d042-4ca7-8238-5871a43d5f07"><img src="https://github.com/user-attachments/assets/f5cda394-d042-4ca7-8238-5871a43d5f07" alt="The VOICE ASSISTANT card with General, Audio, Performance and Debug small tabs, Performance chosen with a warning dot, its three settings and the Models row" width="320"></a>

<a href="https://github.com/user-attachments/assets/a7975ee9-6b00-4931-a6c5-3775f2c2bbbb"><img src="https://github.com/user-attachments/assets/a7975ee9-6b00-4931-a6c5-3775f2c2bbbb" alt="The General small tab with Listening, Captions, When unsure, and Action feedback beside Several actions" width="320"></a>

</td></tr></table>

### New: Voice Assistant's own App card, expanded and folded, models missing

**After**

![The card titled APP with UI KIT and AI below, small tabs General, Audio, Performance with a warning dot and Debug, General open with Action feedback beside Several actions](https://github.com/user-attachments/assets/1c06dd84-6313-49b3-a463-34367a078404)

![The folded card with tabs APP with a warning dot, UI KIT and AI on its header, and the four small tabs below with the dot on Performance; the bottom of the card is cropped](https://github.com/user-attachments/assets/8042388a-4aa8-435b-9d5f-9c2f4635e425)

## Checked

- [x] Chrome test on the real panel with the real app\.json \(voice\-models\-browser\): Passed: four tabs in order, dot on Performance and on the card's tab, no Voice switch, no On this PC
- [x] Built card against the approved prototype: Same grouping, order, dots and switch pairing, for an app that uses Voice Assistant and for its own card\. Differences: an app that uses Voice Assistant reads VOICE ASSISTANT, not the prototype's VOICE, as the shared naming rule needs; the prototype's own preview controls are not built; the plan's extra App label is not needed because the shared rule already titles the app's own card APP\. The prototype's styled preview would not render from its saved card, so the comparison is to its written spec\.

<details>
<summary>How it was checked</summary>

pnpm check:types: no errors

delivery openspec validate voice\-settings\-small\-tabs \-\-type change \-\-strict: valid

voice\-models\-browser\.test\.ts \(Chrome\): 2 passed

Hosted CI at the final head: all required checks passed

</details>

### Risk

Risk: low in every dimension\.

<details>
<summary>Full risk assessment</summary>

| Dimension | Level | Why |
| --- | --- | --- |
| Blast radius | low | Voice Assistant's settings card and one validation skip |
| Behavior | low | Same field names and saved values; only grouping and the switch changed |
| Undo | low | Plain revert; saved settings stay valid |
| Evidence | low | Chrome test, hosted CI and pictures of both cards |
| Sensitivity | low | No data, credentials or network changes |
| Novelty | low | Reuses the existing small tabs and packing |
| Dependencies | low | No dependencies changed |

</details>