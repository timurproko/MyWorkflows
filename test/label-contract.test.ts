import { readFile, readdir } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { loadBaseLabels } from "../scripts/repository-labels.mjs";
import bootstrap from "./fixtures/bootstrap-labels.json";
const file = (path: string) => readFile(path, "utf8");
const guidance = ["README.md", "docs/delivery-labels.md", "skills/change-delivery/SKILL.md"];

describe("stable reference-driven label and runner contract", () => {
  it("documents fixed bootstrap examples separately from the mutable published palette", async () => {
    const manifest = await loadBaseLabels();
    expect(Object.keys(manifest.labels)).toEqual(["under-review", "review-approved", "merge-ready", "review-changes-needed"]);
    for (const path of guidance) {
      const text = await file(path);
      for (const [key, label] of Object.entries(bootstrap.labels) as [string, any][]) {
        expect(text).toContain(`\`${key}\``);
        expect(text).toContain(label.name);
        expect(text).toContain(`\`${label.color}\``);
        for (const name of label.previousNames) expect(text).toContain(name);
      }
      for (const term of ["empty description", "U+1F916", "one ordinary space", "variation selector", "previousNames", "version", "GitHub", "node id"]) expect(text).toContain(term);
      expect(text).toMatch(/(?:stable|permanently stable)/);
      expect(text).toMatch(/(?:omit|remove) the robot prefix/);
    }
  });
  it("documents default-branch runtime resolution, warned fallback and crew's bounded single-read exception", async () => {
    for (const path of guidance) {
      const text = (await file(path)).replace(/\s+/g, " ");
      expect(text).toContain("contents/labels/base.json");
      expect(text).toContain("application/vnd.github.raw+json");
      expect(text).toMatch(/[Oo]mitting `ref` resolves the default branch/);
      expect(text).toMatch(/(?:explicit|explicitly)/i);
      expect(text).toMatch(/(?:two-second timeout)/);
      expect(text).toMatch(/(?:warn|warned|warns)/i);
      expect(text).toMatch(/(?:silently|silent fallback)/);
    }
    const docs = await file("docs/delivery-labels.md");
    expect(docs).toContain("https://api.github.com/repos/timurproko/MyWorkflows/contents/labels/base.json");
    expect(docs).toContain("A runner **MAY use built-in defaults");
    expect(docs).toContain("may leave those assignments untouched");
    expect(docs).toContain("exactly one contents API read");
  });
  it("keeps role-based lifecycle, legacy cleanup and crew PR 7 limitations consistent", async () => {
    for (const path of guidance) {
      const text = (await file(path)).replace(/\s+/g, " ");
      for (const term of ["At review start", "before launching the reviewer", "APPROVE", "CHANGES NEEDED", "Verdicts are mutually exclusive", "without inventing a verdict", "current/historical", "advisory", "absence is not approval", "later commits were reviewed", "crew PR #7"]) expect(text).toContain(term);
      expect(text).toMatch(/stop, finish, observed death or abandonment/);
      expect(text).toContain("signed-in credential");
      expect(text).toMatch(/(?:heartbeat|lease)/);
    }
    const docs = await file("docs/delivery-labels.md");
    expect(docs).toMatch(/confirm access and absence/i);
    expect(docs).toContain("no time-based crash-expiry guarantee");
    expect(docs).toContain("historical PRs");
    expect(docs).toContain("DELETE /repos/{owner}/{repo}/issues/{pr}/labels/{URL-encoded-resolved-name}");
  });
  it("publishes all-role closure cleanup and separately authorized historical recovery", async () => {
    for (const path of guidance) {
      const text = (await file(path)).replace(/\s+/g, " ");
      expect(text).toContain("Closed/merged cleanup removes all four managed roles'");
      expect(text).toContain("current/historical assignments, including Approved and Ready aliases");
      expect(text).not.toContain("Approved stays as the record");
      expect(text).toMatch(/with or without (?:review|approval)/);
      expect(text).toContain("`7a9a01`");
      expect(text).toContain("`1a7f37`");
      expect(text).not.toContain("the review approved that commit and CI is green on that same commit");
      expect(text).toMatch(/[Rr]eopening never restores old approval\/assignments/);
      expect(text).toContain("delivery labels-sweep --repo owner/name");
      expect(text).toContain("read-only");
      expect(text).toContain("--apply");
      expect(text).toContain("separate named-repository authorization");
      expect(text).toContain("fresh report");
      expect(text).toMatch(/pag[i]?nat/);
      expect(text).not.toMatch(/clears only `under-review`|removes only `under-review`|preserves both verdict keys|both verdict keys' current\/historical assignments survive/);
    }
    const docs = await file("docs/delivery-labels.md");
    for (const term of ["explicit manual", "No verdict is added", "no definition is deleted", "before **each** removal", "all four roles' current/historical names", "not a frozen repository transaction", "earlier PRs may already have been cleaned", "final state read and DELETE", "not fetched by this local command"]) {
      expect(docs.toLowerCase()).toContain(term.toLowerCase());
    }
    expect(docs).not.toContain("including both verdicts");
    for (const name of ["base-labels", "verdict-labels", "label-rename", "labels-default-on"]) {
      const historical = await file(`docs/plans/${name}.md`);
      expect(historical).toContain("Historical plan:");
      expect(historical).toContain("superseded by [labels-clear-on-close]");
      expect(historical).toContain("current runner contract");
    }
    for (const name of await readdir(".github/workflows")) {
      if (!["review-label-sweep.yml", "self-review-label-sweep.yml"].includes(name)) {
        expect(await file(`.github/workflows/${name}`)).not.toMatch(/labels-sweep|review-label-sweep/);
      }
    }
    expect(await file("templates/delivery-caller.yml")).not.toMatch(/labels-sweep|review-label-sweep/);
  });
  it("documents protected reference publication, deletions, delay, safety limits and manual recovery", async () => {
    const docs = await file("docs/delivery-labels.md");
    for (const term of ["changes.name.from", "Created", "Deleted", "never deletes", "person merges", "pending", "delivery labels-reference --apply", "never labels or main", "last source read and PATCH", "exact reversion", "intermediate names", "idle", "workflow reference and matching `tools_ref`", "`tools_ref` defaults to `main`", "A workflow pin alone does not pin scripts", "pin tooling to the same old revision"]) expect(docs).toContain(term);
    for (const path of guidance) {
      const text = (await file(path)).replace(/\s+/g, " ");
      expect(text).toContain("enabled by default");
      expect(text).toContain("DELIVERY_LABELS_ENABLED=false");
      expect(text).toContain("case-insensitive, without whitespace");
      expect(text).toContain("Unset, empty, `true` and any other value");
      expect(text).toContain("Manual dry runs stay read-only");
      expect(text).toContain("tracking `main`");
      expect(text).toContain("matching `tools_ref`");
      expect(text).toContain("Pull requests write");
      expect(text).toMatch(/no added Issues/i);
    }
    expect(docs).toContain("` false ` does not");
    expect(docs).toContain("No label job is a prerequisite");
  });
  it("publishes advisory latest-addition exclusivity and its narrow caller subscription", async () => {
    for (const path of guidance) {
      const text = (await file(path)).replace(/\s+/g, " ");
      for (const term of ["review-label-reconciliation", "current/historical", "bot", "person", "event-id", "timestamps", "Closed/merged", "Ready", "test triggers", "non-atomic", "read/DELETE", "xrbuild"]) {
        expect(text, `${path}: ${term}`).toContain(term);
      }
      expect(text).not.toContain("PR label assignments do not restart shared delivery");
      expect(text).not.toContain("opts out of both");
    }
    const docs = await file("docs/delivery-labels.md");
    for (const repository of ["herdr-app", "crew", "a1", "xrbuild", ".xrbuild", "MyConfigs", "MyWorkflows"]) {
      expect(docs).toContain(`\`timurproko/${repository}\``);
    }
    expect(docs).toContain("`.github/workflows/self-review-labels.yml`");
    const rollout = await file("docs/ready-label-rollout.md");
    const caller = rollout.match(/<!-- ready-labels-caller:start -->\n```yaml\n([\s\S]*?)\n```/)?.[1];
    expect(caller).toBe((await file("templates/review-labels-caller.yml")).trimEnd());
    for (const term of ["herdr-app #163", "crew #34", "xrbuild #114", "MyConfigs #16", "before semantics PR #56", "Pull requests read", "6.45:1", "6.61:1"]) expect(rollout).toContain(term);
    expect(docs).toContain("skipped required");
    expect(docs).toContain("separate named-repository authorization");
    expect(docs).not.toContain("+    types: [opened, synchronize, ready_for_review, converted_to_draft, reopened, edited, closed, labeled]");
    const flattened = docs.replace(/\s+/g, " ");
    for (const term of ["latest exact-name `labeled` event", "Ignore `unlabeled` events entirely", "One missing addition is oldest", "two or more assigned names lack", "warning and no writes", "Do not borrow history across aliases", "including aliases of the winner's own role", "re-runs are idempotent"]) {
      expect(flattened).toContain(term);
    }
    expect(flattened).not.toContain("always compare the current name and every historical alias together");
    for (const term of ["zero consumer edits are impossible", "created_at", "issues/{pr}/events", "twice reads", "queue: max", "100 pending", "no assignment is restored", "independently of delivery", "no other repository is edited"]) {
      expect(docs.toLowerCase()).toContain(term.toLowerCase());
    }
  });
  it("publishes the same Ready guarantees without implying mandatory review or invisible local-work evidence", async () => {
    const readme = await file("README.md"), rollout = await file("docs/ready-label-rollout.md");
    const table = (text: string) => text.match(/\| At the evaluated snapshot \| Ready guarantees \| Ready does not guarantee \|\n(?:\|.*\n)+/)?.[0];
    expect(table(readme)).toBeTruthy(); expect(table(readme)).toBe(table(rollout));
    for (const text of [readme, rollout]) {
      for (const term of ["unpushed local work", "GitHub cannot see", "skipped non-required job counts as passed for GitHub", "must-run package tests required", "Ready alone implies none", "later commits may invalidate", "merge permission"]) expect(text).toContain(term);
    }
    for (const path of [...guidance, "docs/ready-label-rollout.md"]) {
      const text = (await file(path)).replace(/\s+/g, " ");
      expect(text).toMatch(/with or without (?:review|approval)/);
      expect(text).toContain("explicit rework");
      expect(text).toMatch(/[Aa]ctive Review[^.]*survives pushes/);
      expect(text).toMatch(/(?:before removing old|before deleting old)/);
      expect(text).not.toMatch(/unlike plain (?:work|rework) Build|push retires obsolete active-review|older Review cannot survive|removal-only operation/);
    }
  });
  it("keeps display-name literals out of runtime scripts and default pruning separate", async () => {
    for (const path of ["scripts/repository-labels.mjs", "scripts/review-label-cleanup.mjs", "scripts/review-label-reconciliation.mjs", "scripts/review-label-sweep.mjs", "scripts/run-label-automation.mjs", "scripts/reference-labels.mjs", ".github/workflows/delivery.yml", ".github/workflows/review-labels.yml", ".github/workflows/reference-labels.yml"]) {
      const source = await file(path);
      for (const label of Object.values(bootstrap.labels) as any[]) {
        for (const name of [label.name, ...label.previousNames]) expect(source).not.toContain(name);
      }
      if (!path.endsWith("repository-labels.mjs")) expect(source).not.toMatch(/pruneDefaultLabels|prune-unused-defaults|permission-issues/);
    }
    const docs = await file("docs/delivery-labels.md");
    expect(docs).toContain("--apply --prune-unused-defaults");
    expect(docs).toContain("quiet maintenance window");
    expect(docs).toContain("Deleting a label deletes its assignments everywhere");
    expect(docs).toContain("Pruning additionally needs visibility of both issues and PRs");
    expect(docs).toContain("excluded");
    const caller = await file("templates/delivery-caller.yml");
    expect(caller).not.toMatch(/schedule:|review-id|review-start|review-finish|DELIVERY_LABELS_ENABLED/);
  });
});
