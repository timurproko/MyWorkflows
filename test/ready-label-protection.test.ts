import { describe, expect, it, vi } from "vitest";
const report = vi.hoisted(() => ({ value: {} as any }));
vi.mock("../scripts/delivery-diagnostics.mjs", () => ({ fastMergeReport: async () => structuredClone(report.value) }));
import { readinessProtection } from "../scripts/ready-label.mjs";

describe("readiness protection discovery", () => {
  it("confirms a REST-hidden classic rule and retains its App pins alongside inherited rules", async () => {
    report.value = { branch: "main", classic: null, requiredChecks: [{ context: "inherited" }], expectedChecks: ["delivery / Delivery check"] };
    const readApi = vi.fn(async () => ({ data: { repository: { ref: { branchProtectionRule: {
      requiredStatusCheckContexts: ["classic"], requiredStatusChecks: [{ context: "classic", app: { databaseId: 42 } }],
    } } } } }));
    expect((await readinessProtection({ repository: "owner/repo", get: vi.fn(), readApi })).requiredChecks).toEqual([{ context: "inherited" }, { context: "classic", integration_id: 42 }]);
    expect(readApi.mock.calls[0][0]).toBe("POST");
    expect(readApi.mock.calls[0][2].query).not.toContain("mutation");
  });
  it("accepts proven no-classic-rule but never a forbidden/partial GraphQL read", async () => {
    report.value = { branch: "main", classic: null, requiredChecks: [] };
    expect((await readinessProtection({ repository: "owner/repo", get: vi.fn(), readApi: async () => ({ data: { repository: { ref: { branchProtectionRule: null } } } }) })).requiredChecks).toEqual([]);
    for (const response of [{}, { errors: [{ message: "denied" }] }, { data: { repository: { ref: {} } } }]) {
      await expect(readinessProtection({ repository: "owner/repo", get: vi.fn(), readApi: async () => response })).rejects.toThrow("unknown");
    }
  });
});
