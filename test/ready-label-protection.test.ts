import { describe, expect, it, vi } from "vitest";
import fixture from "./fixtures/ready-label/xrbuild-117.json";
import absence from "./fixtures/ready-label/MyConfigs-absence.json";
import { readinessProtection } from "../scripts/ready-label.mjs";
import { requiredChecksGreen } from "../scripts/ready-label-policy.mjs";

const denied = (status = 403) => Object.assign(new Error("read refused"), { status });
function evidence({ rules = fixture.rules as any, classic = 403 as any, graphql = fixture.graphql as any } = {}) {
  const get = vi.fn(async (path: string) => {
    if (path === "repos/timurproko/xrbuild") return fixture.repository;
    if (path.endsWith("/branches/main")) return { name: "main", protected: false, commit: { sha: fixture.head } };
    if (path.includes("/contents/")) throw denied(404);
    if (path.includes("/rules/branches/main?")) { if (typeof rules === "number") throw denied(rules); return rules; }
    if (path.endsWith("/branches/main/protection")) { if (typeof classic === "number") throw denied(classic); return classic; }
    throw new Error(`unexpected ${path}`);
  });
  const readApi = vi.fn(async () => graphql);
  return { get, readApi, discover: () => readinessProtection({ repository: "timurproko/xrbuild", get, readApi }) };
}

describe("effective readiness protection (unmocked diagnostic boundary)", () => {
  it.each([403, 404])("certifies the real ruleset-only xrbuild snapshot despite classic REST %s", async classic => {
    const f = evidence({ classic }); const result = await f.discover();
    expect(result).toMatchObject({ status: "aligned", branch: "main", unknown: [] });
    expect(result.requiredChecks).toEqual(fixture.rules.at(-1)!.parameters!.required_status_checks);
    expect(requiredChecksGreen(result.requiredChecks, fixture.runs, fixture.statuses)).toBe(true);
    expect(f.readApi.mock.calls[0][0]).toBe("POST");
    expect(f.get.mock.calls.some(([path]) => path.includes("/contents/"))).toBe(false);
  });
  it("unions inherited and REST-hidden classic pins", async () => {
    const f = evidence({ graphql: { data: { repository: { ref: { branchProtectionRule: {
      requiredStatusCheckContexts: ["classic"], requiredStatusChecks: [{ context: "classic", app: { databaseId: 42 } }],
    } } } } } });
    expect((await f.discover()).requiredChecks).toEqual([...fixture.rules.at(-1)!.parameters!.required_status_checks!, { context: "classic", integration_id: 42 }]);
  });
  it("supports classic-only and combined REST rules without requiring GraphQL", async () => {
    const classic = { required_status_checks: { contexts: ["classic"], checks: [{ context: "classic", app_id: 42 }] } };
    for (const rules of [[], fixture.rules]) {
      const f = evidence({ rules, classic }); const result = await f.discover();
      expect(result.status).toBe("aligned");
      expect(result.requiredChecks).toContainEqual({ context: "classic", integration_id: 42 });
      expect(f.readApi).not.toHaveBeenCalled();
    }
  });
  it.each([{}, { errors: [{ message: "denied" }] }, { data: { repository: { ref: {} } } }])("retains unknown classic evidence %j", async graphql => {
    const result = await evidence({ graphql }).discover();
    expect(result.status).toBe("unknown"); expect(result.unknown.join(" ")).toContain("classic");
  });
  it.each([403, 404, [{ type: "required_status_checks" }], [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "gate", integration_id: "42" }] } }]])("never clears unknown effective protection %j", async rules => {
    const result = await evidence({ rules }).discover();
    expect(result.status).toBe("unknown"); expect(result.unknown.join(" ")).toContain("effective");
  });
  it("proves MyConfigs-style absence without treating forbidden REST as empty", async () => {
    const result = await evidence({ rules: 403, graphql: absence.graphql }).discover();
    expect(result).toMatchObject({ status: "aligned", requiredChecks: [], unknown: [] });
    for (const connection of [{ nodes: [], pageInfo: { hasNextPage: true } }, { nodes: [{}], pageInfo: { hasNextPage: false } }, {}]) {
      const graphql = structuredClone(absence.graphql) as any; graphql.data.repository.rulesets = connection;
      expect((await evidence({ rules: 403, graphql }).discover()).status).toBe("unknown");
    }
    const f = evidence({ rules: 403, graphql: absence.graphql });
    const get = async (path: string) => path.endsWith("/branches/main") ? { name: "main", protected: true } : f.get(path);
    expect((await readinessProtection({ repository: "timurproko/xrbuild", get, readApi: f.readApi })).status).toBe("unknown");
  });
  it("positively establishes no required contexts, never invents desired defaults", async () => {
    const result = await evidence({ rules: [] }).discover();
    expect(result).toMatchObject({ status: "aligned", requiredChecks: [], unknown: [] });
  });
});
