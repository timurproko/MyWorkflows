// Guards the shared CI planner: pull requests plan only what a change reaches, nights plan everything, within the job
// cap. Fixtures are real xrbuild pull-request file lists and tracked files (test/fixtures/xrbuild-prs.json); the
// footprint map and durations are typed by hand because a real map exists only after the first nightly.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readDurations } from "../scripts/ci-plan.mjs";
import { balance, globToRegExp, matchesAny, planCi, unarchivedChanges } from "../scripts/ci-plan-core.mjs";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/xrbuild-prs.json", import.meta.url), "utf8"));
const CP = "packages/control-panel";
const config = {
  jobs: {
    names: { inputs: ["packages/**", "tools/**"], light: true },
    "control-panel": {
      name: "Control panel tests",
      inputs: [`${CP}/**`],
      ignore: ["**/*.md"],
      tests: [`${CP}/test/**/*.test.ts`],
      smoke: [`${CP}/test/delivery-gates.test.ts`],
    },
    tools: { name: "Tool tests", inputs: ["tools/**"], tests: ["tools/**/*.test.mjs"] },
  },
  global_inputs: ["package.json", "pnpm-lock.yaml", ".github/**"],
  durations: { [`${CP}/test/host-runner.test.ts`]: 240, [`${CP}/test/delivery-gates.test.ts`]: 120, [`${CP}/test/app-run-header.test.ts`]: 90, [`${CP}/test/design-tokens.test.ts`]: 60 },
  max_test_jobs: { pull_request: 4, night: 6 },
};
const repoFiles: string[] = fixture.tree;
// Plain prefix and suffix checks, so a glob matcher that over-matches cannot change both sides alike.
const allCpTests = repoFiles.filter((f) => f.startsWith(`${CP}/test/`) && f.endsWith(".test.ts")).sort();

const owners: Record<string, string[]> = {
  [`${CP}/test/host-runner.test.ts`]: [`${CP}/src/host-runner.ts`],
  [`${CP}/test/plugin-discovery-deadline.test.ts`]: [`${CP}/src/server.ts`],
  [`${CP}/test/app-run-header.test.ts`]: [`${CP}/ui/app-run-header.js`, `${CP}/ui/apps/host-run.js`],
  [`${CP}/test/delivery-gates.test.ts`]: [`${CP}/src/delivery-gates.ts`, `${CP}/src/delivery-scan.ts`],
  [`${CP}/test/vendor-delivery-gates.test.ts`]: [`${CP}/src/delivery-gates.ts`],
  [`${CP}/test/design-tokens.test.ts`]: [`${CP}/test/helpers/design-tokens.ts`],
  "tools/pc-checks/pc-checks.test.mjs": ["tools/pc-checks/pc-checks.mjs"],
};
const footprints = {
  tests: Object.fromEntries(repoFiles.filter((f) => matchesAny(f, [`${CP}/test/**/*.test.ts`, "tools/**/*.test.mjs"])).map((t) => [t, [t, ...(owners[t] ?? [])]])),
};

const pr = (n: number) => fixture.prs[n] as string[];
const pull = (changed: string[], extra = {}) => ({ eventName: "pull_request", draft: false, openspecUnarchived: false, changed, repoFiles, footprints, previous: null, ...extra });
const files = (plan: any, job: string) => plan.matrix[job].include.flatMap((g: any) => g.files).sort();
const states = (plan: any) => Object.fromEntries(Object.entries(plan.jobs).map(([k, j]: any) => [k, j.state]));

describe("reached mode on real pull requests", () => {
  it("runs nothing for a docs-only pull request", () => {
    const plan = planCi(config, pull(pr(403)));
    expect(plan.mode).toBe("reached");
    expect(states(plan)).toEqual({ names: "skip", "control-panel": "skip", tools: "skip" });
    expect(plan.matrix).toEqual({});
  });

  it("runs the changed test and the smoke file when only a test changed", () => {
    const plan = planCi(config, pull(pr(418)));
    expect(plan.jobs.tools.state).toBe("skip");
    expect(files(plan, "control-panel")).toEqual([`${CP}/test/delivery-gates.test.ts`, `${CP}/test/rendering-settings.test.ts`]);
  });

  it("runs the tests whose footprint meets changed sources, changed tests and smoke", () => {
    const plan = planCi(config, pull(pr(436)));
    expect(files(plan, "control-panel")).toEqual([
      `${CP}/test/app-run-header.test.ts`, `${CP}/test/delivery-gates.test.ts`, `${CP}/test/host-runner.test.ts`, `${CP}/test/plugin-discovery-deadline.test.ts`,
    ]);
    expect(plan.jobs.names.state).toBe("run");
  });

  it("reaches a second test through a shared source file", () => {
    const plan = planCi(config, pull(pr(401)));
    expect(files(plan, "control-panel")).toEqual(expect.arrayContaining([`${CP}/test/vendor-delivery-gates.test.ts`, `${CP}/test/portable-verifier.test.ts`]));
    expect(files(plan, "control-panel")).not.toContain(`${CP}/test/host-runner.test.ts`);
  });

  it("selects the tool job only for a tool change", () => {
    const plan = planCi(config, pull(pr(419)));
    expect(plan.jobs["control-panel"].state).toBe("skip");
    expect(files(plan, "tools")).toEqual(["tools/pc-checks/pc-checks.test.mjs"]);
  });

  it("runs the job's full set when a changed source file has no recorded footprint", () => {
    // The fixture file under test/ belongs to no test's footprint.
    const plan = planCi(config, pull(pr(430)));
    expect(plan.jobs["control-panel"].full).toBe(true);
    expect(files(plan, "control-panel")).toEqual(allCpTests);
  });

  it("runs the full set when there is no footprint map", () => {
    const plan = planCi(config, pull(pr(436), { footprints: null }));
    expect(plan.jobs["control-panel"].full).toBe(true);
  });

  it("runs a test the nightly map has never seen", () => {
    const without = { tests: Object.fromEntries(Object.entries(footprints.tests).filter(([t]) => !t.endsWith("design-tokens.test.ts"))) };
    expect(files(planCi(config, pull(pr(436), { footprints: without })), "control-panel")).toContain(`${CP}/test/design-tokens.test.ts`);
  });

  it("reaches a job through a changed file its tests load even outside the job's inputs", () => {
    const shared = { tests: { ...footprints.tests, [`${CP}/test/host-runner.test.ts`]: [`${CP}/test/host-runner.test.ts`, "packages/shared/util.ts"] } };
    const plan = planCi(config, pull(["packages/shared/util.ts"], { footprints: shared }));
    expect(files(plan, "control-panel")).toEqual([`${CP}/test/delivery-gates.test.ts`, `${CP}/test/host-runner.test.ts`]);
  });

  it("runs everything when a global input changes", () => {
    const plan = planCi(config, pull(["docs/debug.md", "pnpm-lock.yaml"]));
    expect(plan.mode).toBe("full");
    expect(plan.reason).toBe("a global input changed");
    expect(files(plan, "control-panel")).toEqual(allCpTests);
    expect(plan.jobs.tools.state).toBe("run");
  });
});

describe("modes", () => {
  it("tests everything on a schedule within the night cap", () => {
    const plan = planCi(config, { eventName: "schedule", repoFiles, changed: null, footprints });
    expect(plan.mode).toBe("full");
    expect(files(plan, "control-panel")).toEqual(allCpTests);
    expect(Object.values(plan.matrix).flatMap((m: any) => m.include).length).toBe(6);
  });

  it("tests everything on a dispatch", () => {
    expect(planCi(config, { eventName: "workflow_dispatch", repoFiles }).mode).toBe("full");
  });

  it("runs only the light jobs on a draft", () => {
    const plan = planCi(config, pull(pr(436), { draft: true }));
    expect(plan.mode).toBe("light");
    expect(states(plan)).toEqual({ names: "run", "control-panel": "skip", tools: "skip" });
  });

  it("holds a ready head whose OpenSpec change is unarchived", () => {
    const plan = planCi(config, pull(pr(436), { openspecUnarchived: true }));
    expect(plan.mode).toBe("hold");
    expect(states(plan)).toEqual({ names: "skip", "control-panel": "skip", tools: "skip" });
  });

  describe("after a failed run", () => {
    const J = (name: string, conclusion: string) => ({ name, conclusion });
    const passedJobs = [J("names", "success"), J("Control panel tests 1/2", "success"), J("Control panel tests 2/2", "success"), J("Tool tests 1/1", "success")];
    const withJobs = (jobs: any[], over = {}) => ({ failed: true, runId: 91, jobs, reports: [], changedSince: [`${CP}/src/delivery-scan.ts`], ...over });
    const cpFailed = (over = {}) => withJobs(
      [J("names", "success"), J("Control panel tests 1/2", "failure"), J("Control panel tests 2/2", "success"), J("Tool tests 1/1", "success")],
      { reports: [{ job: "control-panel", group: 1, files: [`${CP}/test/host-runner.test.ts`] }], ...over },
    );
    const wholeReach = [`${CP}/test/app-run-header.test.ts`, `${CP}/test/delivery-gates.test.ts`, `${CP}/test/host-runner.test.ts`, `${CP}/test/plugin-discovery-deadline.test.ts`];

    it("reruns the failed tests, what the fix reaches and smoke, and skips a job that passed", () => {
      const plan = planCi(config, pull(pr(436), { previous: cpFailed() }));
      expect(plan.mode).toBe("fix");
      expect(files(plan, "control-panel")).toEqual([`${CP}/test/delivery-gates.test.ts`, `${CP}/test/host-runner.test.ts`]);
      expect(plan.jobs.tools.state).toBe("skip");
    });

    it("with fix_scope failed-only does not add what the fix reaches", () => {
      const plan = planCi({ ...config, fix_scope: "failed-only" }, pull(pr(436), { previous: cpFailed({ changedSince: [`${CP}/ui/app-run-header.js`] }) }));
      expect(files(plan, "control-panel")).toEqual([`${CP}/test/delivery-gates.test.ts`, `${CP}/test/host-runner.test.ts`]);
    });

    it("with failed-plus-reach adds the test the fix reaches", () => {
      const plan = planCi(config, pull(pr(436), { previous: cpFailed({ changedSince: [`${CP}/ui/app-run-header.js`] }) }));
      expect(files(plan, "control-panel")).toContain(`${CP}/test/app-run-header.test.ts`);
    });

    it("runs everything when the fix touches a global input", () => {
      const plan = planCi(config, pull(pr(436), { previous: cpFailed({ changedSince: ["package.json"] }) }));
      expect(files(plan, "control-panel")).toEqual(allCpTests);
    });

    it("runs a failed group's job whole when the group wrote no failed test file", () => {
      const plan = planCi(config, pull(pr(436), { previous: cpFailed({ reports: [] }) }));
      expect(plan.jobs["control-panel"].full).toBe(true);
    });

    it("runs the job whole when one failed group reported and its sibling failed without a report", () => {
      const jobs = [J("Control panel tests 1/2", "failure"), J("Control panel tests 2/2", "failure"), J("names", "success"), J("Tool tests 1/1", "success")];
      const reports = [{ job: "control-panel", group: 1, files: [`${CP}/test/host-runner.test.ts`] }];
      expect(planCi(config, pull(pr(436), { previous: withJobs(jobs, { reports }) })).jobs["control-panel"].full).toBe(true);
    });

    it("reruns a failed plain job", () => {
      const plan = planCi(config, pull(pr(436), { previous: withJobs([...passedJobs.slice(1), J("names", "failure")], { changedSince: [] }) }));
      expect(plan.jobs.names.state).toBe("run");
      expect(plan.jobs["control-panel"].state).toBe("skip");
    });

    it("plans a test job that never ran in the previous run from the whole pull request", () => {
      // A failed run whose plan could not be read, where only the light job ran: no test job ran at all.
      const plan = planCi(config, pull(pr(436), { previous: withJobs([J("names", "failure")], { changedSince: [`${CP}/src/delivery-scan.ts`] }) }));
      expect(files(plan, "control-panel")).toEqual(wholeReach);
    });

    it("plans jobs skipped behind a failed plan job from the whole pull request", () => {
      const jobs = [J("plan", "failure"), J("names", "skipped"), J("Control panel tests 1/2", "skipped"), J("Tool tests 1/1", "skipped")];
      expect(files(planCi(config, pull(pr(436), { previous: withJobs(jobs) })), "control-panel")).toEqual(wholeReach);
    });

    it("treats a cancelled group as not run, never as passed", () => {
      const jobs = [J("names", "success"), J("Control panel tests 1/2", "cancelled"), J("Control panel tests 2/2", "success"), J("Tool tests 1/1", "failure")];
      const plan = planCi(config, pull(pr(436), { previous: withJobs(jobs, { changedSince: [] }) }));
      expect(files(plan, "control-panel")).toEqual(wholeReach);
    });

    it("finds jobs a calling workflow prefixed", () => {
      const jobs = [J("ci / names", "success"), J("ci / Control panel tests 1/2", "failure"), J("ci / Control panel tests 2/2", "success"), J("ci / Tool tests 1/1", "success")];
      const reports = [{ job: "control-panel", group: 1, files: [`${CP}/test/host-runner.test.ts`] }];
      const plan = planCi(config, pull(pr(436), { previous: withJobs(jobs, { reports, changedSince: [] }) }));
      expect(files(plan, "control-panel")).toEqual([`${CP}/test/delivery-gates.test.ts`, `${CP}/test/host-runner.test.ts`]);
    });

    it("in a later fix round keeps a job the previous fix plan skipped as passed, not unrun", () => {
      // Round 1 failed in control-panel; round 2 (fix) reran only that and skipped tools; round 3 follows round 2's failure.
      const round2Jobs = [J("names", "success"), J("Control panel tests 1/1", "failure"), J("Tool tests 1/1", "skipped")];
      const reports = [{ job: "control-panel", group: 1, files: [`${CP}/test/host-runner.test.ts`] }];
      const plan2 = { mode: "fix", jobs: { names: { state: "run" }, "control-panel": { state: "run" }, tools: { state: "skip" } } };
      const plan = planCi(config, pull(pr(419), { previous: withJobs(round2Jobs, { reports, plan: plan2, changedSince: [`${CP}/src/host-runner.ts`] }) }));
      expect(plan.jobs.tools.state).toBe("skip");
      expect(plan.jobs.tools.reason).toBe("passed before and nothing reaches it");
    });

    it("still treats a skipped job as unrun when the previous plan was a light plan or is missing", () => {
      const jobs = [J("names", "failure"), J("Control panel tests 1/1", "skipped"), J("Tool tests 1/1", "skipped")];
      const light = { mode: "light", jobs: { names: { state: "run" }, "control-panel": { state: "skip" }, tools: { state: "skip" } } };
      for (const plan of [light, null]) {
        const result = planCi(config, pull(pr(419), { previous: withJobs(jobs, { plan, changedSince: [] }) }));
        expect(files(result, "tools")).toEqual(["tools/pc-checks/pc-checks.test.mjs"]);
      }
    });

    it("gives a never-run job that nothing reaches its own skip reason", () => {
      const plan = planCi(config, pull(pr(403), { previous: withJobs([J("names", "failure")], { changedSince: [] }) }));
      expect(plan.jobs["control-panel"].reason).toBe("did not finish in the previous run and the change does not reach it");
    });

    it("leaves a job that passed and is not reached skipped even though it has smoke", () => {
      const plan = planCi(config, pull(pr(419), { previous: withJobs([...passedJobs.slice(0, 3), J("Tool tests 1/1", "failure")], { reports: [{ job: "tools", group: 1, files: ["tools/pc-checks/pc-checks.test.mjs"] }], changedSince: ["tools/pc-checks/pc-checks.mjs"] }) }));
      expect(plan.jobs["control-panel"].state).toBe("skip");
      expect(files(plan, "tools")).toEqual(["tools/pc-checks/pc-checks.test.mjs"]);
    });
  });

  describe("push to the default branch", () => {
    const push = (over = {}) => ({ eventName: "push", repoFiles, footprints, changed: pr(419), push: { testedMode: null }, ...over });
    it("runs what the merge reaches by default", () => {
      const plan = planCi(config, push());
      expect(plan.mode).toBe("reached");
      expect(files(plan, "tools")).toEqual(["tools/pc-checks/pc-checks.test.mjs"]);
    });
    it("is skipped when the merged pull request's green reached or full run tested the same tree", () => {
      for (const testedMode of ["reached", "full"]) {
        const plan = planCi(config, push({ push: { testedMode } }));
        expect(plan.mode).toBe("skip");
        expect(states(plan)).toEqual({ names: "skip", "control-panel": "skip", tools: "skip" });
      }
    });
    it("under main_push full is skipped only after a green full run, never a reached one", () => {
      const full = { ...config, main_push: "full" };
      expect(planCi(full, push({ push: { testedMode: "reached" } })).mode).toBe("full");
      expect(planCi(full, push({ push: { testedMode: "full" } })).mode).toBe("skip");
    });
    it("runs a push whose pull request run was a fix, light or hold run", () => {
      for (const testedMode of ["fix", "light", "hold"]) expect(planCi(config, push({ push: { testedMode } })).mode).toBe("reached");
    });
    it("runs everything when main_push is full or the diff is unknown", () => {
      expect(planCi({ ...config, main_push: "full" }, push()).mode).toBe("full");
      expect(planCi(config, push({ changed: null })).mode).toBe("full");
    });
  });
});

describe("nightly_only job", () => {
  // Intent: a lane too long for pull requests (xrbuild's native host build, about 74 minutes) runs only at night, so no
  // pull request waits on it. The inputs are xrbuild's native host folder, so a host change reaches it.
  const host = { name: "Host build and tests", inputs: ["native/host/**"], nightly_only: true };
  const withHost = { ...config, jobs: { ...config.jobs, host } };
  const hostChange = ["native/host/src/app_icon.cpp"];
  const J = (name: string, conclusion: string) => ({ name, conclusion });

  it("never runs on a pull request, even when its inputs or a global input change", () => {
    // The previous run was a full one after a global input changed: control-panel failed and the host lane was skipped.
    const previous = {
      failed: true, runId: 91, changedSince: hostChange, plan: null,
      jobs: [J("names", "success"), J("Control panel tests 1/1", "failure"), J("Tool tests 1/1", "success"), J("Host build and tests", "skipped")],
      reports: [{ job: "control-panel", group: 1, files: [`${CP}/test/host-runner.test.ts`] }],
    };
    const cases = {
      reached: pull(hostChange),
      full: pull([...hostChange, "pnpm-lock.yaml"]),
      fix: pull(hostChange, { previous }),
      light: pull(hostChange, { draft: true }),
    };
    for (const [mode, ctx] of Object.entries(cases)) {
      const plan = planCi(withHost, ctx);
      expect(plan.mode).toBe(mode);
      expect(plan.jobs.host.state).toBe("skip");
    }
    expect(planCi(withHost, cases.full).jobs["control-panel"].state).toBe("run");
  });

  it("never runs on a push to the default branch", () => {
    for (const main_push of ["reached", "full"]) {
      const plan = planCi({ ...withHost, main_push }, { eventName: "push", repoFiles, footprints, changed: hostChange, push: { testedMode: null } });
      expect(plan.jobs.host.state).toBe("skip");
    }
  });

  it("runs in scheduled and manually dispatched runs", () => {
    for (const eventName of ["schedule", "workflow_dispatch"]) {
      expect(planCi(withHost, { eventName, repoFiles, footprints }).jobs.host.state).toBe("run");
    }
  });

  it("refuses a value that is not a boolean and a job that is also light", () => {
    const hostAs = (over: object) => ({ ...config, jobs: { ...config.jobs, host: { ...host, ...over } } });
    expect(() => planCi(hostAs({ nightly_only: "true" }), pull(hostChange))).toThrow("jobs.host.nightly_only must be true or false");
    expect(() => planCi(hostAs({ light: true }), pull(hostChange))).toThrow("jobs.host cannot be light and nightly_only");
  });
});

describe("groups", () => {
  it("balances groups by duration", () => {
    const groups = balance(["a", "b", "c", "d"], 2, { a: 100, b: 90, c: 60, d: 50 });
    expect(groups.map((g) => g.seconds).sort()).toEqual([150, 150]);
  });

  it("uses a median duration for files without one", () => {
    const groups = balance(["x", "y", "z"], 3, { x: 10, y: 10 });
    expect(groups.map((g) => g.seconds)).toEqual([10, 10, 10]);
  });

  it("refuses a plan with more test jobs than the cap", () => {
    expect(() => planCi({ ...config, max_test_jobs: { pull_request: 1, night: 1 } }, { eventName: "schedule", repoFiles })).toThrow(/max_test_jobs allows 1/);
  });

  describe("with short reached files", () => {
    const quick = { ...config, durations: Object.fromEntries(allCpTests.map((f) => [f, 10])) };
    it("does not split a handful of reached files across every group of the cap", () => {
      const plan = planCi(quick, pull(pr(436)));
      expect(files(plan, "control-panel")).toHaveLength(4);
      expect(plan.matrix["control-panel"].include).toHaveLength(1);
    });

    it("fills the cap again when min_group_seconds is 0", () => {
      const plan = planCi({ ...quick, min_group_seconds: 0 }, pull(pr(436)));
      expect(plan.matrix["control-panel"].include).toHaveLength(4);
    });
  });

  it("rejects a negative min_group_seconds", () => {
    expect(() => planCi({ ...config, min_group_seconds: -1 }, pull(pr(436)))).toThrow(/min_group_seconds/);
  });

  it("gives the heavier job more groups within the cap", () => {
    const plan = planCi(config, { eventName: "schedule", repoFiles, footprints });
    expect(plan.matrix["control-panel"].include.length).toBeGreaterThan(plan.matrix.tools.include.length);
  });
});

describe("hold decision", () => {
  const exists = (p: string) => !p.includes("gone");
  it("holds for a change folder the pull request itself adds", () => {
    expect(unarchivedChanges(["openspec/changes/add-eye-width/tasks.md", "docs/pc-checks.md"], "openspec/changes", exists)).toEqual(["add-eye-width"]);
  });
  it("does not hold for archived changes, as in a finalized pull request", () => {
    expect(unarchivedChanges(pr(419), "openspec/changes", exists)).toEqual([]);
  });
  it("does not hold for a loose file directly under the changes folder", () => {
    expect(unarchivedChanges(["openspec/changes/README.md"], "openspec/changes", exists)).toEqual([]);
  });
  it("does not hold for a folder the pull request deleted", () => {
    expect(unarchivedChanges(["openspec/changes/gone-change/tasks.md"], "openspec/changes", exists)).toEqual([]);
  });
});

describe("globs", () => {
  it("keeps * inside a folder and lets ** cross folders", () => {
    expect(globToRegExp("a/*.ts").test("a/b.ts")).toBe(true);
    expect(globToRegExp("a/*.ts").test("a/b/c.ts")).toBe(false);
    expect(globToRegExp("a/**/*.ts").test("a/b/c.ts")).toBe(true);
    expect(globToRegExp("a/**/*.ts").test("a/c.ts")).toBe(true);
    expect(globToRegExp("*.{md,txt}").test("x.txt")).toBe(true);
    expect(globToRegExp("*.{md,txt}").test("x.js")).toBe(false);
  });
});

describe("duration map file", () => {
  it("reads a file mapping test files to seconds and rejects other shapes", () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-durations-"));
    try {
      writeFileSync(join(dir, "ok.json"), JSON.stringify({ "a.test.js": 30, "b.test.js": 5 }));
      writeFileSync(join(dir, "list.json"), "[1]");
      writeFileSync(join(dir, "text.json"), JSON.stringify({ "a.test.js": "slow" }));
      expect(readDurations(join(dir, "ok.json"))).toEqual({ "a.test.js": 30, "b.test.js": 5 });
      expect(() => readDurations(join(dir, "list.json"))).toThrow("must be an object mapping a test file to seconds");
      expect(() => readDurations(join(dir, "text.json"))).toThrow("must be an object mapping a test file to seconds");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
