import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { deliveryText } from "../scripts/story-description.mjs";

const load = async (path: string) => (await readFile(path, "utf8")).replace(/\r\n/g, "\n");
const sharedPath = ".github/workflows/delivery.yml";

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
    // GitHub's contains() ignores case and casts a missing value to an empty string.
    contains: (search: unknown, item: unknown) => Array.isArray(search) ? search.includes(item)
      : String(search ?? "").toLowerCase().includes(String(item ?? "").toLowerCase()),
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
    }
  });

  it.each(["opened", "synchronize", "reopened", "ready_for_review", "converted_to_draft"])("keeps PR promotion and the required gate running on %s, without the advisory health job", async action => {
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
});

// Intent: an edit schedules only the jobs its changed fields need. Promotion and finalization must not hold the required
// check behind a second runner wait when the edit cannot change them, and the check itself must still run on every edit.
describe("pull request edits", () => {
  // A published story whose author sections link an OpenSpec change (its Automation fence arrives escaped).
  const linkedStory = readFileSync("test/fixtures/story-description/published.md", "utf8");
  // The same delivery as a plain description, the layout a repository using OpenSpec requires.
  const linkedPlain = deliveryText(linkedStory);
  // The same story without the author's delivery sections, as it is published where no change is linked.
  const unlinkedStory = linkedStory.slice(0, linkedStory.indexOf("## Proposal")) + linkedStory.slice(linkedStory.indexOf("### Risk"));
  const earlierStory = unlinkedStory.slice(0, unlinkedStory.indexOf("## Checked"));
  const edit = (changes: object, pull: { body: string; draft?: boolean }) => ({ event: {
    action: "edited", changes, repository: { default_branch: "main" },
    pull_request: { state: "open", draft: false, merged: false, base: { ref: "main" }, user: { login: "maintainer" }, ...pull },
  } });
  const jobs = async (event: ReturnType<typeof edit>) => {
    const workflow = await load(sharedPath);
    const finalize = enabled(job(workflow, "finalize"), "edited", "pull_request_target", event);
    const check = enabled(job(workflow, "check"), "edited", "pull_request_target", event, finalize ? "success" : "skipped");
    return { finalize, check };
  };

  it("runs only the required check on a title edit, even where the body links a change", async () => {
    await expect(jobs(edit({ title: { from: "fix(hands): count pinches" } }, { body: linkedPlain })))
      .resolves.toEqual({ finalize: false, check: true });
    await expect(jobs(edit({ title: { from: "fix(hands): count pinches" } }, { body: unlinkedStory, draft: true })))
      .resolves.toEqual({ finalize: false, check: true });
  });

  it("runs only the required check on a body edit of a ready pull request that names no OpenSpec before or after", async () => {
    await expect(jobs(edit({ body: { from: earlierStory } }, { body: unlinkedStory }))).resolves.toEqual({ finalize: false, check: true });
    await expect(jobs(edit({ title: { from: "fix(hands): count pinches" }, body: { from: earlierStory } }, { body: unlinkedStory })))
      .resolves.toEqual({ finalize: false, check: true });
  });

  it.each([
    ["links a change in the plain layout", unlinkedStory, linkedPlain],
    ["links a change in a story's escaped layout", unlinkedStory, linkedStory],
    ["removes the link", linkedPlain, unlinkedStory],
    ["keeps the link", linkedPlain, linkedStory],
  ])("runs finalization and the required check when a body edit %s", async (_, from, body) => {
    await expect(jobs(edit({ body: { from } }, { body }))).resolves.toEqual({ finalize: true, check: true });
  });

  it("runs promotion and the required check on a draft's body edit", async () => {
    await expect(jobs(edit({ body: { from: earlierStory } }, { body: unlinkedStory, draft: true })))
      .resolves.toEqual({ finalize: true, check: true });
  });

  it("runs finalization and the required check when the edit changes the target", async () => {
    await expect(jobs(edit({ base: { ref: { from: "release" }, sha: { from: "0".repeat(40) } } }, { body: unlinkedStory })))
      .resolves.toEqual({ finalize: true, check: true });
  });
});
