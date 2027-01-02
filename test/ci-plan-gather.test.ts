// Guards the planner's GitHub reads: what gather collects from runs, jobs and artifacts, and that a failing read is
// reported as a warning instead of silently planning more tests. The git repository is real; `gh` is a canned stand-in
// answering with GitHub's response shapes, so this proves the handling of answers, not GitHub itself.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { normalizeConfig, planCi } from "../scripts/ci-plan-core.mjs";
import { gather, readsSummary } from "../scripts/ci-plan.mjs";

const raw = { jobs: { node: { tests: ["test/**/*.test.js"], inputs: ["src/**"] } }, max_test_jobs: { pull_request: 4, night: 6 } };
const config = normalizeConfig(raw);
let repo: string;
let base: string;
let head: string;
let env: Record<string, string>;

const git = (...a: string[]) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" }).trim();
const commit = (file: string, text: string, message: string) => {
  mkdirSync(join(repo, file, ".."), { recursive: true });
  writeFileSync(join(repo, file), text);
  git("add", "-A");
  git("commit", "-q", "-m", message);
  return git("rev-parse", "HEAD");
};

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), "ci-gather-"));
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.test");
  git("config", "commit.gpgsign", "false");
  mkdirSync(join(repo, "src"));
  mkdirSync(join(repo, "test"));
  writeFileSync(join(repo, "src/b.js"), "export const b = 1;\n");
  for (const name of ["a", "b"]) {
    writeFileSync(join(repo, `test/${name}.test.js`), `import assert from "node:assert/strict";\nimport { ${name} } from "../src/${name}.js";\nassert.ok(${name} > 0);\n`);
  }
  base = commit("src/a.js", "export const a = 1;\n", "feat: add planner fixture");
  head = commit("src/b.js", "export const b = 2;\n", "fix: update b");
  const event = join(repo, ".event.json");
  writeFileSync(event, JSON.stringify({ pull_request: { number: 7, draft: false, base: { sha: base }, head: { sha: head } }, repository: { default_branch: "main" } }));
  env = { GITHUB_REPOSITORY: "o/r", GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: event, GITHUB_RUN_ID: "100", GITHUB_WORKFLOW_REF: "o/r/.github/workflows/ci.yml@refs/pull/7/merge" };
});
afterAll(() => rmSync(repo, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());

const logged = () => (console.log as unknown as { mock: { calls: string[][] } }).mock.calls.map((c) => c[0]);

describe("gather", () => {
  it("warns for each read that fails and reports that nothing was read", () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const denied = () => { throw Object.assign(new Error("failed"), { stderr: "HTTP 403: Resource not accessible by integration" }); };
    const ctx = gather({ env, config, cwd: repo, gh: denied });
    const warnings = logged().filter((l) => l.startsWith("::warning"));
    expect(warnings).toEqual([
      "::warning title=CI plan::reading the previous run failed (HTTP 403: Resource not accessible by integration); planning without it",
      "::warning title=CI plan::listing the scheduled and dispatched runs failed (HTTP 403: Resource not accessible by integration); planning without it",
    ]);
    expect(ctx.previous).toBeNull();
    expect(readsSummary(ctx.reads)).toBe("GitHub reads: previous failed run none, footprint map from run none, merged pull request none.");
  });

  it("reads the previous failed run, its jobs, reports and plan, and the map of the newest night whose footprints job passed", () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const documents: Record<string, Record<string, unknown>> = {
      "91:failed-tests*": { "failed-tests.json": { version: 1, job: "node", group: 1, files: ["test/a.test.js"] } },
      "91:ci-plan": { "ci-plan.json": { version: 1, mode: "reached", jobs: { node: { state: "run" } } } },
      // Night 55 failed elsewhere but its footprints job passed; night 60 failed before uploading a map; 70 was cancelled.
      "55:ci-footprints": { "ci-footprints.json": { version: 1, tests: { "test/a.test.js": ["src/a.js"] } } },
      "50:ci-footprints": { "ci-footprints.json": { version: 1, tests: { "test/a.test.js": ["src/old.js"] } } },
      "70:ci-footprints": { "ci-footprints.json": { version: 1, tests: { "test/a.test.js": ["src/cancelled.js"] } } },
    };
    const gh = (args: string[]) => {
      if (args[0] === "run") {
        const [, , id, , , , pattern, , dir] = args;
        const docs = documents[`${id}:${pattern}`];
        if (!docs) throw Object.assign(new Error("x"), { stderr: "no valid artifacts found to download" });
        for (const [name, doc] of Object.entries(docs)) writeFileSync(join(dir, name), JSON.stringify(doc));
        return "";
      }
      const path = args[1];
      if (path.includes("event=pull_request&status=completed")) {
        return JSON.stringify({ workflow_runs: [
          { id: 80, conclusion: "success", created_at: "2026-12-23T08:00:00Z", head_sha: "x", pull_requests: [{ number: 7 }] },
          { id: 91, conclusion: "failure", created_at: "2026-12-23T09:00:00Z", head_sha: base, pull_requests: [{ number: 7 }] },
          { id: 92, conclusion: "failure", created_at: "2026-12-23T09:30:00Z", head_sha: "y", pull_requests: [{ number: 8 }] },
        ] });
      }
      if (path.includes("/runs/91/jobs")) return JSON.stringify({ jobs: [{ name: "Node tests 1/1", conclusion: "failure" }] });
      if (path.includes("event=schedule")) {
        return JSON.stringify({ workflow_runs: [
          { id: 70, conclusion: "cancelled", created_at: "2026-12-23T03:00:00Z" },
          { id: 60, conclusion: "failure", created_at: "2026-12-22T03:00:00Z" },
          { id: 55, conclusion: "failure", created_at: "2026-12-21T03:00:00Z" },
          { id: 50, conclusion: "success", created_at: "2026-12-20T03:00:00Z" },
        ] });
      }
      if (path.includes("event=workflow_dispatch")) return JSON.stringify({ workflow_runs: [] });
      throw new Error(`unexpected ${path}`);
    };
    const ctx = gather({ env, config, cwd: repo, gh });
    expect(logged().filter((l) => l.startsWith("::warning"))).toEqual([]);
    expect(ctx.previous).toMatchObject({
      runId: 91, headSha: base, jobs: [{ name: "Node tests 1/1", conclusion: "failure" }],
      reports: [{ job: "node", group: 1, files: ["test/a.test.js"] }], plan: { mode: "reached", jobs: { node: { state: "run" } } },
      changedSince: ["src/b.js"],
    });
    expect(ctx.footprints).toEqual({ version: 1, tests: { "test/a.test.js": ["src/a.js"] } });
    expect(readsSummary(ctx.reads)).toBe("GitHub reads: previous failed run 91, footprint map from run 55, merged pull request none.");
  });

  // Pull requests should test only what they reach from their first run, so a map from a dispatched full run counts as
  // much as a nightly's: a repository whose schedule has not fired yet still gets one.
  describe("the footprint map's run", () => {
    type Run = { id: number; status: "in_progress" | "completed"; conclusion: string | null; created_at: string; map?: boolean };
    const footprints = { version: 1, tests: { "test/a.test.js": ["src/a.js"], "test/b.test.js": ["src/b.js"] } };
    const github = (runs: { schedule: Run[]; workflow_dispatch: Run[] }) => (args: string[]) => {
      if (args[0] === "run") {
        const [, , id, , , , pattern, , dir] = args;
        const run = [...runs.schedule, ...runs.workflow_dispatch].find((r) => r.id === Number(id));
        if (pattern !== "ci-footprints" || !run?.map) {
          throw Object.assign(new Error("run has only other artifacts such as ci-plan"), { stderr: "no artifact matches any of the names or patterns provided" });
        }
        writeFileSync(join(dir, "ci-footprints.json"), JSON.stringify(footprints));
        return "";
      }
      const path = args[1];
      if (path.includes("event=pull_request&status=completed")) return JSON.stringify({ workflow_runs: [] });
      const query = new URLSearchParams(path.split("?")[1]);
      const event = query.get("event");
      if (query.get("branch") === "main" && (event === "schedule" || event === "workflow_dispatch")) {
        const status = query.get("status");
        // GitHub lists the newest runs first and at most per_page of them (30 without it).
        const newest = runs[event].filter((r) => !status || r.status === status).sort((a, b) => b.created_at.localeCompare(a.created_at));
        return JSON.stringify({ workflow_runs: newest.slice(0, Number(query.get("per_page") ?? 30)) });
      }
      throw new Error(`unexpected ${path}`);
    };
    const mapRun = (runs: { schedule: Run[]; workflow_dispatch: Run[] }) => {
      vi.spyOn(console, "log").mockImplementation(() => {});
      const ctx = gather({ env, config, cwd: repo, gh: github(runs) });
      expect(logged().filter((l) => l.startsWith("::warning"))).toEqual([]);
      return ctx;
    };

    // Replays the window when the scheduled footprint upload had finished but the host job was still running.
    it("reads a scheduled full run's uploaded map while the run is in progress", () => {
      const ctx = mapRun({
        schedule: [{ id: 51914212618, status: "in_progress", conclusion: null, created_at: "2026-12-26T07:15:35Z", map: true }],
        workflow_dispatch: [],
      });
      expect(planCi(raw, ctx).jobs.node).toMatchObject({ state: "run", full: false, files: ["test/b.test.js"] });
      expect(ctx.reads.footprintRun).toBe(51914212618);
    });

    it("reads a dispatched full run's uploaded map while the run is in progress", () => {
      const ctx = mapRun({
        schedule: [],
        workflow_dispatch: [{ id: 51755825720, status: "in_progress", conclusion: null, created_at: "2026-12-25T08:32:10Z", map: true }],
      });
      expect(readsSummary(ctx.reads)).toBe("GitHub reads: previous failed run none, footprint map from run 51755825720, merged pull request none.");
    });

    it("keeps using the latest available map while a newer full run has only other artifacts", () => {
      const nightly: Run = { id: 55, status: "completed", conclusion: "failure", created_at: "2026-12-24T07:30:00Z", map: true };
      const dispatch: Run = { id: 65, status: "in_progress", conclusion: null, created_at: "2026-12-24T12:00:00Z" };
      const olderDispatch: Run = { id: 52, status: "completed", conclusion: "success", created_at: "2026-12-23T12:00:00Z", map: true };
      expect(mapRun({ schedule: [nightly], workflow_dispatch: [dispatch, olderDispatch] }).reads.footprintRun).toBe(55);
      expect(mapRun({ schedule: [nightly], workflow_dispatch: [{ ...dispatch, map: true }, olderDispatch] }).reads.footprintRun).toBe(65);
    });

    // Task brief: footprint maps keep working when the nightly gate holds back all but one of a night's nine tries. Hourly
    // tries 17:17 to 01:17 UTC, each created seven hours late as GitHub's slow queue created them in December 2026; the
    // first created after 01:00 UTC (02:00 Warsaw) ran the night's work. Last night's run failed before its map was
    // uploaded, so the map is the night before's, behind sixteen newer runs.
    it("finds the map of the night before behind the held-back tries of two nights", () => {
      const night = (evening: string, first: number, claimedMap: boolean): Run[] => Array.from({ length: 9 }, (_, i) => {
        const created = new Date(Date.parse(`${evening}T17:17:00Z`) + (i + 7) * 3600_000).toISOString().replace(".000Z", "Z");
        return { id: first + i, status: "completed", conclusion: i === 1 && !claimedMap ? "failure" : "success", created_at: created, map: i === 1 && claimedMap };
      });
      const schedule = [...night("2026-12-27", 52200000000, true), ...night("2026-12-28", 52400000000, false)];
      expect(mapRun({ schedule, workflow_dispatch: [] }).reads.footprintRun).toBe(52200000001);
    });
  });

  describe("the previous run of a pull request", () => {
    // Pull request 7's completed runs, oldest first, each with the plan mode its own ci-plan artifact records.
    const github = (runs: { id: number; conclusion: string; mode: string }[]) => (args: string[]) => {
      if (args[0] === "run") {
        const [, , id, , , , pattern, , dir] = args;
        const run = runs.find((r) => r.id === Number(id));
        if (pattern !== "ci-plan" || !run) throw Object.assign(new Error("x"), { stderr: "no valid artifacts found to download" });
        writeFileSync(join(dir, "ci-plan.json"), JSON.stringify({ version: 1, mode: run.mode, jobs: {} }));
        return "";
      }
      const path = args[1];
      if (path.includes("event=pull_request&status=completed")) {
        return JSON.stringify({ workflow_runs: runs.map((r, i) => ({ id: r.id, conclusion: r.conclusion, created_at: `2026-12-23T1${i}:00:00Z`, head_sha: base, pull_requests: [{ number: 7 }] })) });
      }
      if (/runs\/\d+\/jobs/.test(path)) return JSON.stringify({ jobs: [{ name: "Node tests 1/1", conclusion: "failure" }] });
      if (/event=(schedule|workflow_dispatch)&/.test(path)) return JSON.stringify({ workflow_runs: [] });
      throw new Error(`unexpected ${path}`);
    };
    const read = (gh: (a: string[]) => string) => {
      vi.spyOn(console, "log").mockImplementation(() => {});
      const ctx = gather({ env, config, cwd: repo, gh });
      expect(logged().filter((l) => l.startsWith("::warning"))).toEqual([]);
      return ctx;
    };

    // A finalization push may cancel the OpenSpec hold run or find it already finished; the finalized head must plan the
    // same either way, and as reached, so its green run lets the merge's push skip its tree.
    it("plans the head after a finished hold or light run as reached, the same plan as after a cancelled one", () => {
      for (const mode of ["hold", "light"]) {
        const [finished, cancelled] = ["failure", "cancelled"].map((conclusion) => read(github([{ id: 95, conclusion, mode }])));
        expect(finished.previous).toBeNull();
        expect(planCi(raw, finished).mode).toBe("reached");
        expect(planCi(raw, finished)).toEqual(planCi(raw, cancelled));
      }
    });

    it("builds the fix plan on the failed run before a hold run, as when the hold run was cancelled", () => {
      const runs = (conclusion: string) => [{ id: 91, conclusion: "failure", mode: "reached" }, { id: 95, conclusion, mode: "hold" }];
      const [finished, cancelled] = ["failure", "cancelled"].map((conclusion) => read(github(runs(conclusion))));
      expect(finished.previous).toMatchObject({ runId: 91, plan: { mode: "reached" } });
      expect(finished.previous).toEqual(cancelled.previous);
      expect(readsSummary(finished.reads)).toBe("GitHub reads: previous failed run 91, footprint map from run none, merged pull request none.");
    });
  });

  describe("the default-branch push's merged pull request read", () => {
    const pushEnv = () => {
      const event = join(repo, ".push-event.json");
      writeFileSync(event, JSON.stringify({ before: base, after: head, repository: { default_branch: "main" } }));
      return { ...env, GITHUB_EVENT_NAME: "push", GITHUB_EVENT_PATH: event };
    };
    // GitHub's answers for a merged pull request 7 whose head commit "pr-head" has run modes by run id.
    const github = (over: { trees?: Record<string, string>; pulls?: unknown[]; modes?: Record<number, string>;
      retry?: { id: number; mode: string } } = {}) => {
      const trees = over.trees ?? { [head]: "tree-1", "pr-head": "tree-1" };
      const pulls = over.pulls ?? [{ number: 7, merge_commit_sha: head, merged_at: "2026-12-23T10:00:00Z", head: { sha: "pr-head" } }];
      const modes = over.modes ?? { 11: "fix", 12: "reached", 13: "light" };
      return (args: string[]) => {
        if (args[0] === "run") {
          const [, , id, , , , pattern, , dir] = args;
          const mode = pattern === "ci-plan" ? modes[Number(id)] : pattern === "ci-plan-attempt-2" && Number(id) === over.retry?.id ? over.retry.mode : null;
          if (!mode) throw Object.assign(new Error("x"), { stderr: "no valid artifacts found to download" });
          writeFileSync(join(dir, "ci-plan.json"), JSON.stringify({ version: 1, mode, jobs: {} }));
          return "";
        }
        const path = args[1];
        if (path === `repos/o/r/commits/${head}/pulls`) return JSON.stringify(pulls);
        const commit = /commits\/([^/]+)$/.exec(path)?.[1];
        if (commit && trees[commit]) return JSON.stringify({ commit: { tree: { sha: trees[commit] } } });
        const run = (id: number) => ({ id, run_attempt: id === over.retry?.id ? 2 : 1, status: "completed", conclusion: "success", head_sha: "pr-head" });
        if (path.includes("head_sha=pr-head")) return JSON.stringify({ workflow_runs: Object.keys(modes).map((id) => {
          const detail = run(Number(id));
          if (detail.id !== over.retry?.id) return detail;
          const { run_attempt, ...listed } = detail;
          return listed;
        }) });
        const runId = /\/actions\/runs\/(\d+)$/.exec(path)?.[1];
        if (runId) return JSON.stringify(run(Number(runId)));
        if (/event=(schedule|workflow_dispatch)&/.test(path)) return JSON.stringify({ workflow_runs: [] });
        throw new Error(`unexpected ${path}`);
      };
    };
    const read = (gh: (a: string[]) => string) => {
      vi.spyOn(console, "log").mockImplementation(() => {});
      const ctx = gather({ env: pushEnv(), config, cwd: repo, gh });
      expect(logged().filter((l) => l.startsWith("::warning"))).toEqual([]);
      return ctx;
    };

    it("names the merged pull request and its reached run when the tree is the same and fix and light runs also exist", () => {
      const ctx = read(github());
      expect(ctx.push).toEqual({ testedMode: "reached", greenMode: "reached" });
      expect(ctx.reads.testedPullRequest).toBe(7);
    });

    it("prefers a green full run", () => {
      expect(read(github({ modes: { 11: "reached", 12: "full" } })).push).toEqual({ testedMode: "full", greenMode: "full" });
    });

    // A native retry verifies only the failed files; it must not credit the original failed full plan to a default push.
    // It still finishes testing the change, so the push runs its always jobs instead of the tests again.
    it("does not skip default-branch CI based on a successful focused retry of a failed full run", () => {
      const ctx = read(github({ modes: { 11: "full" }, retry: { id: 11, mode: "retry" } }));
      expect(ctx.push).toEqual({ testedMode: null, greenMode: "retry" });
      expect(planCi(raw, ctx).mode).toBe("checks");
    });

    it("credits a green fix round with testing the change but not the tree", () => {
      expect(read(github({ modes: { 11: "fix", 12: "light", 13: "hold" } })).push).toEqual({ testedMode: null, greenMode: "fix" });
    });

    it("credits the change but not the tree when the pull request head has a different tree", () => {
      const ctx = read(github({ trees: { [head]: "tree-1", "pr-head": "tree-2" } }));
      expect(ctx.push).toEqual({ testedMode: null, greenMode: "reached" });
      expect(ctx.reads.testedPullRequest).toBe(7);
    });

    it("finds nothing when only light or hold runs were green", () => {
      const ctx = read(github({ modes: { 12: "light", 13: "hold" } }));
      expect(ctx.push).toEqual({ testedMode: null, greenMode: null });
      expect(ctx.reads.testedPullRequest).toBeNull();
    });

    it("finds nothing when no merged pull request names the commit", () => {
      const other = { number: 9, merge_commit_sha: "someone-else", merged_at: "2026-12-23T10:00:00Z", head: { sha: "pr-head" } };
      const unmerged = { number: 7, merge_commit_sha: head, merged_at: null, head: { sha: "pr-head" } };
      for (const pulls of [[], [other], [unmerged]]) expect(read(github({ pulls })).push).toEqual({ testedMode: null, greenMode: null });
    });
  });

  // Intent (owner's request): a merge with conflicts still runs the full suite. The repository is real, so git itself
  // decides which merges of the default branch had conflicts to resolve.
  describe("a pull request that merged the default branch", () => {
    let work: string;
    const shas: Record<string, string> = {};
    const run = (...a: string[]) => execFileSync("git", ["-C", work, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    const save = (file: string, text: string, message: string) => {
      writeFileSync(join(work, file), text);
      run("add", "-A");
      run("commit", "-q", "-m", message);
      return run("rev-parse", "HEAD");
    };

    beforeAll(() => {
      work = mkdtempSync(join(tmpdir(), "ci-gather-merge-"));
      run("init", "-q", "-b", "main");
      run("config", "user.name", "Test");
      run("config", "user.email", "test@example.test");
      run("config", "commit.gpgsign", "false");
      mkdirSync(join(work, "src"));
      mkdirSync(join(work, "test"));
      for (const name of ["a", "b"]) {
        writeFileSync(join(work, `src/${name}.js`), `export const ${name} = 1;\n`);
        writeFileSync(join(work, `test/${name}.test.js`), `import assert from "node:assert/strict";\nimport { ${name} } from "../src/${name}.js";\nassert.ok(${name} > 0);\n`);
      }
      run("add", "-A");
      run("commit", "-q", "-m", "feat: add planner fixture");
      run("switch", "-q", "-c", "feature");
      save("src/a.js", "export const a = 2;\n", "feat: raise a");
      run("switch", "-q", "-c", "tidy", "main");
      save("src/b.js", "export const b = 2;\n", "fix: raise b");
      run("switch", "-q", "main");
      shas.base = save("src/a.js", "export const a = 3;\n", "fix: raise a on the default branch");
      run("switch", "-q", "feature");
      // The same line changed on both sides: the merge stops on a conflict until it is resolved.
      expect(() => run("merge", "-q", "--no-edit", "main")).toThrow();
      writeFileSync(join(work, "src/a.js"), "export const a = 4;\n");
      run("add", "-A");
      run("commit", "-q", "--no-edit");
      shas.conflict = run("rev-parse", "HEAD");
      shas.after = save("test/a.test.js", "import assert from \"node:assert/strict\";\nimport { a } from \"../src/a.js\";\nassert.equal(a, 4);\n", "test: pin a");
      run("switch", "-q", "tidy");
      run("merge", "-q", "--no-edit", "main");
      shas.clean = run("rev-parse", "HEAD");
      // About thirty Git processes: past the 10 s hook default on Windows, as vitest.config.ts explains for tests.
    }, 60_000);
    afterAll(() => rmSync(work, { recursive: true, force: true }));

    // Pull request 7's completed runs: none, or one green full run at the given head.
    const github = (previousHead: string | null) => (args: string[]) => {
      if (args[0] === "run") {
        const [, , id, , , , pattern, , dir] = args;
        if (pattern !== "ci-plan" || !previousHead || id !== "91") throw Object.assign(new Error("x"), { stderr: "no valid artifacts found to download" });
        writeFileSync(join(dir, "ci-plan.json"), JSON.stringify({ version: 1, mode: "full", jobs: {} }));
        return "";
      }
      const path = args[1];
      if (path.includes("event=pull_request&status=completed")) {
        return JSON.stringify({ workflow_runs: previousHead ? [{ id: 91, conclusion: "success", created_at: "2026-12-23T09:00:00Z", head_sha: previousHead, pull_requests: [{ number: 7 }] }] : [] });
      }
      if (/event=(schedule|workflow_dispatch)&/.test(path)) return JSON.stringify({ workflow_runs: [] });
      throw new Error(`unexpected ${path}`);
    };
    const read = (headSha: string, previousHead: string | null = null) => {
      run("switch", "-q", "--detach", headSha);
      const event = join(work, ".event.json");
      writeFileSync(event, JSON.stringify({ pull_request: { number: 7, draft: false, base: { sha: shas.base }, head: { sha: headSha } }, repository: { default_branch: "main" } }));
      vi.spyOn(console, "log").mockImplementation(() => {});
      const ctx = gather({ env: { ...env, GITHUB_EVENT_PATH: event }, config, cwd: work, gh: github(previousHead) });
      expect(logged().filter((l) => l.startsWith("::warning"))).toEqual([]);
      return ctx;
    };

    it("finds the merge that resolved a conflict and plans the full suite", () => {
      const ctx = read(shas.conflict);
      expect(ctx.conflictMerge).toBe(shas.conflict);
      expect(planCi(raw, ctx)).toMatchObject({ mode: "full", jobs: { node: { full: true, files: ["test/a.test.js", "test/b.test.js"] } } });
    });

    it("finds nothing for a clean update from the default branch", () => {
      const ctx = read(shas.clean);
      expect(ctx.conflictMerge).toBeNull();
      expect(planCi(raw, ctx).mode).toBe("reached");
    });

    it("runs the full suite once: a later push after the conflict merge's run is a first run again", () => {
      expect(read(shas.after, shas.conflict).conflictMerge).toBeNull();
      // A previous head outside the branch, as after a force push, proves nothing: every merge since the base counts.
      expect(read(shas.after, shas.clean).conflictMerge).toBe(shas.conflict);
    });

    it("reads each test file's relative imports from the checkout", () => {
      expect(read(shas.clean).imports).toEqual({ "test/a.test.js": ["src/a.js"], "test/b.test.js": ["src/b.js"] });
    });
  });
});

describe("reads coverage validation", () => {
  it("requires walking tests to match a key, including nightly and whole jobs, but permits empty entries", async () => {
    const { validateReads } = await import("../scripts/ci-plan.mjs");
    const directory = mkdtempSync(join(tmpdir(), "ci-reads-"));
    try {
      mkdirSync(join(directory, "test"));
      writeFileSync(join(directory, "test/a.test.js"), "await fs.readdir('x');\n");
      writeFileSync(join(directory, "test/b.test.js"), "opendirSync('x'); glob('x');\n");
      const files = ["test/a.test.js", "test/b.test.js"];
      const jobs = { node: { covers: ["test/a.test.js"] }, nightly: { tests: ["test/b.test.js"], nightly_only: true } };
      const make = (reads: unknown) => normalizeConfig({ ...raw, jobs, ...(reads === undefined ? {} : { reads }) });
      expect(() => validateReads(make(undefined), files, directory)).not.toThrow();
      expect(() => validateReads(make({}), files, directory)).toThrow("test/a.test.js, test/b.test.js");
      expect(() => validateReads(make({ "test/*.test.js": [] }), files, directory)).not.toThrow();
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
});
