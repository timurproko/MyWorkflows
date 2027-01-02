// Guards the nightly gate (task brief: every nightly full regression created at around 2 AM Warsaw time, summer and
// winter, so it is processed by 6 AM; exactly one full run per repository per night, also when tries overlap or arrive
// late, and a try after the window still runs a night none ran; a1's nightly publication after its regression; nightly
// triage not fooled by a try the gate held back). The runs and jobs are GitHub's readings in
// test/fixtures/nightly-gate; GitHub is a stand-in that serves them, so this proves the decision, not GitHub.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { CLAIM_STEP, DECIDE_STEP, GATE_JOB, decide, gateOptions, heldBack, nightOf, passedOver } from "../scripts/nightly-gate.mjs";
import { type Job, claimed, deciding, gateJob, held, readings, waiting } from "./nightly-gate-readings";

const a1 = JSON.parse(readFileSync("test/fixtures/nightly-triage/a1-nightly.json", "utf8"));
const warsaw = gateOptions({ at: "02:00", timeZone: "Europe/Warsaw" });

describe("when a night begins", () => {
  it("begins at 2 AM Warsaw time in winter and in summer, and a try before it belongs to the night before", () => {
    expect(nightOf("2026-12-29T01:03:48Z", warsaw)).toEqual({ start: "2026-12-29T01:00:00Z", end: "2026-12-30T01:00:00Z" });
    expect(nightOf("2026-12-29T00:59:59Z", warsaw).start).toBe("2026-12-28T01:00:00Z");
    expect(nightOf("2026-07-01T00:30:00Z", warsaw)).toEqual({ start: "2026-07-01T00:00:00Z", end: "2026-07-02T00:00:00Z" });
  });

  it("keeps one night per local day when the clocks change", () => {
    // 28 March 2027: Warsaw's clocks jump from 02:00 to 03:00 at 01:00 UTC, so that night begins at the jump.
    expect(nightOf("2027-03-28T00:59:00Z", warsaw)).toEqual({ start: "2027-03-27T01:00:00Z", end: "2027-03-28T01:00:00Z" });
    expect(nightOf("2027-03-28T01:10:00Z", warsaw)).toEqual({ start: "2027-03-28T01:00:00Z", end: "2027-03-29T00:00:00Z" });
    // 25 October 2026: 03:00 summer time goes back to 02:00, so 02:00 is read at 00:00 and at 01:00 UTC; the first counts.
    expect(nightOf("2026-10-25T01:30:00Z", warsaw)).toEqual({ start: "2026-10-25T00:00:00Z", end: "2026-10-26T01:00:00Z" });
  });
});

type Run = { id: number; workflow_id: number; path?: string; event: string; status: string; created_at: string; [key: string]: unknown };

/**
 * GitHub's REST API for one repository as the gate reads it: runs by id, a run's jobs (`filter=all` lists every attempt,
 * `latest` the newest of each job), and a workflow's runs, by id or file name and event, created within a range that
 * includes both ends, newest first.
 */
function github(runs: Run[], jobs: Record<number, Job[]>) {
  const reads: string[] = [];
  const read = async (path: string) => {
    reads.push(path);
    const [route, query = ""] = path.split("?");
    const q = new URLSearchParams(query);
    let m: RegExpExecArray | null;
    if ((m = /^actions\/runs\/(\d+)$/.exec(route))) return runs.find((r) => r.id === Number(m![1]));
    if ((m = /^actions\/runs\/(\d+)\/jobs$/.exec(route))) {
      const all = jobs[Number(m[1])];
      if (!all) throw new Error(`no jobs for ${path}`);
      const listed = q.get("filter") === "latest"
        ? all.filter((j) => !all.some((k) => k.name === j.name && k.run_attempt > j.run_attempt))
        : all;
      return { total_count: listed.length, jobs: listed };
    }
    if ((m = /^actions\/workflows\/([^/]+)\/runs$/.exec(route)) && q.has("event")) {
      const [from, to] = q.get("created")!.split("..");
      const workflow = m[1];
      const matches = runs
        .filter((r) => (String(r.workflow_id) === workflow || r.path === `.github/workflows/${workflow}`) && r.event === q.get("event"))
        .filter((r) => r.created_at >= from && r.created_at <= to)
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
      const count = Number(q.get("per_page"));
      const start = (Number(q.get("page") ?? 1) - 1) * count;
      return { total_count: matches.length, workflow_runs: matches.slice(start, start + count) };
    }
    throw new Error(`unexpected read ${path}`);
  };
  return { github: { read }, reads };
}

// xrbuild's scheduled CI runs of Dec 28 and Dec 29 (cron 01:17 UTC, before the gate), and tries of the same workflow on
// the evening's slots, created when GitHub's slow queue started other repositories' runs of those slots that night.
const [dec28, dec29]: Run[] = readings.xrbuildRuns;
const tries: Run[] = readings.lane.map((slot: { created_at: string }, i: number) => ({
  ...dec29, id: dec29.id - 1000 * (readings.lane.length - i), run_number: dec29.run_number - (readings.lane.length - i), created_at: slot.created_at,
  status: "completed", conclusion: "success",
}));
const running = (run: Run): Run => ({ ...run, status: "in_progress", conclusion: null });
const xrbuildJobs: Job[] = readings.xrbuildJobs[dec29.id].jobs;

async function decideFor(run: Run, runs: Run[], jobs: Record<number, Job[]>, { attempt = 1, options = warsaw } = {}) {
  const { github: reader } = github(runs.map((r) => (r.id === run.id ? running(r) : r)), jobs);
  return decide({ github: reader, runId: run.id, attempt, event: "schedule", options });
}

describe("which try runs the night", () => {
  it("runs the night's work in the first try created after 2 AM Warsaw time", async () => {
    // The first evening slot (17:17 UTC) waited 7.8 hours and arrived at 02:03 Warsaw time.
    const result = await decideFor(tries[0], [dec28, tries[0]], { [dec28.id]: xrbuildJobs, [tries[0].id]: deciding(tries[0].id) });
    expect(result).toMatchObject({ run: true, night: "2026-12-29T01:00:00Z" });
  });

  it("ends every later try of that night, the old 01:17 UTC slot included, without running the work", async () => {
    const night = [tries[0], ...tries.slice(1), dec29];
    for (const [i, run] of night.entries()) {
      if (i === 0) continue;
      const jobs: Record<number, Job[]> = { [tries[0].id]: claimed(tries[0].id), [run.id]: deciding(run.id) };
      for (const earlier of night.slice(1, i)) jobs[earlier.id] = held(earlier.id);
      const result = await decideFor(run, night.slice(0, i + 1), jobs);
      expect(result.run).toBe(false);
      expect(result.reason).toContain(`Run ${tries[0].id} already does the work`);
    }
  });

  it("still runs a night in a try created after the window when no earlier try arrived", async () => {
    const result = await decideFor(dec29, [dec28, dec29], { [dec28.id]: xrbuildJobs, [dec29.id]: deciding(dec29.id) });
    expect(result).toMatchObject({ run: true, night: "2026-12-29T01:00:00Z" });
  });

  it("gives a try created before 2 AM to the night before, which a scheduled run from before the gate already ran", async () => {
    // A try of the 23:17 UTC slot that GitHub started on time: 00:17 Warsaw time belongs to the night of Dec 28.
    const early: Run = { ...tries[0], id: tries[0].id - 500, created_at: "2026-12-28T23:17:21Z" };
    const runs = [dec28, early, tries[0]];
    const result = await decideFor(early, runs, { [dec28.id]: xrbuildJobs, [early.id]: deciding(early.id), [tries[0].id]: claimed(tries[0].id) });
    expect(result).toMatchObject({ run: false, night: "2026-12-28T01:00:00Z" });
    expect(result.reason).toContain(`Run ${dec28.id} already does the work`);
  });

  it("lets the try deciding first run the night, and the one that waited behind it end", async () => {
    const [first, second] = tries;
    const runs = [first, second];
    // Second got the gate's turn before first's gate got a runner: first's waiting gate has claimed nothing.
    expect((await decideFor(second, runs, { [first.id]: waiting(first.id), [second.id]: deciding(second.id) })).run).toBe(true);
    const after = await decideFor(first, runs, { [first.id]: deciding(first.id), [second.id]: claimed(second.id) });
    expect(after.run).toBe(false);
    expect(after.reason).toContain(`Run ${second.id} already does the work`);
  });

  it("runs the night again in a rerun of the run that claimed it, and in no other try meanwhile", async () => {
    const [first, , third] = tries;
    const runs = [first, third];
    const rerun = await decideFor(first, runs, { [first.id]: [...claimed(first.id, 1), ...deciding(first.id, 2)] }, { attempt: 2 });
    expect(rerun.run).toBe(true);
    // While the rerun's gate waits for a runner, its first attempt's claim still holds the night.
    const other = await decideFor(third, runs, { [first.id]: [...claimed(first.id, 1), ...waiting(first.id, 2)], [third.id]: deciding(third.id) });
    expect(other.run).toBe(false);
  });
});

describe("a publication that follows its regression", () => {
  // a1's Full regression and its nightly publication of Dec 29 2026, the publication's try deciding.
  const regression: Run = { ...a1.fullRegressionRuns.find((r: Run) => r.id === 52452789798), path: ".github/workflows/full-regression.yml" };
  const publication: Run = { ...a1.publicationRuns.find((r: Run) => r.id === 52471566690), path: ".github/workflows/publish.yml" };
  const options = gateOptions({ at: "02:00", timeZone: "Europe/Warsaw", after: "full-regression.yml" });
  const jobs = { [regression.id]: claimed(regression.id), [publication.id]: deciding(publication.id) };

  it("waits while the night's regression is still running", async () => {
    const result = await decideFor(publication, [running(regression), publication], jobs, { options });
    expect(result.run).toBe(false);
    expect(result.reason).toContain(`Run ${regression.id} of full-regression.yml has not completed yet`);
  });

  it("runs once the night's regression has completed, whatever its result", async () => {
    const failed = { ...regression, conclusion: "failure" };
    expect((await decideFor(publication, [failed, publication], jobs, { options })).run).toBe(true);
  });

  it("waits while the regression has not run that night", async () => {
    const result = await decideFor(publication, [publication], jobs, { options });
    expect(result.run).toBe(false);
    expect(result.reason).toContain("full-regression.yml has not run for the night that began 2026-12-29T01:00:00Z");
  });
});

describe("a publication that follows a successful regression by completion or schedule", () => {
  const repositoryId = 123;
  const defaultBranch = "develop";
  const options = gateOptions({ at: "02:00", timeZone: "Europe/Warsaw", after: "full-regression.yml", afterSuccess: true });
  // Jan 2 in Warsaw: Full regression ran 04:30–04:48; the only scheduled Publish try arrived at 04:41.
  const regression: Run = {
    ...a1.fullRegressionRuns[2], id: 53242378484, path: ".github/workflows/full-regression.yml",
    head_branch: defaultBranch, head_repository: { id: repositoryId }, created_at: "2027-01-02T03:30:00Z",
  };
  const early: Run = {
    ...a1.publicationRuns[0], id: 53243496086, head_sha: "a".repeat(40), created_at: "2027-01-02T03:41:00Z",
  };
  const completion: Run = { ...early, id: early.id + 1, event: "workflow_run", created_at: "2027-01-02T03:48:00Z" };
  const fallback: Run = { ...early, id: early.id + 2, created_at: "2027-01-02T03:49:00Z" };
  const pass = { run: true, night: "2027-01-02T01:00:00Z", testedSha: regression.head_sha };

  function tryRun(own: Run, parent: Run, jobs: Record<number, Job[]> = {}, others: Run[] = [], parentAction = "completed") {
    const { github: reader } = github([running(own), parent, ...others], {
      [own.id]: deciding(own.id), [parent.id]: claimed(parent.id), ...jobs,
    });
    return decide({
      github: reader, runId: own.id, attempt: 1, event: own.event, options, repositoryId, defaultBranch,
      parentAction, parentRunId: regression.id, parentAttempt: 1,
    });
  }

  it("replays Jan 2: the early try skips, then completion alone claims the regression's commit even after the branch moves", async () => {
    expect(await tryRun(early, running(regression))).toMatchObject({ run: false });
    expect(completion.head_sha).not.toBe(regression.head_sha);
    expect(await tryRun(completion, regression, { [early.id]: held(early.id) }, [early])).toMatchObject(pass);
    expect(await tryRun(completion, regression, { [completion.id]: claimed(completion.id) })).toMatchObject({ run: false });
  });

  it.each([
    ["completion", completion, fallback], ["schedule", fallback, completion],
  ] as const)("shares a single claim when %s gets the gate first", async (_, first, second) => {
    expect(await tryRun(first, regression, { [second.id]: waiting(second.id) }, [second])).toMatchObject(pass);
    const result = await tryRun(second, regression, { [first.id]: claimed(first.id) }, [first]);
    expect(result).toMatchObject({ run: false, reason: expect.stringContaining(`Run ${first.id} already does the work`) });
    expect(result).not.toHaveProperty("testedSha");
  });

  it.each([
    ["failed", { ...regression, conclusion: "failure" }, claimed(regression.id)],
    ["green but held back", regression, held(regression.id)],
    ["green with no successful work job", regression, claimed(regression.id).slice(0, 1)],
    ["from another repository", { ...regression, head_repository: { id: repositoryId + 1 } }, claimed(regression.id)],
    ["off the default branch", { ...regression, head_branch: "feature" }, claimed(regression.id)],
    ["not scheduled", { ...regression, event: "workflow_dispatch" }, claimed(regression.id)],
  ] as const)("refuses a regression that is %s on both triggers", async (_, parent, jobs) => {
    for (const own of [completion, fallback]) {
      const result = await tryRun(own, parent, { [parent.id]: jobs });
      expect(result).toMatchObject({ run: false });
      expect(result).not.toHaveProperty("testedSha");
    }
  });

  it.each([
    ["a different workflow", { ...regression, path: ".github/workflows/other.yml" }],
    ["a different attempt", { ...regression, run_attempt: 2 }],
    ["a failed run", { ...regression, conclusion: "failure" }],
  ] as const)("does not substitute another successful run for a completion from %s", async (_, parent) => {
    const other = { ...regression, id: regression.id + 1 };
    const jobs = { [other.id]: claimed(other.id) };
    expect(await tryRun(completion, parent, jobs, [other])).toMatchObject({ run: false });
    expect(await tryRun(fallback, parent, jobs, [other])).toMatchObject(pass);
  });

  it("refuses an in-progress event even if the regression has finished by the time the gate reads it", async () => {
    expect(await tryRun(completion, regression, {}, [], "in_progress")).toMatchObject({ run: false });
  });

  it("does not give a late completion a claim on the next Warsaw night", async () => {
    const late = { ...completion, created_at: "2027-01-03T01:00:00Z" };
    const result = await tryRun(late, regression);
    expect(result).toMatchObject({ run: false, night: "2027-01-03T01:00:00Z" });
    expect(result).not.toHaveProperty("testedSha");
  });
});

it("lets a run that is not scheduled through without reading GitHub", async () => {
  const { github: reader, reads } = github([], {});
  expect(await decide({ github: reader, runId: readings.gateRun.id, attempt: 1, event: readings.gateRun.event, options: warsaw }))
    .toMatchObject({ run: true });
  expect(reads).toEqual([]);
});

describe("what nightly triage passes over", () => {
  const run = { ...tries[1] };

  it("passes over a green try the gate held back, and nothing that ran work or failed", () => {
    expect(passedOver(run, held(run.id))).toBe(true);
    expect(heldBack(claimed(run.id))).toBe(false);
    expect(heldBack(xrbuildJobs)).toBe(false);
    // A gate whose decision failed fails the scheduled run, which is then triaged and reported.
    const failedGate = held(run.id).map((j) => (j.name === gateJob.name
      ? { ...j, conclusion: "failure", steps: j.steps!.map((s) => (s.name === DECIDE_STEP ? { ...s, conclusion: "failure" } : s)) }
      : j));
    expect(heldBack(failedGate)).toBe(false);
    // A gate GitHub never gave a runner has no steps; runner recovery reruns that run.
    expect(heldBack([{ ...gateJob, run_id: run.id, conclusion: "failure", steps: [] }])).toBe(false);
  });
});

describe("the gate workflow", () => {
  const workflow = parse(readFileSync(".github/workflows/nightly-gate.yml", "utf8"));
  const gate = workflow.jobs.gate;

  // Later tries and nightly triage find a try's decision and claim in GitHub's job listing by these names.
  it("names its job and steps as the claim readers look for them", () => {
    expect(gate.name).toBe(GATE_JOB);
    const steps = gate.steps.map((s: { name?: string }) => s.name);
    expect(steps).toContain(DECIDE_STEP);
    expect(steps).toContain(CLAIM_STEP);
  });

  // A caller granting less than a called job asks for fails at startup, so the documented caller must grant it all.
  it("is documented with a caller that grants what the gate job asks for", () => {
    const docs = readFileSync("docs/ci-planner.md", "utf8").replace(/\r\n/g, "\n");
    const section = docs.slice(docs.indexOf("\n## Nightly gate\n"));
    const caller = parse(/```yaml\n([\s\S]*?)```/.exec(section)![1]);
    const call = Object.values(caller.jobs).find((j: any) => /\/nightly-gate\.yml@/.test(j.uses)) as { permissions: object };
    expect(call.permissions).toEqual(gate.permissions);
  });

  it("wires the documented dependent caller to the tested commit on both triggers", () => {
    const docs = readFileSync("docs/ci-planner.md", "utf8").replace(/\r\n/g, "\n");
    const section = docs.slice(docs.indexOf("\n### Start a dependent night on successful completion\n"));
    const caller = parse(/```yaml\n([\s\S]*?)```/.exec(section)![1]);
    expect(caller.on.workflow_run).toEqual({ workflows: ["Full regression"], types: ["completed"] });
    expect(caller.on.schedule).toHaveLength(1);
    expect(caller.jobs.gate.with).toMatchObject({ after: "full-regression.yml", after_success: true });
    expect(workflow.on.workflow_call.inputs.after_success.default).toBe(false);
    expect(workflow.on.workflow_call.outputs.tested_sha.value).toBe("${{ jobs.gate.outputs.tested_sha }}");
    expect(gate.outputs.tested_sha).toBe("${{ steps.decide.outputs.tested_sha }}");
    expect(caller.jobs.publish.steps[0].with.ref).toBe("${{ needs.gate.outputs.tested_sha }}");
  });

  // Source: xrbuild CI run 53114606759 called the gate only on schedule events, as this guide once showed. On its pull
  // request the gate was skipped, Plan ran and succeeded, yet GitHub skipped every job that needed Plan, since a skipped
  // job anywhere before it fails a job's implicit success(), and CI required failed.
  it("is documented with a caller that calls it on every event, where it runs all but a held-back try", async () => {
    const docs = readFileSync("docs/ci-planner.md", "utf8").replace(/\r\n/g, "\n");
    const section = docs.slice(docs.indexOf("\n## Nightly gate\n"));
    const caller = parse(/```yaml\n([\s\S]*?)```/.exec(section)![1]);
    const [id, call] = Object.entries(caller.jobs).find(([, j]: [string, any]) => /\/nightly-gate\.yml@/.test(j.uses)) as [string, { if?: string }];
    expect(call.if).toBeUndefined();
    expect(caller.jobs.plan.needs).toBe(id);
    expect(caller.jobs.plan.if).not.toMatch(/result == 'skipped'/);
    const unread = { read: () => { throw new Error("a run that is not a try reads nothing"); } };
    for (const event of ["pull_request", "push", "workflow_dispatch", "workflow_run"]) {
      expect((await decide({ github: unread, runId: 1, attempt: 1, event, options: warsaw })).run).toBe(true);
    }
  });
});
