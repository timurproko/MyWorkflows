import { describe, expect, it, vi } from "vitest";
import replay from "./fixtures/ready-label/xrbuild-34-unprotected.json";
import { loadBaseLabels } from "../scripts/repository-labels.mjs";
import { reconcileReadyLabel } from "../scripts/ready-label.mjs";
import { automationMain } from "../scripts/run-label-automation.mjs";

const repository = replay.repository, prefix = `repos/${repository}`;
const body = `## Proposal

Deliver the example behavior.

## Implementation

- [x] Implement the updated example behavior and its fixture.
- [x] Reconcile the example documentation with the new behavior.

## Acceptance

- Using the example preserves the updated observable behavior.
`;
const boundaries = {
  commits: "/pulls/1/commits?per_page=100&page=1",
  files: "/pulls/1/files?per_page=100&page=1",
  content: `/contents/AGENTS.md?ref=${replay.head}`,
  tree: `/git/trees/${replay.head}?recursive=1`,
  "live-history": `/compare/${"b".repeat(40)}...${replay.head}?per_page=100&page=1`,
  "producer-run": `/actions/runs/${replay.ciRun.id}`,
  "producer-jobs": `/actions/runs/${replay.ciRun.id}/attempts/1/jobs?per_page=100&page=1`,
};

// Real check/producer evidence, generated complete/open plain delivery. No
// validateDelivery override: attribution, instructions and association use the
// production deliverable/checkDelivery/archive-reader path throughout.
async function fixture(boundary?: keyof typeof boundaries, { protectedRepository = false, secondaryProducer = false, status = 403, cleanupDenied = false } = {}) {
  const manifest = await loadBaseLabels();
  const ready = manifest.labels["merge-ready"].name;
  const labels = [ready, "unrelated"];
  const events: any[] = [];
  let serial = 100;
  const record = (event: string, name: string) => events.push({ id: ++serial, event, created_at: "2026-12-03T10:00:00Z", actor: { login: "delivery[bot]" }, label: { name } });
  const pull = { number: 1, node_id: "PR_ID", state: "open", draft: false, merged: false, mergeable: true, changed_files: 1,
    head: { sha: replay.head, ref: "feature/work", repo: { full_name: repository } },
    base: { sha: "b".repeat(40), ref: "main", repo: { full_name: repository } }, body };
  const secondary = { ...structuredClone(replay.checks[0]), id: replay.checks[0].id + 10, name: "Independent CI",
    details_url: `https://github.com/${repository}/actions/runs/99/job/100`, check_suite: { id: 999 } };
  const checks = [...structuredClone(replay.checks), ...(secondaryProducer ? [secondary] : [])];
  async function response(route: string): Promise<any> {
    const path = route.slice(prefix.length);
    if (!path) return { default_branch: "main" };
    if (path.startsWith("/rules/branches/main?")) return protectedRepository
      ? [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "CI required", integration_id: 15368 }] } }] : [];
    if (path === "/branches/main/protection") return { required_status_checks: null };
    if (path === "/pulls/1") return structuredClone(pull);
    if (path.includes("/labels?")) return labels.map(name => ({ name }));
    if (path.startsWith("/labels/")) return Object.values(manifest.labels).find(value => value.name === decodeURIComponent(path.slice("/labels/".length)));
    if (path.includes("/events?")) return structuredClone(events);
    if (["/reviews?", "/comments?", "/statuses?"].some(part => path.includes(part))) return [];
    if (path.includes("/check-runs?")) return { check_runs: structuredClone(checks) };
    if (path === `/actions/runs/${replay.ciRun.id}`) return structuredClone(replay.ciRun);
    if (path === `/actions/runs/${replay.ciRun.id}/attempts/1/jobs?per_page=100&page=1`) return structuredClone(replay.ciJobs);
    if (path === "/actions/runs/99") return { ...replay.ciRun, id: 99, check_suite_id: 999 };
    if (path === "/actions/runs/99/attempts/1/jobs?per_page=100&page=1") return { total_count: 1, jobs: [{
      id: 100, run_id: 99, run_attempt: 1, name: secondary.name, head_sha: replay.head,
      status: "completed", conclusion: "success", check_run_url: `https://api.github.com/repos/${repository}/check-runs/${secondary.id}`,
    }] };
    if (path.startsWith("/pulls/1/commits?")) return [];
    if (path.startsWith("/pulls/1/files?")) return [{ filename: boundary === "content" ? "AGENTS.md" : "src/example.js", status: "modified" }];
    if (path.startsWith("/git/trees/")) return { sha: "c".repeat(40), truncated: false, tree: [] };
    if (path.startsWith("/compare/")) return { status: "ahead", base_commit: { sha: pull.base.sha }, merge_base_commit: { sha: pull.base.sha }, total_commits: 1, commits: [{ sha: pull.head.sha }] };
    throw new Error(`unexpected evidence GET ${route}`);
  }
  const reader = vi.fn(async (method: string, route: string) => {
    if (method === "POST" && route === "graphql") return { data: { repository: { nameWithOwner: repository, pullRequest: {
      number: 1, state: "OPEN", isDraft: false, headRefOid: pull.head.sha, baseRefName: "main", mergeable: "MERGEABLE", mergeStateStatus: "CLEAN",
    } } } };
    if (method !== "GET") throw new Error(`unexpected evidence method ${method}`);
    if (boundary && route === `${prefix}${boundaries[boundary]}`) throw Object.assign(new Error("forbidden fixture evidence"), { status });
    return response(route);
  });
  const writer = vi.fn(async (method: string, route: string, payload?: any) => {
    // Cleanup-only PR identity/definition/assignment reads cannot certify Ready.
    if (method === "GET" && route === `${prefix}/pulls/1`) return structuredClone(pull);
    if (method === "GET" && route.startsWith(`${prefix}/labels/`)) return response(route);
    if (method === "GET" && route.startsWith(`${prefix}/issues/1/labels?`)) return labels.map(name => ({ name }));
    if (method === "DELETE" && route.startsWith(`${prefix}/issues/1/labels/`)) {
      if (cleanupDenied) throw Object.assign(new Error("App cleanup write denied"), { status: 403 });
      const name = decodeURIComponent(route.split("/labels/")[1]);
      const index = labels.indexOf(name); if (index >= 0) { labels.splice(index, 1); record("unlabeled", name); }
      return {};
    }
    if (method === "POST" && route === `${prefix}/issues/1/labels`) {
      for (const name of payload.labels) if (!labels.includes(name)) { labels.push(name); record("labeled", name); }
      return {};
    }
    throw new Error(`writer must not provide certification evidence: ${method} ${route}`);
  });
  const reconcile = () => reconcileReadyLabel({ repository, number: 1, manifest, api: writer, readApi: reader, botLogin: "delivery[bot]", appSlug: "delivery" });
  const report = vi.fn();
  const run = () => automationMain({ manifest, report, api: (method, route, payload) => method === "GET" || route === "graphql" ? reader(method, route) : writer(method, route, payload),
    environment: { GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: repository, GITHUB_EVENT_NAME: "pull_request_target", LABELS_OPERATION: "ready",
      LABELS_APP_SLUG: "delivery", LABELS_APP_TOKEN: "test-only", GH_TOKEN: "test-only", READINESS_PR_NUMBER: "1" },
    event: { repository: { full_name: repository }, action: "edited", pull_request: pull },
  });
  return { reconcile, run, report, labels, ready, writer, reader };
}

describe("permission boundaries through the default delivery validator", () => {
  it("qualifies complete plain delivery when all real validator evidence is available", async () => {
    const f = await fixture();
    expect(await f.reconcile()).toMatchObject({ disposition: "merge-ready" });
    expect(f.reader).toHaveBeenCalledWith("GET", `${prefix}${boundaries.commits}`);
    expect(f.reader).toHaveBeenCalledWith("GET", `${prefix}${boundaries.tree}`);
  });
  it.each(Object.keys(boundaries) as (keyof typeof boundaries)[])("keeps a denied %s read advisory with its exact request, not a red check", async boundary => {
    const f = await fixture(boundary), request = `${prefix}${boundaries[boundary]}`;
    expect(await f.reconcile()).toEqual({ disposition: "readiness-unavailable", reason: `readiness evidence unavailable: GET ${request} (HTTP 403); no Ready certification` });
    const manifest = await loadBaseLabels();
    expect(f.labels).toEqual(["unrelated", manifest.labels["review-changes-needed"].name]);
    expect(f.writer.mock.calls.every(([method, route]) => method !== "GET" || route.includes("/labels") || route.endsWith("/pulls/1"))).toBe(true);
    expect(f.writer.mock.calls.some(([, route]) => /check-runs|actions\/runs|\/commits|\/files|\/trees/.test(route))).toBe(false);
    f.labels.push(f.ready);
    expect(await f.run()).toBe(0);
    expect(f.labels).toEqual(["unrelated", manifest.labels["review-changes-needed"].name]);
    expect(f.report).toHaveBeenCalledWith(expect.stringContaining(`::notice::Readiness could not be decided`));
    expect(f.report).toHaveBeenCalledWith(expect.stringContaining(`GET ${request} (HTTP 403)`));
    expect(f.report.mock.calls.some(([line]) => line.includes("automation failed"))).toBe(false);
  });
  it("also classifies delivery evidence denials when actual required contexts exist", async () => {
    const f = await fixture("commits", { protectedRepository: true });
    expect(await f.reconcile()).toMatchObject({ disposition: "readiness-unavailable", reason: expect.stringContaining(boundaries.commits) });
    expect(f.reader.mock.calls.some(([, route]) => route.includes("/actions/"))).toBe(false);
    expect(await f.run()).toBe(0);
  });
  it("uses another independently verified producer after a forbidden one", async () => {
    const f = await fixture("producer-run", { secondaryProducer: true });
    expect(await f.reconcile()).toMatchObject({ disposition: "merge-ready" });
    expect(await f.run()).toBe(0);
    expect(f.report.mock.calls.some(([line]) => line.startsWith("::notice::"))).toBe(false);
    expect(f.reader).toHaveBeenCalledWith("GET", `${prefix}/actions/runs/99`);
  });
  it("still fails an actual cleanup write refusal after a delivery evidence denial", async () => {
    const f = await fixture("commits", { cleanupDenied: true });
    await expect(f.reconcile()).rejects.toThrow("App cleanup write denied");
    expect(await f.run()).toBe(1);
    expect(f.labels).toContain(f.ready);
    expect(f.report).toHaveBeenCalledWith(expect.stringContaining("::warning::Delivery label automation failed (HTTP 403)"));
  });
  it("does not reinterpret unexpected delivery evidence errors as unavailable permission", async () => {
    const f = await fixture("commits", { status: 500 });
    await expect(f.reconcile()).rejects.toThrow("forbidden fixture evidence");
    expect(await f.run()).toBe(1);
  });
});
