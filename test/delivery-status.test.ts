import { describe, expect, it } from "vitest";
import { inspectTasks } from "../scripts/openspec-archive-policy.mjs";
import { parseImplementationProgress } from "../scripts/openspec-acceptance-checklist.mjs";
import { deliveryStatus, deliverySummary } from "../scripts/delivery-status.mjs";
import { reportResult } from "../scripts/publish-openspec-finalization.mjs";

const failure = (operation: () => unknown) => {
  try { operation(); } catch (error) { return error as any; }
  throw new Error("expected refusal");
};

describe("expected draft waiting", () => {
  it("reports authoritative three-of-six Implementation counts without an error", () => {
    const body = `## Implementation\n\n${Array.from({ length: 6 }, (_, index) =>
      `- [${index < 3 ? "x" : " "}] Deliver observable example outcome number ${index + 1}.`).join("\n")}`;
    const error = failure(() => parseImplementationProgress(body, { requireComplete: true }));
    expect(error.progress).toEqual({ source: "Implementation", open: 3, total: 6 });
    const result = { disposition: "skipped", reason: `draft-${error.archiveCode}`, progress: error.progress };
    const lines: string[] = [];
    expect(reportResult(result, line => lines.push(line))).toBe(0);
    expect(lines.join("\n")).not.toContain("::error");
    expect(deliverySummary(154, result)).toBe("- PR #154: PR stays draft: 3 of 6 outcomes are open (Implementation).");
  });

  it("does not confuse incomplete OpenSpec tasks with already checked PR outcomes", () => {
    const text = `## 1. Work\n\n${Array.from({ length: 6 }, (_, index) =>
      `- [${index < 3 ? "x" : " "}] 1.${index + 1} Deliver example behavior.`).join("\n")}`;
    const error = failure(() => inspectTasks(text));
    expect(error.archiveCode).toBe("tasks-incomplete");
    expect(error.progress).toEqual({ source: "OpenSpec tasks", open: 3, total: 6 });
    const result = { disposition: "blocked", reason: "draft-tasks-incomplete", progress: error.progress,
      implementationProgress: { source: "Implementation", open: 0, total: 2 } };
    expect(deliveryStatus(result)).toEqual({ exitCode: 0,
      message: "PR stays draft: 3 of 6 outcomes are open (OpenSpec tasks). PR Implementation: all 2 outcomes are checked; OpenSpec tasks remain open." });
    expect(reportResult(result, () => {})).toBe(0);
    // The identical refusal while finalizing a ready PR must still fail.
    expect(reportResult({ disposition: "failed", reason: "tasks-incomplete", progress: error.progress }, () => {})).toBe(1);
  });

  it("never invents counts or trusts malformed waiting evidence", () => {
    for (const progress of [undefined, {}, { source: "Implementation", open: -1, total: 6 },
      { source: "Implementation", open: 7, total: 6 }, { source: "Implementation", open: 3.5, total: 6 }]) {
      expect(deliveryStatus({ disposition: "blocked", reason: "draft-implementation-progress-incomplete", progress }).exitCode).toBe(1);
    }
  });
});
