import { describe, expect, it, vi } from "vitest";
const result = vi.hoisted(() => ({ value: {} as any }));
vi.mock("../scripts/ready-label.mjs", () => ({ reconcileReadyLabel: async () => result.value }));
import { runLabelAutomation } from "../scripts/run-label-automation.mjs";

describe("readiness log reasons", () => {
  it("includes the evaluator's blocker on one bounded command-safe line", async () => {
    result.value = { disposition: "review-approved", reason: 'required context "gate": pending\n::error::not an annotation' + "x".repeat(2000) };
    const report = vi.fn();
    await runLabelAutomation({ api: vi.fn(), report,
      environment: { GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: "owner/repo", GITHUB_EVENT_NAME: "pull_request_target", LABELS_OPERATION: "ready", LABELS_APP_SLUG: "delivery", LABELS_APP_TOKEN: "token", GH_TOKEN: "token", READINESS_PR_NUMBER: "1" },
      event: { repository: { full_name: "owner/repo" }, action: "edited", pull_request: { number: 1, state: "open", head: { sha: "a".repeat(40) }, base: { repo: { full_name: "owner/repo" } } } },
    });
    const line = report.mock.calls[0][0];
    expect(line).toContain("Managed readiness PR #1: review-approved");
    expect(line).toContain("pending\\n::error::"); expect(line).not.toContain("\n"); expect(line.length).toBeLessThan(1900);
  });
});
