import { describe, expect, it } from "vitest";
import fixture from "./fixtures/ready-label/xrbuild-117.json";
import { requiredChecksResult } from "../scripts/ready-label-policy.mjs";
const requirements = fixture.rules.at(-1)!.parameters!.required_status_checks!;

describe("required context diagnostics share the strict decision", () => {
  it("accepts real ruleset contexts and pins including an older cancelled attempt", () => {
    expect(requiredChecksResult(requirements, fixture.runs, [])).toEqual({ green: true, blockers: [] });
  });
  it.each(["failure", "skipped", "neutral", "cancelled", "timed_out"])("names a required %s", conclusion => {
    const runs = structuredClone(fixture.runs); runs[0].conclusion = conclusion;
    const result = requiredChecksResult(requirements, runs, []);
    expect(result.green).toBe(false); expect(result.blockers).toEqual([`required context "CI required" (App 15368): non-success (${conclusion}) [check:15368]`]);
  });
  it("distinguishes missing, wrong-App, pending and ambiguous ordering", () => {
    expect(requiredChecksResult(requirements, [], []).blockers[0]).toContain("missing");
    const runs = structuredClone(fixture.runs); runs[0].app.id = 42;
    expect(requiredChecksResult(requirements, runs, []).blockers[0]).toContain("wrong App");
    runs[0].app.id = 15368; runs[0].status = "in_progress";
    expect(requiredChecksResult(requirements, runs, []).blockers[0]).toContain("pending (in_progress)");
    runs[0].started_at = "invalid";
    expect(requiredChecksResult(requirements, runs, []).blockers[0]).toContain("invalid attempt");
  });
  it("legacy statuses gate unpinned contexts but cannot certify a pinned one", () => {
    const status = { id: 1, context: "delivery / Delivery check", created_at: "2026-12-03T18:00:00Z", state: "pending" };
    expect(requiredChecksResult(requirements, fixture.runs, [status]).blockers).toEqual(['required context "delivery / Delivery check": pending (status) [status]']);
    expect(requiredChecksResult([{ context: status.context, integration_id: 15368 }], [], [{ ...status, state: "success" }]).green).toBe(false);
  });
});
