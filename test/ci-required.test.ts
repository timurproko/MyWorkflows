// Guards ci-required: it passes only when every planned job succeeded and every unplanned job was skipped, and fails
// on a missing plan.
import { describe, expect, it } from "vitest";
import { requiredVerdict } from "../scripts/ci-required.mjs";

const plan = JSON.stringify({ mode: "reached", jobs: { node: { state: "run" }, embedded: { state: "skip" } } });
const needs = (node: string, embedded: string, planned = "success") => JSON.stringify({ plan: { result: planned }, node: { result: node }, embedded: { result: embedded } });

describe("ci-required", () => {
  it("passes when planned jobs succeeded and unplanned jobs were skipped", () => {
    expect(requiredVerdict({ plan, needs: needs("success", "skipped") })).toEqual({ ok: true, problems: [] });
  });
  it("fails when a planned job failed, was skipped or was cancelled", () => {
    for (const result of ["failure", "skipped", "cancelled"]) {
      expect(requiredVerdict({ plan, needs: needs(result, "skipped") }).problems).toEqual([`node: planned to run, result ${result}`]);
    }
  });
  it("fails when an unplanned job ran", () => {
    expect(requiredVerdict({ plan, needs: needs("success", "success") }).problems).toEqual(["embedded: not planned, result success"]);
  });
  it("fails when the plan is missing or unreadable", () => {
    for (const bad of ["", "not json", "{}"]) expect(requiredVerdict({ plan: bad, needs: needs("success", "skipped") }).ok).toBe(false);
  });
  it("fails when the planning job itself did not succeed", () => {
    expect(requiredVerdict({ plan, needs: needs("success", "skipped", "failure") }).problems).toEqual(["plan: failure, expected success"]);
  });
  it("fails on a job that is in needs but not in the plan", () => {
    const extra = JSON.stringify({ plan: { result: "success" }, node: { result: "success" }, embedded: { result: "skipped" }, lint: { result: "success" } });
    expect(requiredVerdict({ plan, needs: extra }).problems).toEqual(["lint: not in the plan"]);
  });
  it("fails while the plan is on hold, though every job was skipped", () => {
    // Source: the captain's ask that a pull request waiting for OpenSpec finalization must not read as green.
    const hold = JSON.stringify({ mode: "hold", jobs: { node: { state: "skip" }, embedded: { state: "skip" } } });
    const verdict = requiredVerdict({ plan: hold, needs: needs("skipped", "skipped") });
    expect(verdict.ok).toBe(false);
    expect(verdict.problems).toEqual(["the plan is on hold: the pull request waits for its OpenSpec change to be finalized"]);
  });
});
