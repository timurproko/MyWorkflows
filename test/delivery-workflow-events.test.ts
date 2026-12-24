import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { readinessCandidates } from "../scripts/ready-label-events.mjs";

const load = async (path: string) => (await readFile(path, "utf8")).replace(/\r\n/g, "\n");
const sharedPath = ".github/workflows/delivery.yml";
const labelsPath = ".github/workflows/review-labels.yml";

function job(workflow: string, name: string): string {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  if (start < 0) throw new Error(`Missing job ${name}`);
  const rest = workflow.slice(start + 1);
  const next = rest.search(/\n  [a-z][\w-]*:\n/);
  return next < 0 ? rest : rest.slice(0, next);
}

// These fixture conditions use the JS-compatible subset of GitHub expressions.
// Evaluate the actual job guard, not a separately maintained model of its behavior.
function enabled(section: string, action: string, eventName = "pull_request_target", overrides = {}, dependency = "success", isCancelled = false): boolean {
  const lines = section.split("\n");
  const index = lines.findIndex(line => line.startsWith("    if: "));
  if (index < 0) throw new Error("Expected an explicit job event guard");
  let expression = lines[index].slice("    if: ".length);
  if (expression === ">-") {
    expression = "";
    for (const line of lines.slice(index + 1)) {
      if (!line.startsWith("      ")) break;
      expression += ` ${line.trim()}`;
    }
  }
  return Boolean(runInNewContext(expression, {
    inputs: {}, vars: {}, always: () => true, cancelled: () => isCancelled,
    needs: { finalize: { result: dependency }, discover: { result: dependency, outputs: { numbers: dependency === "success" ? "[1]" : "[]" } }, capture: { result: "skipped", outputs: {} } },
    github: {
      event_name: eventName,
      event: {
        action, repository: { default_branch: "main" },
        pull_request: { state: "open", draft: false, merged: false, base: { ref: "main" }, user: { login: "maintainer" } },
      },
      ...overrides,
    },
  }));
}

describe("Delivery job graph", () => {
  it("keeps CI and Delivery label-free while retaining the required gate after finalization", async () => {
    const delivery = parse(await load(sharedPath));
    const ci = parse(await load(".github/workflows/test.yml"));
    expect(Object.keys(delivery.jobs).sort()).toEqual(["branch-cleanup", "check", "diagnostics", "finalize", "refresh"]);
    expect(delivery.jobs.check).toMatchObject({ name: "Delivery check", needs: "finalize" });
    expect(Object.keys(ci.jobs)).toEqual(["test"]);
    for (const graph of [delivery, ci]) {
      for (const job of Object.values(graph.jobs) as { uses?: string; steps?: { run?: string; uses?: string }[] }[]) {
        expect(job.uses).toBeUndefined();
        for (const step of job.steps ?? []) expect(step.run ?? "").not.toMatch(/run-label-automation|capture-ready-labels/);
      }
    }
  });
});

describe("label-only delivery events", () => {
  it.each(["labeled", "unlabeled"])("skips every existing delivery job on %s for both PR event types", async action => {
    const workflow = await load(sharedPath);
    for (const eventName of ["pull_request", "pull_request_target"]) {
      for (const name of ["finalize", "check", "refresh", "branch-cleanup", "diagnostics"]) {
        expect(enabled(job(workflow, name), action, eventName), name).toBe(false);
      }
      expect(enabled(job(await load(labelsPath), "review-label-reconciliation"), action, eventName, {}, "skipped")).toBe(false);
    }
  });

  it.each(["opened", "synchronize", "reopened", "ready_for_review", "converted_to_draft", "edited"])("keeps PR promotion and the required gate running on %s, without the advisory health job", async action => {
    const workflow = await load(sharedPath);
    for (const name of ["finalize", "check"]) expect(enabled(job(workflow, name), action), name).toBe(true);
    expect(enabled(job(workflow, "diagnostics"), action), "diagnostics").toBe(false);
  });

  it.each(["auto_merge_enabled", "auto_merge_disabled"])("replaces the required check on the same head after %s, without running any writers", async action => {
    const workflow = await load(sharedPath);
    const section = job(workflow, "check");
    expect(enabled(section, action, "pull_request_target", {}, "skipped")).toBe(true);
    expect(section).toContain("DELIVERY_PR_ACTION: ${{ github.event.action }}");
    expect(section).toContain("DELIVERY_EXPECTED_HEAD: ${{ github.event.pull_request.head.sha }}");
    for (const name of ["finalize", "refresh", "branch-cleanup", "diagnostics"]) {
      expect(enabled(job(workflow, name), action), name).toBe(false);
    }
  });

  it("retains branch cleanup, merged refresh, manual reconciliation and forwarded workflow completion", async () => {
    const workflow = await load(sharedPath);
    for (const name of ["refresh", "branch-cleanup", "diagnostics"]) {
      expect(enabled(job(workflow, name), "closed", "pull_request_target", { event: {
        action: "closed", repository: { default_branch: "main" }, pull_request: { state: "closed", merged: true, base: { ref: "main" } },
      } }), name).toBe(true);
    }
    expect(enabled(job(workflow, "finalize"), "", "workflow_dispatch")).toBe(true);
    expect(enabled(job(workflow, "refresh"), "completed", "workflow_run")).toBe(true);
    expect(enabled(job(workflow, "check"), "closed")).toBe(false);
  });

  it("orders the required gate after finalization without skip-success on a refused or Dependabot candidate", async () => {
    const workflow = await load(sharedPath);
    const section = job(workflow, "check");
    expect(section).toContain("    needs: finalize");
    expect(section).toContain("always() && !cancelled()");
    expect(section).not.toContain("needs.finalize.result == 'success'");
    expect(section).toContain("cancel-in-progress: true");
    expect(job(workflow, "finalize")).toContain("cancel-in-progress: false");
    // The guard is independent of the dependency result, including intentionally skipped Dependabot finalization.
    for (const result of ["success", "failure", "skipped"]) {
      expect(enabled(section, "synchronize", "pull_request_target", { event: {
        action: "synchronize", repository: { default_branch: "main" },
        pull_request: { draft: false, base: { ref: "main" }, user: { login: "dependabot[bot]" } },
      } }, result), result).toBe(true);
    }
    expect(enabled(section, "synchronize", "pull_request_target", {}, "success", true)).toBe(false);
  });

  it("keeps policy/base-health diagnostics advisory, read-only and independent of merge gates", async () => {
    const workflow = await load(sharedPath);
    const section = job(workflow, "diagnostics");
    expect(section).toContain("continue-on-error: true");
    expect(section).toContain("contents: read");
    expect(section).toContain("GITHUB_TOKEN: ${{ github.token }}");
    expect(section).toContain("ref: ${{ inputs.tools_ref }}");
    expect(section).not.toMatch(/app_private_key|permission-.*: write|actions: write|needs:/);
    for (const name of ["finalize", "check", "refresh"]) expect(job(workflow, name)).not.toMatch(/needs:.*diagnostics/);
    expect(enabled(section, "closed")).toBe(false);
    expect(enabled(section, "closed", "pull_request_target", { event: {
      action: "closed", repository: { default_branch: "main" }, pull_request: { state: "closed", merged: true, base: { ref: "main" } },
    } })).toBe(true);
    expect(enabled(section, "", "workflow_dispatch")).toBe(true);
    expect(enabled(section, "completed", "workflow_run")).toBe(true);
    expect(await load(".github/protection.json")).not.toContain("default-branch health");
    expect(job(workflow, "check")).toContain("npm ci --ignore-scripts --omit=dev");
    expect(job(workflow, "refresh")).toContain("npm ci --ignore-scripts --omit=dev");
  });

  it("keeps delivery callers free of label actions so they cannot publish skipped required checks",  async () => {
    for (const path of ["templates/delivery-caller.yml", ".github/workflows/self-delivery.yml"]) {
      const workflow = await load(path);
      const types = workflow.match(/pull_request_target:\n    types: \[([^\]]+)\]/)?.[1].split(",").map(type => type.trim());
      expect(types).toEqual(["opened", "synchronize", "ready_for_review", "converted_to_draft", "reopened", "edited", "closed", "auto_merge_enabled", "auto_merge_disabled"]);
      expect(workflow).not.toMatch(/^concurrency:/m);
    }
    // Default pull_request actions are opened, synchronize and reopened, not labeled/unlabeled.
    expect(await load(".github/workflows/test.yml")).toMatch(/  pull_request:\n  push:/);
  });

  it("isolates the advisory reconciliation job with trusted tooling and a scoped token", async () => {
    const workflow = await load(sharedPath);
    const labels = await load(labelsPath);
    const section = job(labels, "review-label-reconciliation");
    expect(workflow).not.toContain("review-label-reconciliation:");
    expect(workflow).not.toContain("review-labels.yml");
    expect(labels.match(/^  [a-z][\w-]*:/gm)).toEqual(["  workflow_call:", "  discover:", "  capture:", "  review-label-reconciliation:"]);
    expect(section).toContain("    continue-on-error: true");
    expect(section).toContain("    needs: [discover, capture]");
    const concurrency = section.match(/^    concurrency:\n((?:      .*\n)+)/m)?.[1];
    expect(concurrency).toBeDefined();
    expect(concurrency).toContain("group: delivery-review-label-reconciliation-${{ github.repository }}-${{ matrix.pr }}");
    expect(concurrency).toMatch(/^      queue: max$/m);
    expect(concurrency).toMatch(/^      cancel-in-progress: false$/m);
    expect(section).toContain("repository: timurproko/MyWorkflows");
    expect(section).toContain("ref: ${{ inputs.tools_ref }}");
    expect(section).toContain("persist-credentials: false");
    expect(section).toContain("vars.DELIVERY_LABELS_ENABLED != 'false'");
    expect(section).toContain("permission-pull-requests: write");
    expect(section).not.toMatch(/permission-(contents|issues|workflows): write/);
    expect(section).toContain("GH_TOKEN: ${{ steps.review-labels-app.outputs.token }}");
    expect(section).toContain("LABELS_APP_TOKEN: ${{ steps.review-labels-app.outputs.token }}");
    expect(section).toContain("LABELS_OPERATION: ready");
    expect(section).toContain("READINESS_READ_TOKEN: ${{ github.token }}");
    expect(section).not.toMatch(/head.sha|user.login/);
    expect(section).toContain("github.event.sender.login == 'openspec-ci[bot]'");
    for (const name of ["finalize", "check", "refresh", "branch-cleanup"]) {
      expect(job(workflow, name)).not.toMatch(/^    needs:.*review-label-reconciliation/m);
    }
    expect(await load(".github/protection.json")).not.toContain("Reconcile managed review labels (advisory)");
  });

  it("discovers valid PR lifecycle events including closed/late additions without trusting stage state", async () => {
    for (const action of ["labeled", "unlabeled", "synchronize", "closed", "reopened", "edited", "converted_to_draft"]) {
      for (const state of ["open", "closed"]) expect(await readinessCandidates({ repository: "owner/repo", eventName: "pull_request_target",
        event: { action, repository: { full_name: "owner/repo" }, pull_request: { number: 1, state, head: { sha: "a".repeat(40) }, base: { repo: { full_name: "owner/repo" } } } } })).toEqual([1]);
    }
    await expect(readinessCandidates({ repository: "owner/repo", eventName: "push", event: {} })).rejects.toThrow("untrusted");
  });

  it("preserves separate repository label-definition events", async () => {
    const reference = await load(".github/workflows/reference-labels.yml");
    expect(reference).toContain("  label:\n    types: [edited, created, deleted]");
    expect(reference).toContain("github.event_name == 'label' || inputs.apply");
  });
});

// Intent: the shared review-labels graph must not hold runners for events that cannot change readiness (XR2-521 follow-up).
describe("advisory review-labels runner use", () => {
  const prEvent = (action: string, extra = {}) => ({ action, repository: { default_branch: "main" },
    pull_request: { state: "open", draft: false, merged: false, base: { ref: "main" }, user: { login: "maintainer" } }, ...extra });

  it("skips discovery before a runner on a title-only edit and keeps body and base edits", async () => {
    const discover = job(await load(labelsPath), "discover");
    expect(enabled(discover, "edited", "pull_request_target", { event: prEvent("edited", { changes: { title: { from: "old" } } }) })).toBe(false);
    expect(enabled(discover, "edited", "pull_request_target", { event: prEvent("edited", { changes: { body: { from: "" } } }) })).toBe(true);
    expect(enabled(discover, "edited", "pull_request_target", { event: prEvent("edited", { changes: { base: { ref: { from: "dev" } } } }) })).toBe(true);
    expect(enabled(discover, "synchronize", "pull_request_target")).toBe(true);
  });

  it("captures evidence only when a review label is asked for", async () => {
    const { captureWanted } = await import("../scripts/discover-ready-labels.mjs");
    const withLabels = (action: string, names: string[], label?: string) => ({ action, label: label && { name: label },
      pull_request: { labels: names.map(name => ({ name })) } });
    expect(await captureWanted(withLabels("synchronize", ["bug"]))).toBe(false);
    expect(await captureWanted(withLabels("synchronize", ["ready"]))).toBe(false);
    expect(await captureWanted(withLabels("synchronize", ["bug", "review"]))).toBe(true);
    expect(await captureWanted(withLabels("synchronize", ["approved"]))).toBe(true);
    expect(await captureWanted(withLabels("synchronize", ["🤖 Under review"]))).toBe(true);
    expect(await captureWanted(withLabels("labeled", ["approved"], "approved"))).toBe(true);
    expect(await captureWanted(withLabels("labeled", ["review"], "review"))).toBe(false);
    expect(await captureWanted(withLabels("edited", ["review"]))).toBe(false);
  });
});
