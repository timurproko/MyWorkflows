import { beforeEach, describe, expect, it, vi } from "vitest";
const result = vi.hoisted(() => ({ value: {} as any, error: null as any }));
vi.mock("../scripts/ready-label.mjs", () => ({ reconcileReadyLabel: async () => { if (result.error) throw result.error; return result.value; } }));
import { automationMain, runLabelAutomation } from "../scripts/run-label-automation.mjs";

const options = () => ({ api: vi.fn(), report: vi.fn(),
  environment: { GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: "owner/repo", GITHUB_EVENT_NAME: "pull_request_target", LABELS_OPERATION: "ready", LABELS_APP_SLUG: "delivery", LABELS_APP_TOKEN: "token", GH_TOKEN: "token", READINESS_PR_NUMBER: "1" },
  event: { repository: { full_name: "owner/repo" }, action: "edited", pull_request: { number: 1, state: "open", head: { sha: "a".repeat(40) }, base: { repo: { full_name: "owner/repo" } } } },
});
beforeEach(() => { result.error = null; result.value = {}; });

describe("readiness log reasons", () => {
  it("returns success with a command-safe notice for unavailable evidence, never certification", async () => {
    result.value = { disposition: "readiness-unavailable", reason: "GET repos/owner/repo/commits/head/check-runs (HTTP 403)\n%0A::error::not a command" };
    const o = options();
    expect(await automationMain(o)).toBe(0);
    const notice = o.report.mock.calls.map(([line]) => line).find(line => line.startsWith("::notice::"));
    expect(notice).toContain("Ready was not certified");
    expect(notice).toContain("check-runs (HTTP 403)");
    expect(notice).toContain("%250A"); expect(notice).not.toContain("\n");
  });
  it("also explains protection unknown without interpreting 403 as no rules", async () => {
    result.value = { disposition: "review-changes-needed", reason: "protection unknown: effective protection: HTTP 403" };
    const o = options(); expect(await automationMain(o)).toBe(0);
    expect(o.report).toHaveBeenCalledWith(expect.stringContaining("::notice::Readiness could not be decided"));
  });
  it.each([403, 500])("does not turn a real write HTTP %s into advisory success", async status => {
    result.error = Object.assign(new Error("App label write failed"), { status });
    const o = options(); expect(await automationMain(o)).toBe(1);
    expect(o.report).toHaveBeenCalledWith(expect.stringContaining("::warning::Delivery label automation failed"));
    expect(o.report.mock.calls.some(([line]) => line.startsWith("::notice::"))).toBe(false);
  });
  it("retains structured App failure context without printing response bodies or credentials", async () => {
    result.error = Object.assign(new Error("untrusted server body never echoed"), { status: 403, request: {
      method: "DELETE", path: "repos/owner/repo/issues/1/labels/REDACTED", credentialRole: "delivery-app", headers: { "retry-after": "60", "x-ratelimit-remaining": "7" }, attempts: 3,
    } });
    const o = options(); expect(await automationMain(o)).toBe(1);
    const warning = o.report.mock.calls.flat().join(" ");
    expect(warning).toContain("DELETE repos/owner/repo/issues/1/labels/REDACTED");
    expect(warning).toContain("credential=delivery-app"); expect(warning).toContain("retry-after=60");
    expect(warning).not.toContain("untrusted server body");
  });
  it("UNKNOWN exhaustion is visible advisory success, never certification", async () => {
    result.value = { disposition: "review-changes-needed", mergeStateUnknown: true, reason: "GitHub merge state UNKNOWN; retry budget exhausted" };
    const o = options(); expect(await automationMain(o)).toBe(0);
    expect(o.report).toHaveBeenCalledWith(expect.stringContaining("Ready was not certified"));
  });
  it("still fails invalid trusted-event inputs", async () => {
    const o = options(); o.environment.GITHUB_ACTIONS = "false";
    expect(await automationMain(o)).toBe(1);
  });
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
