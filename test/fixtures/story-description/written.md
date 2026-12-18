## Proposal

A hand that returns after a loss with the same identity, or a pinch replayed after a seek, no longer presses and clicks, and two quick pinches between two render frames give two clicks. Readers of the pinch and grab counts now start from the hand's counts when they first see it and press once per completed pinch.

## Implementation

- [x] An edge cursor's first read starts from the hand's current counts, so earlier pinches and grabs are history and a held pinch still counts as a start.
- [x] The Interactor and the pointer press once for each pinch that opened and closed between their frames, and drop a pinch they could not press for.
- [x] The hand-input spec gains the requirement through the OpenSpec change count-each-pinch-once, with tests for each case.

## Acceptance

- A hand lost past the tracking grace period that returns with the same identity and an open hand presses and clicks nothing.
- A pinch reconstructed in a seek's warm-up window is not replayed as a click, even when the first reader frame is the first visible frame.
- Two quick pinches between two render frames give the Interactor two target starts and ends, and the pointer two presses with two clicks.
- A pinch made away from every control is not replayed when the hand later moves over one.

## Automation

<details>
<summary>Used by CI to link this PR to its OpenSpec change</summary>

```openspec-implementation
{
  "version": 3,
  "change": "count-each-pinch-once"
}
```

</details>
