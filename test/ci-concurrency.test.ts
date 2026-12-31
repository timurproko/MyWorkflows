import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

// Adopting repositories copy the concurrency block of the wiring example in docs/ci-planner.md, so the example is what
// this file evaluates.
async function wiring(): Promise<{ group: unknown; "cancel-in-progress": unknown }> {
  const doc = (await readFile("docs/ci-planner.md", "utf8")).replace(/\r\n/g, "\n");
  const section = doc.slice(doc.indexOf("\n## Wiring a workflow\n"));
  const block = /```yaml\n([\s\S]*?)\n```/.exec(section);
  if (!block) throw new Error("docs/ci-planner.md has no wiring example");
  return parse(block[1]).concurrency;
}

// The wiring uses the JS-compatible subset of GitHub expressions. A value that is one whole expression keeps its type,
// as GitHub keeps it; expressions inside a longer string are interpolated as text.
function resolve(value: unknown, github: object): unknown {
  if (typeof value !== "string") return value;
  const evaluate = (expression: string) => runInNewContext(expression, {
    github,
    format: (template: string, ...args: unknown[]) => template.replace(/\{(\d+)\}/g, (_, index) => String(args[Number(index)] ?? "")),
  });
  const whole = /^\$\{\{([\s\S]*)\}\}$/.exec(value.trim());
  if (whole && !whole[1].includes("}}")) return evaluate(whole[1]);
  return value.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, expression) => String(evaluate(expression) ?? ""));
}

type Run = { group: unknown; cancel: unknown };

async function enter(github: object): Promise<Run> {
  const concurrency = await wiring();
  return { group: resolve(concurrency.group, github), cancel: resolve(concurrency["cancel-in-progress"], github) };
}

// GitHub cancels the run in progress in a group only when the run that enters the same group sets cancel-in-progress
// to true; otherwise the entering run waits.
const cancels = (entering: Run, running: Run) => entering.group === running.group && entering.cancel === true;

// The github context of xrbuild's CI runs on pull request #778, whose branch saw the cancellation on Dec 31, 2026.
const branch = "inf/copy-a-debug-tests-report-as-a-file-ready-to-69ca";
const repository = { full_name: "timurproko/xrbuild", default_branch: "main" };
const pullRequestRun = (runId: string, attempt: string) => ({
  event_name: "pull_request", run_id: runId, run_attempt: attempt,
  ref: "refs/pull/778/merge", ref_name: "778/merge", head_ref: branch, base_ref: "main",
  event: { action: "synchronize", number: 778, pull_request: { number: 778, head: { ref: branch } }, repository },
});
const dispatchOnBranch = (runId: string) => ({
  event_name: "workflow_dispatch", run_id: runId, run_attempt: "1",
  ref: `refs/heads/${branch}`, ref_name: branch, head_ref: "", base_ref: "",
  event: { inputs: {}, ref: `refs/heads/${branch}`, repository },
});

describe("CI concurrency wiring", () => {
  it("lets a newer push cancel the older run of its pull request", async () => {
    // Run 53018918343 started for the push that replaced run 53016715073's head.
    const older = await enter(pullRequestRun("53016715073", "1"));
    const newer = await enter(pullRequestRun("53018918343", "1"));
    expect(cancels(newer, older)).toBe(true);
  });

  it("keeps a rerun of the replaced run from cancelling the current head's run, while a newer push still cancels the rerun", async () => {
    // On Dec 31, 2026, Re-run all jobs on run 53016715073 cancelled run 53018918343 of the newer head; run 53025137957
    // is the next push's run on that branch.
    const current = await enter(pullRequestRun("53018918343", "1"));
    const rerun = await enter(pullRequestRun("53016715073", "2"));
    const nextPush = await enter(pullRequestRun("53025137957", "1"));
    expect(cancels(rerun, current)).toBe(false);
    expect(cancels(nextPush, rerun)).toBe(true);
  });

  it("gives a manual run on the pull request's branch a group of its own", async () => {
    // Run 53019237227 is the manual run started on that branch while run 53018918343 was the pull request's run.
    const pullRequest = await enter(pullRequestRun("53018918343", "1"));
    const manual = await enter(dispatchOnBranch("53019237227"));
    expect(manual.group).not.toBe(pullRequest.group);
    expect(cancels(manual, pullRequest)).toBe(false);
    expect(cancels(pullRequest, manual)).toBe(false);
  });
});
