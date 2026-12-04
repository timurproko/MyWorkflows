import { readFile } from "node:fs/promises";
import { parse } from "yaml";
import { describe, expect, it, vi } from "vitest";
import replay from "./fixtures/ready-label/xrbuild-122-capture-unavailable.json";
import { captureCommand, captureFailureNotice } from "../scripts/capture-ready-labels.mjs";
import { captureReadyEvidence, CaptureEvidenceUnavailable } from "../scripts/ready-label-capture.mjs";
import { createLabelApi } from "../scripts/label-api.mjs";
import { loadBaseLabels } from "../scripts/repository-labels.mjs";
import { reviewBlockers, selectApproval } from "../scripts/ready-label-policy.mjs";

const environment = { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "pull_request_target", GITHUB_REPOSITORY: replay.repository,
  LABELS_APP_TOKEN: "private-token", GH_TOKEN: "private-token", LABELS_APP_SLUG: "openspec-ci",
  READINESS_PR_NUMBER: String(replay.number), GITHUB_RUN_ID: String(replay.run.id) };
function fixture() {
  const event = structuredClone(replay.event), comments: any[] = [];
  const api = vi.fn(async (method: string, path: string, body?: any): Promise<any> => {
    if (method === "GET" && path.includes("/events?")) return structuredClone(replay.events);
    if (method === "GET" && path.includes("/permission")) return { permission: "admin" };
    if (method === "GET" && path.includes("/comments?")) return structuredClone(comments);
    if (method === "POST" && path.endsWith("/comments")) { comments.push({ user: { type: "Bot", login: "openspec-ci[bot]" }, ...body }); return {}; }
    throw new Error("unexpected API call (never print this raw exception)");
  });
  const output = vi.fn(async () => {}), report = vi.fn();
  const command = () => captureCommand(environment, { api, event, output, report });
  const options = { repository: replay.repository, number: replay.number, event, api, botLogin: "openspec-ci[bot]", sourceId: replay.run.id };
  return { event, comments, api, output, report, command, options };
}

describe("immutable capture unavailable is advisory, not a failed App write", () => {
  it("replays PR 122's exact timestamp mismatch without backfilling an approval head", async () => {
    const f = fixture();
    await expect(captureReadyEvidence(f.options)).rejects.toMatchObject({ code: "READINESS_READ_UNAVAILABLE",
      message: expect.stringContaining("no unique actor/label event at pull_request.updated_at") });
    expect(await f.command()).toMatchObject({ disposition: "capture-unavailable" });
    expect(f.report.mock.calls.flat().join("\n")).toContain("::notice::Readiness evidence capture unavailable");
    expect(f.report.mock.calls.flat().join("\n")).toContain("no unique actor/label event at pull_request.updated_at");
    expect(f.output).toHaveBeenCalledWith("cleanup=true\n"); // never normal writer admission
    expect(f.api.mock.calls.every(([method]) => method === "GET")).toBe(true);
    expect(f.comments).toEqual([]);
    const manifest = await loadBaseLabels();
    expect(reviewBlockers({ events: replay.events.slice(0, 2), reviews: [], manifest, botLogin: "openspec-ci[bot]" }).changesRequested).toBe(true);
    expect(reviewBlockers({ events: replay.events, reviews: [], manifest, botLogin: "openspec-ci[bot]" }).changesRequested).toBe(false);
    expect(selectApproval({ records: [], events: replay.events, reviews: [], manifest, botLogin: "openspec-ci[bot]" })).toBeNull();
  });
  it.each([401, 403, 429, 500, undefined])("names the exact sanitized failed source request (%s) and leaves no failed command", async status => {
    const f = fixture();
    const reader = createLabelApi({ credentialRole: "readiness-evidence", token: "never-log-me", maxRetries: 0, report: f.report,
      request: async () => ({ status, headers: { "x-github-request-id": "ABC:123", "retry-after": "60" }, body: '{"message":"secret API body"}' }) });
    // The injected API shares the read/write surface, but only GET can be reached.
    const result = await captureCommand(environment, { api: reader, event: f.event, output: f.output, report: f.report });
    expect(result.disposition).toBe("capture-unavailable");
    const notice = f.report.mock.calls.flat().join("\n");
    expect(notice).toContain(`GET repos/timurproko/xrbuild/issues/122/events?per\\u005fpage=100\\u0026page=1`);
    expect(notice).toContain("credential=readiness-evidence");
    if (status) expect(notice).toContain(`HTTP ${status}`);
    expect(notice).toContain("x-github-request-id=ABC:123");
    expect(notice).not.toMatch(/never-log-me|secret API body|::warning::/);
    expect(f.output).toHaveBeenCalledWith("cleanup=true\n");
  });
  it("reports malformed successful read responses by their trusted route, not their body", async () => {
    const f = fixture();
    const reader = createLabelApi({ request: async () => ({ status: 200, body: "private invalid JSON" }) });
    const result = await captureCommand(environment, { api: reader, event: f.event, output: f.output, report: f.report });
    expect(result.reason).toContain("GET repos/timurproko/xrbuild/issues/122/events");
    expect(result.reason).not.toContain("private invalid JSON");
  });
  it.each([null, {}, [null], [[]]])("keeps malformed source pages advisory: %j", async page => {
    const f = fixture();
    const result = await captureCommand(environment, { api: async () => page, event: f.event, output: f.output, report: f.report });
    expect(result).toMatchObject({ disposition: "capture-unavailable", reason: expect.stringContaining("invalid capture events pagination") });
    expect(f.output).toHaveBeenCalledWith("cleanup=true\n");
  });
  it("an exact immutable match still captures once and admits the writer", async () => {
    const f = fixture(); f.event.pull_request.updated_at = replay.events.at(-1)!.created_at;
    expect(await f.command()).toMatchObject({ disposition: "captured", head: replay.head });
    expect(await f.command()).toMatchObject({ disposition: "captured", head: replay.head });
    expect(f.comments).toHaveLength(1);
    expect(f.output).toHaveBeenCalledWith("ok=true\n");
  });
  it.each([403, 429, 500, undefined])("keeps actual App POST failures (%s) actionable and sanitized", async status => {
    const f = fixture(); f.event.pull_request.updated_at = replay.events.at(-1)!.created_at;
    const original = f.api.getMockImplementation()!;
    f.api.mockImplementation(async (method, path, body) => {
      if (method === "POST") throw Object.assign(new Error("private-token: raw subprocess diagnostic"), { status });
      return original(method, path, body);
    });
    let failure: any;
    try { await f.command(); } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(CaptureEvidenceUnavailable);
    const notice = captureFailureNotice(failure);
    expect(notice).toContain("::warning::Readiness evidence capture failed");
    expect(notice).toContain("POST repos/timurproko/xrbuild/issues/122/comments");
    expect(notice).toContain("credential=delivery-app");
    if (status) expect(notice).toContain(`HTTP ${status}`);
    expect(notice).not.toMatch(/private-token|raw subprocess diagnostic/);
    expect(f.output).not.toHaveBeenCalled();
  });
  it("a captured later push keeps its immutable head even after the mutable PR advances", async () => {
    const f = fixture(); f.event.action = "synchronize";
    f.event.pull_request.updated_at = "2026-12-04T12:00:00Z";
    f.event.pull_request.head.sha = "b".repeat(40);
    expect(await f.command()).toMatchObject({ disposition: "captured", kind: "push", head: "b".repeat(40) });
    expect(f.comments[0].body).toContain("delivery-push-v1");
    expect(f.comments[0].body).not.toContain(replay.head);
  });
  it("the workflow does not overwrite unavailable capture with unconditional success output", async () => {
    const workflow = parse(await readFile(".github/workflows/review-labels.yml", "utf8"));
    const persist = workflow.jobs.capture.steps.find((step: any) => step.id === "persist");
    expect(persist.run).toBe("node scripts/capture-ready-labels.mjs");
    expect(workflow.jobs.capture.outputs.ok).toBe("${{ steps.persist.outputs.ok }}");
    expect(workflow.jobs["review-label-reconciliation"].if).toContain("needs.capture.outputs.ok == 'true'");
  });
  it("never logs arbitrary thrown messages on the CLI failure boundary", () => {
    expect(captureFailureNotice(new Error("private-token\n::error::injected"))).not.toContain("private-token");
    expect(captureFailureNotice(new Error("trusted App capture required"))).toContain("trusted App capture required");
  });
});
