import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { readinessCandidates } from "../scripts/ready-label-events.mjs";
import { runLabelAutomation } from "../scripts/run-label-automation.mjs";

const repository = "owner/repo", head = "a".repeat(40);
const pull = (extra = {}) => ({ number: 1, state: "open", head: { sha: head, repo: { full_name: repository } }, base: { repo: { full_name: repository } }, ...extra });
const event = (extra = {}) => ({ repository: { full_name: repository }, action: "completed", ...extra });
const discover = (eventName, value, api = vi.fn(async () => [pull()]), extra = {}) => readinessCandidates({ repository, eventName, event: value, api, ...extra });

describe("readiness event fan-in", () => {
  it.each(["in_progress", "completed"])("maps Actions %s to current heads even with empty webhook PRs", async action => {
    const api = vi.fn(async () => [pull(), pull({ number: 2, state: "closed" }), pull({ number: 3, head: { sha: "b".repeat(40) } })]);
    expect(await discover("workflow_run", event({ action, workflow_run: { head_sha: head, head_repository: { full_name: repository }, path: ".github/workflows/tests.yml", pull_requests: [] } }), api)).toEqual([1]);
    expect(api.mock.calls[0][1]).toContain(`/commits/${head}/pulls`);
  });
  it.each(["check_run", "status"])("resolves %s through fresh paginated PR associations", async eventName => {
    const api = vi.fn(async (_, path) => path.endsWith("page=1") ? Array.from({ length: 100 }, (_, i) => pull({ number: i + 1 })) : [pull({ number: 101 })]);
    expect(await discover(eventName, event({ [eventName]: { head_sha: head, pull_requests: [] }, sha: head }), api)).toHaveLength(101);
    expect(api).toHaveBeenCalledTimes(2);
  });
  it("legacy requested/suite ingress adds no discovery/API work", async () => {
    const api = vi.fn();
    expect(await discover("workflow_run", event({ action: "requested" }), api)).toEqual([]);
    expect(await discover("check_suite", event({ action: "completed" }), api)).toEqual([]);
    expect(api).not.toHaveBeenCalled();
  });
  it("ignores own workflow completions, foreign heads and old-head PR associations", async () => {
    const api = vi.fn(async () => [pull({ head: { sha: "b".repeat(40) } })]);
    for (const path of [".github/workflows/review-labels.yml", ".github/workflows/self-review-labels.yml@main"]) expect(await discover("workflow_run", event({ workflow_run: { path } }), api)).toEqual([]);
    expect(api).not.toHaveBeenCalled();
    expect(await discover("workflow_run", event({ workflow_run: { head_repository: { full_name: "fork/repo" } } }), api)).toEqual([]);
    expect(await discover("status", event({ sha: head }), api)).toEqual([]);
  });
  it("validates identities, bounds pagination and does not treat access failures as empty", async () => {
    await expect(discover("status", event({ sha: "bad" }))).rejects.toThrow("head");
    await expect(discover("status", { repository: { full_name: "wrong/repo" }, sha: head })).rejects.toThrow("untrusted");
    await expect(discover("check_run", event({ check_run: { head_sha: head } }), vi.fn(async () => null))).rejects.toThrow("listing");
    await expect(discover("status", event({ sha: head }), vi.fn(async () => { throw new Error("denied"); }))).rejects.toThrow("denied");
    await expect(discover("status", event({ sha: head }), vi.fn(async () => Array.from({ length: 100 }, () => pull())))).rejects.toThrow("pagination limit");
  });
  it("opt-out precedes API reads and runner token requirements", async () => {
    const api = vi.fn();
    expect(await discover("status", {}, api, { enabled: "FALSE" })).toEqual([]);
    expect(await runLabelAutomation({ api, environment: { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "status", LABELS_OPERATION: "ready", DELIVERY_LABELS_ENABLED: "false" } })).toMatchObject({ disposition: "disabled" });
    expect(api).not.toHaveBeenCalled();
  });
  it("own writes do not mint approval and invalid event-to-PR associations cannot mutate", async () => {
    const api = vi.fn(async () => []);
    const environment = { GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: repository, GITHUB_EVENT_NAME: "pull_request_target", LABELS_OPERATION: "ready", LABELS_APP_SLUG: "delivery", LABELS_APP_TOKEN: "token", GH_TOKEN: "token", READINESS_PR_NUMBER: "99" };
    expect(await runLabelAutomation({ api, environment, event: event({ action: "labeled", sender: { login: "delivery[bot]" }, pull_request: pull() }) })).toMatchObject({ disposition: "own-write" });
    await expect(runLabelAutomation({ api, environment, event: event({ action: "edited", pull_request: pull() }) })).rejects.toThrow("not associated");
    expect(api).not.toHaveBeenCalled();
  });
  it("old labeled-only subscription and delivery push events retain their documented partial behavior", async () => {
    expect(await discover("pull_request_target", event({ action: "labeled", pull_request: pull() }))).toEqual([1]);
    expect(await discover("pull_request_target", event({ action: "synchronize", pull_request: pull() }))).toEqual([1]);
    const delivery = parse(await readFile(".github/workflows/delivery.yml", "utf8"));
    expect(delivery.jobs.readiness.if).toBe("github.event_name == 'pull_request_target' && github.event.action == 'synchronize'");
    // Regression: MyConfigs run 47124908395 minted a valid write App token,
    // but its separate evidence GITHUB_TOKEN had Contents/Metadata only.
    expect(delivery.jobs.readiness.permissions).toEqual({ contents: "read", "pull-requests": "read" });
    expect(parse(await readFile("templates/delivery-caller.yml", "utf8")).permissions).toEqual({ contents: "write", "pull-requests": "read" });
    expect(delivery.jobs.readiness.concurrency.group).not.toBe(delivery.jobs["review-label-cleanup"].concurrency.group);
    expect(JSON.stringify(delivery.jobs.readiness)).not.toContain("LABELS_OPERATION: ready");
    for (const job of [delivery.jobs.readiness, ...Object.values(parse(await readFile(".github/workflows/review-labels.yml", "utf8")).jobs)] as any[]) {
      expect(job["continue-on-error"]).toBe(true);
      expect(job.steps[0].with).toMatchObject({ repository: "timurproko/MyWorkflows", ref: "${{ inputs.tools_ref }}", "persist-credentials": false });
      expect(JSON.stringify(job)).not.toMatch(/download-artifact|pull_request.head.ref/);
    }
  });
});
