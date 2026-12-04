import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { parse } from "yaml";
import { describe, expect, it, vi } from "vitest";
import replay from "./fixtures/ready-label/xrbuild-122-capture-unavailable.json";
import { captureCommand } from "../scripts/capture-ready-labels.mjs";
import { automationMain } from "../scripts/run-label-automation.mjs";
import { createLabelApi } from "../scripts/label-api.mjs";
import { loadBaseLabels } from "../scripts/repository-labels.mjs";

const expression = (value: string, context: any) => runInNewContext(value.replace(/^\$\{\{\s*|\s*\}\}$/g, ""), context);

async function runWorkflow({ failDelete = false, missingDelete = false, stillAssigned = false, churn = false, approval = false } = {}) {
  const workflow = parse(await readFile(".github/workflows/review-labels.yml", "utf8"));
  const manifest = await loadBaseLabels();
  manifest.labels["merge-ready"].previousNames = ["old-ready"];
  const labels = [manifest.labels["merge-ready"].name, "old-ready", "approved", "unrelated"];
  const event = structuredClone(replay.event);
  if (!approval) { event.action = "synchronize"; event.pull_request.head.sha = "b".repeat(40); }
  const environment = { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "pull_request_target", GITHUB_REPOSITORY: replay.repository,
    LABELS_APP_TOKEN: "private-token", GH_TOKEN: "private-token", LABELS_APP_SLUG: "openspec-ci",
    READINESS_PR_NUMBER: String(replay.number), GITHUB_RUN_ID: String(replay.run.id) };
  const source = vi.fn(async (_method, path) => {
    if (path.includes("/events?")) return replay.events;
    if (path.includes("/comments?")) throw Object.assign(new Error("source credential denied"), { status: 403 });
    throw new Error("unexpected certification request");
  });
  const outputs: Record<string, string> = {}, notices: string[] = [];
  expect(workflow.jobs.capture.steps.find((step: any) => step.id === "persist").run).toBe("node scripts/capture-ready-labels.mjs");
  const result = await captureCommand(environment, { api: source, event, report: (message: string) => notices.push(message),
    output: async (value: string) => { const [key, content] = value.trim().split("="); outputs[key] = content; } });
  const jobOutputs = Object.fromEntries(Object.entries(workflow.jobs.capture.outputs).map(([key, value]) =>
    [key, expression(value as string, { steps: { persist: { outputs } } })]));
  const context = { needs: { discover: { result: "success", outputs: { numbers: "[122]" } }, capture: { result: "success", outputs: jobOutputs } },
    vars: {}, github: { event_name: "pull_request_target", event }, always: () => true, cancelled: () => false };
  const job = workflow.jobs["review-label-reconciliation"];
  const admitted = Boolean(expression(job.if, context));
  const step = job.steps.find((step: any) => step.env?.LABELS_OPERATION === "ready");
  expect(step.run).toBe("node scripts/run-label-automation.mjs");
  const cleanupOnly = step.env.READINESS_CLEANUP_ONLY && String(expression(step.env.READINESS_CLEANUP_ONLY, context));
  const request = vi.fn(async ({ method, path }) => {
    if (method === "GET" && path.endsWith("/pulls/122")) return { status: 200, body: { number: 122, state: "open",
      head: { sha: churn ? (request.mock.calls.length % 2 ? "a" : "b").repeat(40) : "b".repeat(40) },
      base: { ref: "main", repo: { full_name: replay.repository } } } };
    if (method === "GET" && path.includes("/labels?")) return { status: 200, body: labels.map(name => ({ name })) };
    if (method === "DELETE") {
      if (failDelete) return { status: 403, headers: { "x-github-request-id": "CLEANUP:403" }, body: '{"message":"private API body"}' };
      if (!stillAssigned) labels.splice(labels.indexOf(decodeURIComponent(path.split("/labels/")[1])), 1);
      return { status: missingDelete ? 404 : 204 };
    }
    throw new Error("cleanup attempted certification or a non-Ready write");
  });
  const api = createLabelApi({ credentialRole: "delivery-app", token: "private-token", request, report: (message: string) => notices.push(message) });
  const exitCode = admitted ? await automationMain({ api, manifest, event, report: (message: string) => notices.push(message),
    environment: { ...environment, LABELS_OPERATION: step.env.LABELS_OPERATION, READINESS_LIVE_STATE: step.env.READINESS_LIVE_STATE,
      READINESS_CLEANUP_ONLY: cleanupOnly } }) : undefined;
  return { result, outputs, admitted, cleanupOnly, exitCode, labels, source, request, notices, job,
    readyName: manifest.labels["merge-ready"].name };
}

describe("unavailable capture through the real workflow/output/runner boundary", () => {
  it.each([false, true])("runs only guarded stale-Ready cleanup after unavailable source; approval=%s", async approval => {
    const f = await runWorkflow({ approval });
    expect(f.result.disposition).toBe("capture-unavailable");
    expect(f.outputs).toEqual({ cleanup: "true" }); // no ok=true, no normal evaluation
    expect(f.admitted).toBe(true); expect(f.cleanupOnly).toBe("true");
    expect(f.job.concurrency.group).toBe("delivery-review-label-reconciliation-${{ github.repository }}-${{ matrix.pr }}");
    expect(f.exitCode).toBe(0); expect(f.labels).toEqual(["approved", "unrelated"]);
    expect(f.request.mock.calls.filter(([call]) => call.method === "DELETE")).toHaveLength(2);
    expect(f.request.mock.calls.every(([call]) => call.method === "DELETE" || call.path.endsWith("/pulls/122") || call.path.includes("/labels?"))).toBe(true);
    expect(f.notices.join("\n")).toContain("guarded stale-Ready cleanup completed; no approval head inferred or Ready certified");
  });
  it("keeps a real cleanup refusal red with its exact App request rather than skipping it", async () => {
    const f = await runWorkflow({ failDelete: true });
    expect(f.admitted).toBe(true); expect(f.exitCode).toBe(1);
    expect(f.request.mock.calls.some(([call]) => call.method === "DELETE")).toBe(true);
    expect(f.labels).toEqual([f.readyName, "old-ready", "approved", "unrelated"]);
    const notice = f.notices.join("\n");
    expect(notice).toContain("DELETE repos/timurproko/xrbuild/issues/122/labels/REDACTED");
    expect(notice).toContain("credential=delivery-app; HTTP 403");
    expect(notice).toContain("CLEANUP:403");
    expect(notice).not.toMatch(/private-token|private API body|cleanup completed/);
  });
  it("accepts a cleanup DELETE 404 only after confirmed access and exact assignment absence", async () => {
    const absent = await runWorkflow({ missingDelete: true });
    expect(absent.exitCode).toBe(0); expect(absent.labels).toEqual(["approved", "unrelated"]);
    const present = await runWorkflow({ missingDelete: true, stillAssigned: true });
    expect(present.exitCode).toBe(1);
    expect(present.labels).toEqual([present.readyName, "old-ready", "approved", "unrelated"]);
  });
  it("does not write across an unbounded changing-head cleanup snapshot", async () => {
    const f = await runWorkflow({ churn: true });
    expect(f.exitCode).toBe(1);
    expect(f.request.mock.calls.every(([call]) => call.method === "GET")).toBe(true);
    expect(f.notices.join("\n")).toContain("stale-Ready cleanup snapshot retry budget exhausted");
  });
});
