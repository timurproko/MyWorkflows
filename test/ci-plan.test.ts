// Guards the shared CI planner: a pull request's first run plans only its changed tests and the tests that directly cover
// its changed files, within a small job and minute limit, and nights plan everything. Fixtures are real xrbuild
// pull-request file lists and tracked files (test/fixtures/xrbuild-prs.json); the footprint map and durations are typed
// by hand because a real map exists only after the first nightly.
// Intent of the first-run rule (owner's request): a pull request's first run tests only the code it changes and the
// nightly full run catches the rest, because slow full first runs jam the shared runners.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readDurations } from "../scripts/ci-plan.mjs";
import { balance, globToRegExp, importTargets, matchesAny, planCi, planSummary, unarchivedChanges } from "../scripts/ci-plan-core.mjs";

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
      // Configured as xrbuild configures it; a first run adds no smoke file.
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
// xrbuild's nightly map has 352 tests loading the control panel's server.ts; here every control-panel test but the one
// named after it does.
const serverShared = {
  tests: Object.fromEntries(Object.entries(footprints.tests).map(([t, s]) => [t, t.startsWith(`${CP}/test/`) && t !== `${CP}/test/server.test.ts` ? [...s, `${CP}/src/server.ts`] : s])),
};

const pr = (n: number) => fixture.prs[n] as string[];
const pull = (changed: string[], extra = {}) => ({ eventName: "pull_request", draft: false, openspecUnarchived: false, changed, repoFiles, footprints, previous: null, ...extra });
const files = (plan: any, job: string) => plan.matrix[job].include.flatMap((g: any) => g.files).sort();
const states = (plan: any) => Object.fromEntries(Object.entries(plan.jobs).map(([k, j]: any) => [k, j.state]));
const groups = (plan: any, job: string) => plan.matrix[job].include.length;
// Pull request 436's first-run selection: its three changed tests and server.test.ts, named after its changed server.ts.
const firstRun436 = [`${CP}/test/app-run-header.test.ts`, `${CP}/test/host-runner.test.ts`, `${CP}/test/plugin-discovery-deadline.test.ts`, `${CP}/test/server.test.ts`];

describe("first run on real pull requests", () => {
  it("runs nothing for a docs-only pull request", () => {
    const plan = planCi(config, pull(pr(403)));
    expect(plan.mode).toBe("reached");
    expect(states(plan)).toEqual({ names: "skip", "control-panel": "skip", tools: "skip" });
    expect(plan.matrix).toEqual({});
  });

  it("runs only the changed test when only a test changed, never a configured smoke file", () => {
    const plan = planCi(config, pull(pr(418)));
    expect(plan.jobs.tools.state).toBe("skip");
    expect(files(plan, "control-panel")).toEqual([`${CP}/test/rendering-settings.test.ts`]);
  });

  it("runs the changed tests, the tests named after a changed source file and the few tests that loaded one", () => {
    const plan = planCi(config, pull(pr(436)));
    expect(files(plan, "control-panel")).toEqual(firstRun436);
    expect(plan.jobs["control-panel"].full).toBe(false);
    expect(plan.jobs.names.state).toBe("run");
  });

  it("reaches a second test through a source file only a few tests load", () => {
    const plan = planCi(config, pull(pr(401)));
    expect(files(plan, "control-panel")).toEqual([`${CP}/test/delivery-gates.test.ts`, `${CP}/test/portable-verifier.test.ts`, `${CP}/test/vendor-delivery-gates.test.ts`]);
  });

  it("selects the tool job only for a tool change", () => {
    const plan = planCi(config, pull(pr(419)));
    expect(plan.jobs["control-panel"].state).toBe("skip");
    expect(files(plan, "tools")).toEqual(["tools/pc-checks/pc-checks.test.mjs"]);
  });

  it("leaves a changed file no test covers for the nightly instead of running the job's full set", () => {
    // The fixture file under test/ belongs to no test's footprint and no test is named after it.
    const plan = planCi(config, pull(pr(430)));
    expect(plan.jobs["control-panel"].full).toBe(false);
    expect(files(plan, "control-panel")).toEqual([`${CP}/test/design-tokens.test.ts`]);
    expect(plan.nightly.uncovered).toEqual([`${CP}/test/prerequisite-built-package.fixture.ts`]);
  });

  it("without a footprint map runs the changed tests and the tests named after changed files, never the full set", () => {
    const plan = planCi(config, pull(pr(436), { footprints: null }));
    expect(plan.jobs["control-panel"].full).toBe(false);
    expect(files(plan, "control-panel")).toEqual(firstRun436);
    // host-run.js has no namesake and, without the map, no known test.
    expect(plan.nightly.uncovered).toEqual([`${CP}/ui/apps/host-run.js`]);
  });

  it("runs a test the nightly map has never seen when it imports a changed file", () => {
    const without = { tests: Object.fromEntries(Object.entries(footprints.tests).filter(([t]) => !t.endsWith("/vendor-delivery-gates.test.ts"))) };
    const unseen = `${CP}/test/vendor-delivery-gates.test.ts`;
    expect(files(planCi(config, pull(pr(401), { footprints: without })), "control-panel")).not.toContain(unseen);
    const imports = { [unseen]: [`${CP}/src/delivery-gates.ts`] };
    expect(files(planCi(config, pull(pr(401), { footprints: without, imports })), "control-panel")).toContain(unseen);
  });

  it("reaches a job through a changed file its tests load even outside the job's inputs", () => {
    const shared = { tests: { ...footprints.tests, [`${CP}/test/host-runner.test.ts`]: [`${CP}/test/host-runner.test.ts`, "packages/shared/util.ts"] } };
    const plan = planCi(config, pull(["packages/shared/util.ts"], { footprints: shared }));
    expect(files(plan, "control-panel")).toEqual([`${CP}/test/host-runner.test.ts`]);
  });

  it("leaves a changed global input for the nightly instead of running everything", () => {
    const plan = planCi(config, pull(["docs/debug.md", "pnpm-lock.yaml"]));
    expect(plan.mode).toBe("reached");
    expect(states(plan)).toEqual({ names: "skip", "control-panel": "skip", tools: "skip" });
    expect(plan.nightly.global).toEqual(["pnpm-lock.yaml"]);
  });

  describe("a changed shared file", () => {
    it("runs only the tests named after a file more tests load than first_run.shared allows", () => {
      const plan = planCi(config, pull(pr(436), { footprints: serverShared }));
      expect(files(plan, "control-panel")).toEqual(firstRun436);
      // Every control-panel test but server.test.ts loads server.ts; three of them run anyway as changed tests.
      expect(plan.nightly.shared).toEqual([{ file: `${CP}/src/server.ts`, owners: allCpTests.length - 1, left: allCpTests.length - 4 }]);
    });

    it("treats a file more tests import than first_run.shared allows as shared", () => {
      const importers = allCpTests.filter((t) => t !== `${CP}/test/delivery-gates.test.ts`).slice(0, 3);
      const imports = Object.fromEntries(importers.map((t) => [t, [`${CP}/src/delivery-scan.ts`]]));
      const change = [`${CP}/src/delivery-scan.ts`];
      expect(files(planCi(config, pull(change, { footprints: null, imports })), "control-panel")).toEqual(importers.sort());
      const plan = planCi({ ...config, first_run: { shared: 2 } }, pull(change, { footprints: null, imports }));
      expect(plan.jobs["control-panel"].state).toBe("skip");
      expect(plan.nightly.shared).toEqual([{ file: `${CP}/src/delivery-scan.ts`, owners: 3, left: 3 }]);
    });
  });
});

describe("first-run limits", () => {
  it("keeps the changed tests first and leaves the tests over the minute limit for the nightly", () => {
    // 401 selects delivery-gates (120 s) and portable-verifier (median 120 s) as changed, vendor-delivery-gates (median
    // 120 s) as loading a changed file: four minutes hold the two changed tests only.
    const plan = planCi({ ...config, first_run: { max_minutes: 4 } }, pull(pr(401)));
    expect(files(plan, "control-panel")).toEqual([`${CP}/test/delivery-gates.test.ts`, `${CP}/test/portable-verifier.test.ts`]);
    expect(plan.nightly.overLimit).toEqual([`${CP}/test/vendor-delivery-gates.test.ts`]);
  });

  it("skips a job whose every selected test is over the minute limit", () => {
    const plan = planCi({ ...config, first_run: { max_minutes: 1 } }, pull(pr(419)));
    expect(plan.jobs.tools).toMatchObject({ state: "skip", reason: "every selected test is over the 1-minute first-run limit: left for the nightly" });
  });

  it("always reruns a failed test, even over the minute limit", () => {
    const previous = { failed: true, runId: 91, changedSince: [], plan: null, jobs: [{ name: "Control panel tests 1/1", conclusion: "failure" }],
      reports: [{ job: "control-panel", group: 1, files: [`${CP}/test/host-runner.test.ts`] }] };
    const plan = planCi({ ...config, first_run: { max_minutes: 1 } }, pull(pr(436), { previous }));
    expect(files(plan, "control-panel")).toEqual([`${CP}/test/host-runner.test.ts`]);
  });

  it("gives a first-run job another runner only while its groups would each run longer than an even share of the limit", () => {
    const timed = (seconds: number) => ({ ...config, first_run: { max_jobs: 3 }, durations: Object.fromEntries(firstRun436.map((f) => [f, seconds])) });
    // Fifteen minutes over three runners is 300 s each: four 60 s tests fit one runner, four 200 s tests need three.
    expect(groups(planCi(timed(60), pull(pr(436))), "control-panel")).toBe(1);
    expect(groups(planCi(timed(200), pull(pr(436))), "control-panel")).toBe(3);
  });

  it("packs a first run by its minute limit, whatever min_group_seconds says", () => {
    const quick = { ...config, min_group_seconds: 0, durations: Object.fromEntries(allCpTests.map((f) => [f, 10])) };
    expect(groups(planCi(quick, pull(pr(436))), "control-panel")).toBe(1);
  });

  it("refuses a first_run that is not an object or has values out of range", () => {
    const run = (first_run: unknown) => () => planCi({ ...config, first_run }, pull(pr(436)));
    expect(run([])).toThrow("first_run must be an object");
    expect(run({ max_jobs: 1 })).toThrow("first_run.max_jobs is 1 but 2 test jobs can run on a pull request: raise it or merge the jobs");
    expect(run({ max_minutes: 0 })).toThrow("first_run.max_minutes must be a positive number");
    expect(run({ shared: -1 })).toThrow("first_run.shared must be a non-negative integer");
  });

  it("refuses a test_minutes that is not a positive number before any test job reads it", () => {
    const cpAs = (test_minutes: unknown) => () => planCi({ ...config, jobs: { ...config.jobs, "control-panel": { ...config.jobs["control-panel"], test_minutes } } }, pull(pr(436)));
    expect(cpAs("26")).toThrow("jobs.control-panel.test_minutes must be a positive number");
    expect(cpAs(0)).toThrow("jobs.control-panel.test_minutes must be a positive number");
    expect(cpAs(26)).not.toThrow();
  });
});

describe("what a first run leaves for the nightly", () => {
  it("names the shared-file tests, uncovered files, tests over the limit and global inputs in the plan summary", () => {
    const change = [...pr(436), "pnpm-lock.yaml", `${CP}/test/prerequisite-built-package.fixture.ts`];
    const plan = planCi({ ...config, first_run: { max_minutes: 8 } }, pull(change, { footprints: serverShared }));
    const lines = planSummary(plan).split("\n");
    // The changed tests take 90 + 120 + 240 s = 7.5 minutes; server.test.ts (median 120 s) does not fit in 8.
    expect(lines).toContain("First-run limit: 2 test jobs and 8 test minutes; this plan selects 7.5 minutes in 2 test jobs.");
    expect(lines.slice(lines.indexOf("Left for the nightly full run:") + 1)).toEqual([
      `- tests that load or import a changed shared file and are not named after it (${allCpTests.length - 4}): ${CP}/src/server.ts, used by ${allCpTests.length - 1}`,
      `- changed files no first-run test directly covers (1): ${CP}/test/prerequisite-built-package.fixture.ts`,
      `- tests over the 8-minute limit (1): ${CP}/test/server.test.ts`,
      "- changed global inputs, which a first run does not widen to every test: pnpm-lock.yaml",
    ]);
  });

  it("says so when the change leaves nothing for the nightly", () => {
    expect(planSummary(planCi(config, pull(pr(419))))).toContain("Left for the nightly full run: nothing this change touches.");
  });
});

describe("always job", () => {
  // Intent (owner's request): quick repository-wide checks such as types, file size and module boundaries run in every
  // first run, in one job, because no footprint reaches them.
  const withChecks = { ...config, jobs: { checks: { name: "Repository checks", always: true }, ...config.jobs } };

  it("runs on every pull request, a docs-only one included", () => {
    const plan = planCi(withChecks, pull(pr(403)));
    expect(states(plan)).toEqual({ checks: "run", names: "skip", "control-panel": "skip", tools: "skip" });
  });

  it("runs in fix, full, nightly and default-branch push plans, but not in draft, hold or skip plans", () => {
    const previous = { failed: true, runId: 91, changedSince: [], plan: null, jobs: [{ name: "Repository checks", conclusion: "success" }, { name: "Tool tests 1/1", conclusion: "failure" }], reports: [] };
    const running = {
      fix: pull(pr(419), { previous }),
      full: pull(pr(419), { conflictMerge: "4f1c2a9be0d3c7a1e5b2f6d8c9a0b1c2d3e4f5a6" }),
      schedule: { eventName: "schedule", repoFiles, footprints },
      push: { eventName: "push", repoFiles, footprints, changed: pr(419), push: { testedMode: null, greenMode: null } },
    };
    for (const ctx of Object.values(running)) expect(planCi(withChecks, ctx).jobs.checks.state).toBe("run");
    const resting = {
      draft: pull(pr(419), { draft: true }),
      hold: pull(pr(419), { openspecUnarchived: true }),
      skip: { eventName: "push", repoFiles, footprints, changed: pr(419), push: { testedMode: "reached", greenMode: "reached" } },
    };
    for (const ctx of Object.values(resting)) expect(planCi(withChecks, ctx).jobs.checks.state).toBe("skip");
  });

  it("refuses an always job with tests, one that is nightly_only and a value that is not a boolean", () => {
    const checksAs = (over: object) => ({ ...config, jobs: { ...config.jobs, checks: { name: "Repository checks", always: true, ...over } } });
    expect(() => planCi(checksAs({ tests: ["tools/**/*.test.mjs"] }), pull(pr(419)))).toThrow("jobs.checks cannot be always and have tests: an always job runs whole");
    expect(() => planCi(checksAs({ nightly_only: true }), pull(pr(419)))).toThrow("jobs.checks cannot be always and nightly_only");
    expect(() => planCi(checksAs({ always: "yes" }), pull(pr(419)))).toThrow("jobs.checks.always must be true or false");
  });
});

describe("whole job with covers", () => {
  // A whole job, such as a package's own test command, runs in a first run only for a change one of its tests covers.
  const tools = { name: "Tool tests", inputs: ["tools/**"], covers: ["tools/**/*.test.mjs"] };
  const whole = { ...config, jobs: { names: config.jobs.names, "control-panel": config.jobs["control-panel"], tools } };

  it("runs when one of its tests changed or directly covers a changed file", () => {
    expect(planCi(whole, pull(pr(419))).jobs.tools).toMatchObject({ state: "run", reason: "a test it runs is changed or directly covers a changed file" });
    const imports = { "tools/pc-checks/pc-checks.test.mjs": ["tools/pc-checks/tune.mjs"] };
    expect(planCi(whole, pull(["tools/pc-checks/tune.mjs"], { imports })).jobs.tools.state).toBe("run");
  });

  it("skips a change among its inputs that none of its tests covers, which a job without covers would run", () => {
    const plan = planCi(whole, pull(["tools/pc-checks/tune.mjs"]));
    expect(plan.jobs.tools).toMatchObject({ state: "skip", reason: "no test it runs is changed or directly covers a changed file: left for the nightly" });
    expect(plan.nightly.uncovered).toEqual(["tools/pc-checks/tune.mjs"]);
    const { covers, ...inputsOnly } = tools;
    expect(planCi({ ...whole, jobs: { ...whole.jobs, tools: inputsOnly } }, pull(["tools/pc-checks/tune.mjs"])).jobs.tools.state).toBe("run");
  });

  it("refuses covers on a test job", () => {
    const both = { ...config, jobs: { ...config.jobs, tools: { ...config.jobs.tools, covers: ["tools/**/*.test.mjs"] } } };
    expect(() => planCi(both, pull(pr(419)))).toThrow("jobs.tools.covers belongs to a whole job that is neither light nor always");
  });
});

describe("test imports", () => {
  it("resolves relative imports, dynamic imports, require and new URL to tracked files and ignores packages and escapes", () => {
    const test = `${CP}/test/host-runner.test.ts`;
    const tracked = new Set([test, `${CP}/src/host-runner.ts`, `${CP}/src/contracts.ts`, `${CP}/test/fixtures/host.json`, `${CP}/test/helpers/index.ts`, "packages/shared/legacy.cjs", "outside.js"]);
    const text = [
      'import { describe, it } from "vitest";',
      'import { runHost } from "../src/host-runner.js";',
      'import type { HostOptions } from "../src/contracts";',
      'const fixture = new URL("./fixtures/host.json", import.meta.url);',
      'const helpers = await import("./helpers");',
      'const legacy = require("../../shared/legacy.cjs");',
      'import "../../../../outside.js";',
      'import pkg from "@xrbuild/runtime";',
    ].join("\n");
    expect(importTargets(test, text, (p: string) => tracked.has(p))).toEqual([
      `${CP}/src/contracts.ts`, `${CP}/src/host-runner.ts`, `${CP}/test/fixtures/host.json`, `${CP}/test/helpers/index.ts`, "packages/shared/legacy.cjs",
    ]);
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

  it("tests everything once a commit merged the default branch with conflicts, even after a failed run", () => {
    // Intent (owner's request): a merge with conflicts still runs the full suite.
    const previous = { failed: true, runId: 91, changedSince: [], plan: null, jobs: [{ name: "Tool tests 1/1", conclusion: "failure" }], reports: [] };
    const plan = planCi(config, pull(pr(419), { conflictMerge: "4f1c2a9be0d3c7a1e5b2f6d8c9a0b1c2d3e4f5a6", previous }));
    expect(plan.mode).toBe("full");
    expect(plan.reason).toBe("commit 4f1c2a9be0d3 merged the default branch with conflicts");
    expect(files(plan, "control-panel")).toEqual(allCpTests);
    expect(plan.jobs.names.state).toBe("run");
  });

  describe("after a failed run", () => {
    const J = (name: string, conclusion: string) => ({ name, conclusion });
    const passedJobs = [J("names", "success"), J("Control panel tests 1/2", "success"), J("Control panel tests 2/2", "success"), J("Tool tests 1/1", "success")];
    const withJobs = (jobs: any[], over = {}) => ({ failed: true, runId: 91, jobs, reports: [], changedSince: [`${CP}/src/delivery-scan.ts`], ...over });
    const cpFailed = (over = {}) => withJobs(
      [J("names", "success"), J("Control panel tests 1/2", "failure"), J("Control panel tests 2/2", "success"), J("Tool tests 1/1", "success")],
      { reports: [{ job: "control-panel", group: 1, files: [`${CP}/test/host-runner.test.ts`] }], ...over },
    );

    it("reruns the failed tests and what the fix reaches, and skips a job that passed", () => {
      const plan = planCi(config, pull(pr(436), { previous: cpFailed() }));
      expect(plan.mode).toBe("fix");
      expect(files(plan, "control-panel")).toEqual([`${CP}/test/delivery-gates.test.ts`, `${CP}/test/host-runner.test.ts`]);
      expect(plan.jobs.tools.state).toBe("skip");
    });

    it("with fix_scope failed-only does not add what the fix reaches", () => {
      const plan = planCi({ ...config, fix_scope: "failed-only" }, pull(pr(436), { previous: cpFailed({ changedSince: [`${CP}/ui/app-run-header.js`] }) }));
      expect(files(plan, "control-panel")).toEqual([`${CP}/test/host-runner.test.ts`]);
    });

    it("with failed-plus-reach adds the test the fix reaches", () => {
      const plan = planCi(config, pull(pr(436), { previous: cpFailed({ changedSince: [`${CP}/ui/app-run-header.js`] }) }));
      expect(files(plan, "control-panel")).toContain(`${CP}/test/app-run-header.test.ts`);
    });

    it("leaves a global input the fix touches for the nightly", () => {
      const plan = planCi(config, pull(pr(436), { previous: cpFailed({ changedSince: ["package.json"] }) }));
      expect(files(plan, "control-panel")).toEqual([`${CP}/test/host-runner.test.ts`]);
      expect(plan.nightly.global).toEqual(["package.json"]);
    });

    it("reruns a failed group's previous selection when the group wrote no failed test file", () => {
      const prior = { mode: "reached", jobs: { "control-panel": { state: "run", full: false, files: [`${CP}/test/host-runner.test.ts`, `${CP}/test/server.test.ts`] } } };
      const plan = planCi(config, pull(pr(436), { previous: cpFailed({ reports: [], plan: prior }) }));
      expect(plan.jobs["control-panel"].full).toBe(false);
      // The previous selection, and delivery-gates, which loads the fix's delivery-scan.ts.
      expect(files(plan, "control-panel")).toEqual([`${CP}/test/delivery-gates.test.ts`, `${CP}/test/host-runner.test.ts`, `${CP}/test/server.test.ts`]);
    });

    it("runs the first-run selection, not the job's full set, when a group failed without a report and no plan names its files", () => {
      const jobs = [J("Control panel tests 1/2", "failure"), J("Control panel tests 2/2", "failure"), J("names", "success"), J("Tool tests 1/1", "success")];
      const reports = [{ job: "control-panel", group: 1, files: [`${CP}/test/host-runner.test.ts`] }];
      for (const previous of [cpFailed({ reports: [] }), withJobs(jobs, { reports })]) {
        const plan = planCi(config, pull(pr(436), { previous }));
        expect(plan.jobs["control-panel"].full).toBe(false);
        expect(files(plan, "control-panel")).toEqual(firstRun436);
      }
    });

    it("reruns a failed plain job", () => {
      const plan = planCi(config, pull(pr(436), { previous: withJobs([...passedJobs.slice(1), J("names", "failure")], { changedSince: [] }) }));
      expect(plan.jobs.names.state).toBe("run");
      expect(plan.jobs["control-panel"].state).toBe("skip");
    });

    it("plans a test job that never ran in the previous run from the whole pull request", () => {
      // A failed run whose plan could not be read, where only the light job ran: no test job ran at all.
      const plan = planCi(config, pull(pr(436), { previous: withJobs([J("names", "failure")], { changedSince: [`${CP}/src/delivery-scan.ts`] }) }));
      expect(files(plan, "control-panel")).toEqual(firstRun436);
    });

    it("plans jobs skipped behind a failed plan job from the whole pull request", () => {
      const jobs = [J("plan", "failure"), J("names", "skipped"), J("Control panel tests 1/2", "skipped"), J("Tool tests 1/1", "skipped")];
      expect(files(planCi(config, pull(pr(436), { previous: withJobs(jobs) })), "control-panel")).toEqual(firstRun436);
    });

    it("treats a cancelled group as not run, never as passed", () => {
      const jobs = [J("names", "success"), J("Control panel tests 1/2", "cancelled"), J("Control panel tests 2/2", "success"), J("Tool tests 1/1", "failure")];
      const plan = planCi(config, pull(pr(436), { previous: withJobs(jobs, { changedSince: [] }) }));
      expect(files(plan, "control-panel")).toEqual(firstRun436);
    });

    it("finds jobs a calling workflow prefixed", () => {
      const jobs = [J("ci / names", "success"), J("ci / Control panel tests 1/2", "failure"), J("ci / Control panel tests 2/2", "success"), J("ci / Tool tests 1/1", "success")];
      const reports = [{ job: "control-panel", group: 1, files: [`${CP}/test/host-runner.test.ts`] }];
      const plan = planCi(config, pull(pr(436), { previous: withJobs(jobs, { reports, changedSince: [] }) }));
      expect(files(plan, "control-panel")).toEqual([`${CP}/test/host-runner.test.ts`]);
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

    it("leaves a job that passed and is not reached skipped", () => {
      const plan = planCi(config, pull(pr(419), { previous: withJobs([...passedJobs.slice(0, 3), J("Tool tests 1/1", "failure")], { reports: [{ job: "tools", group: 1, files: ["tools/pc-checks/pc-checks.test.mjs"] }], changedSince: ["tools/pc-checks/pc-checks.mjs"] }) }));
      expect(plan.jobs["control-panel"].state).toBe("skip");
      expect(files(plan, "tools")).toEqual(["tools/pc-checks/pc-checks.test.mjs"]);
    });
  });

  describe("push to the default branch", () => {
    const push = (over = {}) => ({ eventName: "push", repoFiles, footprints, changed: pr(419), push: { testedMode: null, greenMode: null }, ...over });
    it("runs what the merge reaches when no green run of the merged pull request tested it", () => {
      const plan = planCi(config, push());
      expect(plan.mode).toBe("reached");
      expect(files(plan, "tools")).toEqual(["tools/pc-checks/pc-checks.test.mjs"]);
    });
    it("is skipped when the merged pull request's green reached or full run tested the same tree", () => {
      for (const testedMode of ["reached", "full"]) {
        const plan = planCi(config, push({ push: { testedMode, greenMode: testedMode } }));
        expect(plan.mode).toBe("skip");
        expect(states(plan)).toEqual({ names: "skip", "control-panel": "skip", tools: "skip" });
      }
    });
    it("under main_push full is skipped only after a green full run, never a reached one", () => {
      const full = { ...config, main_push: "full" };
      expect(planCi(full, push({ push: { testedMode: "reached", greenMode: "reached" } })).mode).toBe("full");
      expect(planCi(full, push({ push: { testedMode: "full", greenMode: "full" } })).mode).toBe("skip");
    });
    it("runs only the always jobs after a green first run, fix round, full run or retry of the merged pull request", () => {
      // Intent (owner's request): a push to main after a merge repeats no test the pull request ran; the nightly follows.
      const withChecks = { ...config, jobs: { checks: { name: "Repository checks", always: true }, ...config.jobs } };
      for (const greenMode of ["reached", "fix", "full", "retry"]) {
        const plan = planCi(withChecks, push({ push: { testedMode: null, greenMode } }));
        expect(plan.mode).toBe("checks");
        expect(states(plan)).toEqual({ checks: "run", names: "skip", "control-panel": "skip", tools: "skip" });
      }
    });
    it("runs everything when main_push is full, the diff is unknown or a global input changed", () => {
      expect(planCi({ ...config, main_push: "full" }, push()).mode).toBe("full");
      expect(planCi(config, push({ changed: null })).mode).toBe("full");
      const plan = planCi(config, push({ changed: ["docs/debug.md", "pnpm-lock.yaml"] }));
      expect(plan.mode).toBe("full");
      expect(plan.reason).toBe("a global input changed");
      expect(files(plan, "control-panel")).toEqual(allCpTests);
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

  it("never runs on a pull request, even when its inputs change or the plan is full", () => {
    // The previous run was a full one after a conflict merge: control-panel failed and the host lane was skipped.
    const previous = {
      failed: true, runId: 91, changedSince: hostChange, plan: null,
      jobs: [J("names", "success"), J("Control panel tests 1/1", "failure"), J("Tool tests 1/1", "success"), J("Host build and tests", "skipped")],
      reports: [{ job: "control-panel", group: 1, files: [`${CP}/test/host-runner.test.ts`] }],
    };
    const cases = {
      reached: pull(hostChange),
      full: pull(hostChange, { conflictMerge: "4f1c2a9be0d3c7a1e5b2f6d8c9a0b1c2d3e4f5a6" }),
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
      const plan = planCi({ ...withHost, main_push }, { eventName: "push", repoFiles, footprints, changed: hostChange, push: { testedMode: null, greenMode: null } });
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

  it("does not split a handful of first-run files across every group of the cap", () => {
    const quick = { ...config, durations: Object.fromEntries(allCpTests.map((f) => [f, 10])) };
    const plan = planCi(quick, pull(pr(436)));
    expect(files(plan, "control-panel")).toHaveLength(4);
    expect(plan.matrix["control-panel"].include).toHaveLength(1);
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

describe("reads declarations", () => {
  const reader = `${CP}/test/design-tokens.test.ts`;
  const source = `${CP}/src/server.ts`;
  const withReads = { ...config, reads: { [`${CP}/test/design-*.test.ts`]: [`${CP}/src/**/*.ts`] }, first_run: { shared: 0 } };

  it("selects matching readers outside their job inputs even for shared files", () => {
    const plan = planCi(withReads, pull([source], { footprints: serverShared }));
    expect(files(plan, "control-panel")).toContain(reader);
    expect(plan.nightly.uncovered).not.toContain(source);
    const outside = { ...withReads, reads: { [reader]: ["assets/**"] } };
    expect(files(planCi(outside, pull(["assets/style.css"])), "control-panel")).toContain(reader);
  });

  it("selects a reader of a changed test file", () => {
    const changed = `${CP}/test/server.test.ts`;
    const plan = planCi({ ...config, reads: { [reader]: [changed] } }, pull([changed]));
    expect(files(plan, "control-panel")).toContain(reader);
    expect(files(plan, "control-panel")).toContain(changed);
  });

  it("includes readers in fix rounds and respects the minute limit", () => {
    const previous = { failed: true, runId: 91, changedSince: [source], plan: null,
      jobs: [{ name: "Control panel tests 1/1", conclusion: "success" }, { name: "Tool tests 1/1", conclusion: "failure" }], reports: [] };
    expect(files(planCi(withReads, pull([source], { previous })), "control-panel")).toContain(reader);
    const limited = planCi({ ...withReads, first_run: { shared: 0, max_minutes: 0.1 } }, pull([source]));
    expect(limited.nightly.overLimit).toContain(reader);
  });

  it("counts a whole reader job against the minute limit", () => {
    const test = "tools/pc-checks/pc-checks.test.mjs";
    const whole = { ...config, jobs: { tools: { covers: [test] } }, durations: { [test]: 120 },
      first_run: { max_minutes: 1 }, reads: { [test]: ["assets/**"] } };
    const plan = planCi(whole, pull(["assets/page.html"]));
    expect(plan.jobs.tools.state).toBe("skip");
    expect(plan.nightly.overLimit).toContain(test);
    expect(planCi({ ...whole, first_run: { max_minutes: 2 } }, pull(["assets/page.html"])).jobs.tools.state).toBe("run");
    const measured = { ...whole, jobs: { tools: { covers: [test], duration_seconds: 30 } } };
    expect(planCi(measured, pull(["assets/page.html"])).jobs.tools.state).toBe("run");
    expect(planCi(whole, pull([test])).jobs.tools.state).toBe("run");
    expect(() => planCi({ ...whole, jobs: { tools: { covers: [test], duration_seconds: 0 } } }, pull([]))).toThrow("duration_seconds");
  });

  it("reaches whole jobs and rejects malformed maps", () => {
    const whole = { ...withReads, jobs: { tools: { covers: ["tools/**/*.test.mjs"] } }, reads: { "tools/**/*.test.mjs": ["assets/**"] } };
    expect(planCi(whole, pull(["assets/page.html"])).jobs.tools.state).toBe("run");
    expect(() => planCi({ ...config, reads: [] }, pull([]))).toThrow("reads must map");
    expect(() => planCi({ ...config, reads: { "*.test.ts": "src/**" } }, pull([]))).toThrow("must be a list of strings");
  });
});
