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

describe("advisory label-sync scheduling", () => {
  it("serializes repository-wide definition writes without making manual reports enter that queue", async () => {
    const { jobs } = parse(await load(sharedPath));
    const concurrency = jobs["label-sync"].concurrency;
    const group = (event_name: string, run_id: string, dry_run = false) => {
      const expression = concurrency.group.match(/\$\{\{\s*(.*?)\s*\}\}/)?.[1];
      if (!expression) return concurrency.group;
      return concurrency.group.replace(/\$\{\{.*?\}\}/, String(runInNewContext(expression, {
        github: { event_name, run_id }, inputs: { dry_run },
      })));
    };
    const merge = group("pull_request_target", "50626646261");
    expect(group("workflow_run", "50626655159")).toBe(merge);
    expect(group("workflow_dispatch", "50626655159")).toBe(merge);
    expect(concurrency["cancel-in-progress"]).toBe(false);
    expect(group("workflow_dispatch", "50626646261", true)).not.toBe(merge);
    expect(group("workflow_dispatch", "50626655159", true)).not.toBe(group("workflow_dispatch", "50626646261", true));
  });

  it("keeps sync isolated, advisory, least-privileged and out of every required job dependency", async () => {
    const workflow = await load(sharedPath);
    const section = job(workflow, "label-sync");
    expect(section).toContain("    continue-on-error: true");
    expect(section).not.toMatch(/^    needs:/m);
    expect(section).toContain("permission-pull-requests: write");
    expect(section).not.toMatch(/permission-(contents|issues|workflows): write/);
    expect(section).toContain("vars.DELIVERY_LABELS_ENABLED != 'false'");
    expect(section).toContain("github.event_name == 'workflow_dispatch' && inputs.dry_run");
    for (const name of ["finalize", "check", "refresh", "branch-cleanup", "review-label-cleanup"]) {
      expect(job(workflow, name)).not.toMatch(/^    needs:.*label-sync/m);
    }
    const protection = JSON.parse(await load(".github/protection.json"));
    expect(JSON.stringify(protection)).not.toContain("Sync the base labels");
  });
});

describe("label-only delivery events", () => {
  it.each(["labeled", "unlabeled"])("skips every existing delivery job on %s for both PR event types", async action => {
    const workflow = await load(sharedPath);
    for (const eventName of ["pull_request", "pull_request_target"]) {
      for (const name of ["finalize", "check", "refresh", "branch-cleanup", "label-sync", "review-label-cleanup", "diagnostics", "readiness"]) {
        expect(enabled(job(workflow, name), action, eventName), name).toBe(false);
      }
      expect(enabled(job(await load(labelsPath), "review-label-reconciliation"), action, eventName, {}, "skipped")).toBe(false);
    }
  });

  it.each(["opened", "synchronize", "reopened", "ready_for_review", "converted_to_draft", "edited"])("keeps definition syncing off PR checks on %s without skipping the required gate", async action => {
    const workflow = await load(sharedPath);
    for (const name of ["finalize", "check", "diagnostics"]) expect(enabled(job(workflow, name), action), name).toBe(true);
    for (const eventName of ["pull_request", "pull_request_target"]) {
      expect(enabled(job(workflow, "label-sync"), action, eventName)).toBe(false);
    }
  });

  it.each(["auto_merge_enabled", "auto_merge_disabled"])("replaces the required check on the same head after %s, without running any writers", async action => {
    const workflow = await load(sharedPath);
    const section = job(workflow, "check");
    expect(enabled(section, action, "pull_request_target", {}, "skipped")).toBe(true);
    expect(section).toContain("DELIVERY_PR_ACTION: ${{ github.event.action }}");
    expect(section).toContain("DELIVERY_EXPECTED_HEAD: ${{ github.event.pull_request.head.sha }}");
    for (const name of ["finalize", "refresh", "branch-cleanup", "label-sync", "review-label-cleanup", "diagnostics", "readiness"]) {
      expect(enabled(job(workflow, name), action), name).toBe(false);
    }
  });

  it("retains closure cleanup, merged refresh, manual reconciliation and forwarded workflow completion", async () => {
    const workflow = await load(sharedPath);
    for (const name of ["refresh", "branch-cleanup", "label-sync", "review-label-cleanup", "diagnostics"]) {
      expect(enabled(job(workflow, name), "closed", "pull_request_target", { event: {
        action: "closed", repository: { default_branch: "main" }, pull_request: { state: "closed", merged: true, base: { ref: "main" } },
      } }), name).toBe(true);
    }
    for (const name of ["finalize", "label-sync"]) expect(enabled(job(workflow, name), "", "workflow_dispatch"), name).toBe(true);
    expect(enabled(job(workflow, "refresh"), "completed", "workflow_run")).toBe(true);
    expect(enabled(job(workflow, "check"), "closed")).toBe(false);
  });

  it("does not sync definitions when a PR is closed unmerged or merged into a topic branch", async () => {
    const sync = job(await load(sharedPath), "label-sync");
    expect(enabled(sync, "closed", "pull_request_target", { event: {
      action: "closed", repository: { default_branch: "main" }, pull_request: { state: "closed", merged: false, base: { ref: "main" } },
    } })).toBe(false);
    expect(enabled(sync, "closed", "pull_request_target", { event: {
      action: "closed", repository: { default_branch: "main" }, pull_request: { state: "closed", merged: true, base: { ref: "feature/delivery-story-descriptions" } },
    } })).toBe(false);
  });

  it("syncs on forwarded completions only for the calling repository's default branch", async () => {
    const sync = job(await load(sharedPath), "label-sync");
    const forwarded = (action: string, head_branch: string, full_name = "timurproko/xrbuild") => enabled(sync, action, "workflow_run", {
      repository: "timurproko/xrbuild",
      event: { action, repository: { default_branch: "main" }, workflow_run: { head_branch, head_repository: { full_name } } },
    });
    expect(forwarded("completed", "main")).toBe(true);
    expect(forwarded("in_progress", "main")).toBe(false);
    expect(forwarded("completed", "fix/honor-the-first-retry")).toBe(false);
    expect(forwarded("completed", "main", "contributor/xrbuild")).toBe(false);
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
    for (const name of ["finalize", "check", "refresh", "branch-cleanup", "label-sync", "review-label-cleanup"]) {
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
