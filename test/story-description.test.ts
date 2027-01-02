import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { inspectDeliveryBody } from "../scripts/check-delivery-body.mjs";
import { parseImplementationAcceptanceScenarios } from "../scripts/openspec-acceptance-checklist.mjs";
import { parseImplementation } from "../scripts/openspec-archive-policy.mjs";
import { deliveryText } from "../scripts/story-description.mjs";

// A linked delivery as Infinitary published it in a pull request, as GitHub returned the description.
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

  it("does not unwrap a story that repeats a Delivery section outside its block", () => {
    const repeated = `${published}\n\n## Implementation\n\n- [x] A second list of outcomes below the story's risk assessment.\n`;
    expect(deliveryText(repeated)).toBe(repeated);
    expect(inspectDeliveryBody(repeated)).toMatchObject({ ok: false, reason: "draft-implementation-progress-duplicate-section" });
  });

  // Three linked deliveries as Infinitary published them with the delivery body as the story's project text, as
  // GitHub returned the descriptions; Delivery refused each with acceptance-layout-sections.
  const projectText = ["debug-test-splits", "debug-test-windows", "voice-settings-tabs"]
    .map(name => readFileSync(`test/fixtures/story-description/project-text/${name}.md`, "utf8"));

  it("reads the Delivery sections a published story carries above it as written", () => {
    for (const body of projectText) {
      expect(deliveryText(body)).toBe(`${body.slice(0, body.indexOf("\n## Why\n")).trimEnd()}\n`);
      expect(inspectDeliveryBody(body, { final: true })).toEqual({ ok: true, complete: true });
    }
    expect(parseImplementation(projectText[0])).toEqual({ version: 3, change: "split-debug-tests-under-five-minutes" });
  });

  it("reads Delivery sections followed by anything but a whole story as written", () => {
    const [body] = projectText;
    const notStory = body.replace("\n## Checked\n", "\n## Notes\n");
    const repeated = `${body}\n\n## Acceptance\n\n- A second list of scenarios below the story's risk assessment.\n`;
    for (const changed of [notStory, repeated]) {
      expect(changed).not.toBe(body);
      expect(deliveryText(changed)).toBe(changed);
      expect(inspectDeliveryBody(changed, { final: true })).toMatchObject({ ok: false, reason: "draft-acceptance-layout-sections" });
    }
  });
});
