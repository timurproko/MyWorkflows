import { describe, expect, it } from "vitest";
import { inspectTasks } from "../scripts/openspec-archive-policy.mjs";
import { parseImplementationProgress } from "../scripts/openspec-acceptance-checklist.mjs";
import { deliveryRepairAction, deliveryStatus, deliverySummary } from "../scripts/delivery-status.mjs";
import { reportResult } from "../scripts/publish-openspec-finalization.mjs";
import { reconcileFinalization } from "../scripts/openspec-finalization-publication.mjs";

const failure = (operation: () => unknown) => {
  try { operation(); } catch (error) { return error as any; }
  throw new Error("expected refusal");
};

describe("actionable delivery refusals", () => {
  it.each([
    ["draft-delivery-target-stale", "Reconcile the unfinished delivery with the current default branch"],
    ["malformed-metadata", "Repair the delivery Automation JSON/fence"],
    ["draft-delivery-artifact-missing", "Restore the named linked-change artifact/spec"],
    ["draft-openspec-operation", "Fix the reported OpenSpec diagnostic"],
    ["draft-implementation-progress-item", "Repair Implementation"],
    ["draft-new-refusal", "Inspect the named delivery tooling refusal"],
  ])("fails %s even if an old caller labels it skipped", (reason, action) => {
    const result = { disposition: "skipped", reason };
    const lines: string[] = [];
    expect(reportResult(result, line => lines.push(line))).toBe(1);
    expect(deliverySummary(154, result)).toContain(action);
    expect(lines.at(-1)).toContain(`::error title=OpenSpec finalization::${deliveryStatus(result).message}`);
    expect(deliveryStatus(result).message).toContain(deliveryRepairAction(reason));
  });

  it.each([
    ["- [ ] Manually validate the updated example behavior.", "draft-implementation-progress-validation"],
    ["- [X] Deliver the updated observable example behavior.", "draft-implementation-progress-item"],
    ["Deliver the updated observable example behavior.", "draft-implementation-progress-legacy-draft"],
  ])("fails malformed linked draft content: %s", async (item, reason) => {
    const pull = { number: 7, state: "open", draft: true,
      base: { ref: "develop", sha: "a".repeat(40), repo: { full_name: "owner/repo" } },
      head: { ref: "feat/example", sha: "b".repeat(40), repo: { full_name: "owner/repo" } },
      body: `## Proposal\n\nDeliver the example behavior.\n\n## Implementation\n\n${item}\n\n## Automation\n\n\`\`\`openspec-implementation\n{"version":3,"change":"example"}\n\`\`\`` };
    const reader = { repository: "owner/repo", prefix: "/repos/owner/repo", get: async () => pull };
    const writes: unknown[] = [];
    const publisher = { repository: "owner/repo", actor: "delivery[bot]", ready: async () => { writes.push("ready"); },
      mutate: async () => { writes.push("mutate"); } };
    const result = await reconcileFinalization({ reader, publisher, number: 7 });
    expect(result).toMatchObject({ disposition: "blocked", reason });
    expect(reportResult(result, () => {})).toBe(1);
    expect(writes).toEqual([]);
  });

  it("keeps validator detail safe and useful on one line", () => {
    const result = { disposition: "blocked", reason: "draft-openspec-operation",
      detail: "validate: Requirement text is very long (>500 characters)\n::error:: <script>bad</script> %0A **markdown**" };
    const message = deliveryStatus(result).message;
    expect(message).toContain("Requirement text is very long (&#62;500 characters)");
    expect(message).not.toMatch(/[\r\n<>]/);
    expect(message).not.toContain("::error::");
    expect(message).not.toContain("**markdown**");
    const lines: string[] = [];
    reportResult(result, line => lines.push(line));
    expect(lines.at(-1)).toContain("%250A");
  });
});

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
