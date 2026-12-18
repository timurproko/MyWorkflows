import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { inspectDeliveryBody } from "../scripts/check-delivery-body.mjs";
import { parseImplementationAcceptanceScenarios } from "../scripts/openspec-acceptance-checklist.mjs";
import { parseImplementation } from "../scripts/openspec-archive-policy.mjs";
import { deliveryText } from "../scripts/story-description.mjs";

// The same delivery twice: as its author wrote the body, and as Infinitary published it in the pull request.
const written = readFileSync("test/fixtures/story-description/written.md", "utf8");
const published = readFileSync("test/fixtures/story-description/published.md", "utf8");

describe("story descriptions", () => {
  it("reads the escaped Delivery sections of a published story as the author wrote them", () => {
    expect(parseImplementation(published)).toEqual({ version: 3, change: "count-each-pinch-once" });
    expect(parseImplementationAcceptanceScenarios(published, 3)).toEqual([
      "A hand lost past the tracking grace period that returns with the same identity and an open hand presses and clicks nothing.",
      "A pinch reconstructed in a seek's warm-up window is not replayed as a click, even when the first reader frame is the first visible frame.",
      "Two quick pinches between two render frames give the Interactor two target starts and ends, and the pointer two presses with two clicks.",
      "A pinch made away from every control is not replayed when the hand later moves over one.",
    ]);
  });

  it("leaves a plain Delivery body exactly as written", () => {
    expect(deliveryText(written)).toBe(written);
  });

  it("does not unwrap a story that repeats a Delivery section outside its block", () => {
    const repeated = `${published}\n\n## Implementation\n\n- [x] A second list of outcomes below the story's risk assessment.\n`;
    expect(deliveryText(repeated)).toBe(repeated);
    expect(inspectDeliveryBody(repeated)).toMatchObject({ ok: false, reason: "draft-implementation-progress-duplicate-section" });
  });
});
