import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";

const load = async (path: string) => parse(await readFile(path, "utf8"));
function context(action = "labeled", extra: any = {}) {
  const { event, vars, ...github } = extra;
  return { vars: { DELIVERY_BOT_APP_ID: "4942462", ...vars }, always: () => true, cancelled: () => false,
    needs: { discover: { result: "success", outputs: { numbers: "[178]", capture: "true" } }, capture: { result: "success", outputs: { ok: "true" } } },
    github: { event_name: "pull_request_target", event: { action, sender: { type: "Bot", login: "openspec-ci[bot]" }, pull_request: { state: "open" }, ...event }, ...github } };
}
const enabled = (job: any, ctx: any) => Boolean(runInNewContext(job.if, ctx));

describe("own-label events never allocate a runner or queue a PR-head check", () => {
  it.each(["labeled", "unlabeled"])("skips the entire new caller and every shared job immediately for own %s", async action => {
    const shared = await load(".github/workflows/review-labels.yml");
    for (const name of ["templates/review-labels-caller.yml", ".github/workflows/self-review-labels.yml"]) {
      expect(enabled((await load(name)).jobs["review-labels"], context(action))).toBe(false);
    }
    // Installed callers lack the caller-level if. Exercise every shared job's
    // actual job-level expression with successful dependencies to prove the
    // sender guard itself rejects the event BEFORE matrix/concurrency admission.
    const conclusions = Object.values(shared.jobs).map((job: any) => enabled(job, context(action)) ? "queued" : "skipped");
    expect(conclusions).toEqual(["skipped", "skipped", "skipped"]);
    expect(conclusions).not.toContain("queued"); expect(conclusions).not.toContain("pending");
    expect(shared.jobs.discover.concurrency).toBeUndefined();
  });
  it("retains human changes, other bots, unknown App identities and closed-PR late additions", async () => {
    const shared = await load(".github/workflows/review-labels.yml");
    const caller = (await load("templates/review-labels-caller.yml")).jobs["review-labels"];
    for (const extra of [
      { event: { sender: { type: "User", login: "timurproko" } } },
      { event: { sender: { type: "Bot", login: "other[bot]" } } },
      { vars: { DELIVERY_BOT_APP_ID: "different" } },
      { event: { pull_request: { state: "closed" } } },
    ]) {
      expect(enabled(caller, context("labeled", extra))).toBe(true);
      for (const job of Object.values(shared.jobs)) expect(enabled(job, context("labeled", extra))).toBe(true);
    }
    expect(enabled(caller, context("synchronize"))).toBe(true);
    expect(enabled(shared.jobs.discover, context("synchronize"))).toBe(true);
  });
  it("does not depend on managed display names, a step guard, API discovery or a new variable", async () => {
    const shared = await load(".github/workflows/review-labels.yml");
    for (const job of Object.values(shared.jobs) as any[]) {
      expect(job.if).toContain("vars.DELIVERY_BOT_APP_ID == '4942462'");
      expect(job.if).toContain("github.event.sender.type == 'Bot'");
      expect(job.if).not.toContain("github.event.label.name");
      expect(enabled(job, context("labeled", { event: { label: { name: "renamed ready" } } }))).toBe(false);
    }
  });
  it("skips all CI events from installed callers before discovery and retains PR and review discovery", async () => {
    const { discover, capture, "review-label-reconciliation": reconcile } = (await load(".github/workflows/review-labels.yml")).jobs;
    for (const [event_name, action] of [["workflow_run", "completed"], ["workflow_run", "requested"], ["workflow_run", "in_progress"], ["check_suite", "completed"], ["check_run", "completed"], ["status", "success"]]) {
      const ctx = context(action, { event_name });
      expect(enabled(discover, ctx), `${event_name}:${action}`).toBe(false);
      ctx.needs.discover = { result: "skipped", outputs: { capture: "", numbers: "" } };
      expect(enabled(capture, ctx)).toBe(false);
      expect(enabled(reconcile, ctx)).toBe(false);
    }
    expect(enabled(discover, context("closed"))).toBe(true);
    expect(enabled(discover, context("submitted", { event_name: "pull_request_review" }))).toBe(true);
    for (const value of ["false", "FALSE"]) {
      // GitHub string comparisons are case-insensitive; model that here.
      expect(enabled(discover, context("edited", { vars: { DELIVERY_LABELS_ENABLED: value.toLowerCase() } }))).toBe(false);
    }
  });
});
