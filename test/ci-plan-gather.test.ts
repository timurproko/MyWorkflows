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
  base = commit("src/a.js", "export const a = 1;\n", "feat: a");
  head = commit("src/b.js", "export const b = 1;\n", "feat: b");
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
    expect(readsSummary(ctx.reads)).toBe("GitHub reads: previous failed run none, footprint map from run none, tested-tree pull request none.");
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
    expect(readsSummary(ctx.reads)).toBe("GitHub reads: previous failed run 91, footprint map from run 55, tested-tree pull request none.");
  });

  // Pull requests should test only what they reach from their first run, so a map from a dispatched full run counts as
  // much as a nightly's: a repository whose schedule has not fired yet still gets one.
  describe("the footprint map's run", () => {
    type Run = { id: number; conclusion: string; created_at: string; map?: boolean };
    const github = (runs: { schedule: Run[]; workflow_dispatch: Run[] }) => (args: string[]) => {
      if (args[0] === "run") {
        const [, , id, , , , pattern, , dir] = args;
        const run = [...runs.schedule, ...runs.workflow_dispatch].find((r) => r.id === Number(id));
        if (pattern !== "ci-footprints" || !run?.map) throw Object.assign(new Error("x"), { stderr: "no valid artifacts found to download" });
        writeFileSync(join(dir, "ci-footprints.json"), JSON.stringify({ version: 1, tests: { "test/a.test.js": [`src/from-${id}.js`] } }));
        return "";
      }
      const path = args[1];
      if (path.includes("event=pull_request&status=completed")) return JSON.stringify({ workflow_runs: [] });
      const event = /event=(schedule|workflow_dispatch)&branch=main&status=completed/.exec(path)?.[1] as keyof typeof runs | undefined;
      if (event) return JSON.stringify({ workflow_runs: runs[event] });
      throw new Error(`unexpected ${path}`);
    };
    const mapRun = (runs: { schedule: Run[]; workflow_dispatch: Run[] }) => {
      vi.spyOn(console, "log").mockImplementation(() => {});
      const ctx = gather({ env, config, cwd: repo, gh: github(runs) });
      expect(logged().filter((l) => l.startsWith("::warning"))).toEqual([]);
      return ctx;
    };

    it("reads a dispatched full run's map when no scheduled run has fired", () => {
      const ctx = mapRun({ schedule: [], workflow_dispatch: [{ id: 51755825720, conclusion: "success", created_at: "2026-12-25T08:32:10Z", map: true }] });
      expect(ctx.footprints).toEqual({ version: 1, tests: { "test/a.test.js": ["src/from-51755825720.js"] } });
      expect(ctx.reads.footprintRun).toBe(51755825720);
    });

    it("takes the newest run of either event that uploaded a map", () => {
      const nightly = { id: 55, conclusion: "failure", created_at: "2026-12-24T07:30:00Z", map: true };
      const dispatchWithoutMap = { id: 65, conclusion: "success", created_at: "2026-12-24T12:00:00Z" };
      const olderDispatch = { id: 52, conclusion: "success", created_at: "2026-12-23T12:00:00Z", map: true };
      expect(mapRun({ schedule: [nightly], workflow_dispatch: [dispatchWithoutMap, olderDispatch] }).reads.footprintRun).toBe(55);
      const newerDispatch = { id: 66, conclusion: "success", created_at: "2026-12-24T13:00:00Z", map: true };
      expect(mapRun({ schedule: [nightly], workflow_dispatch: [newerDispatch, dispatchWithoutMap] }).reads.footprintRun).toBe(66);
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
      expect(readsSummary(finished.reads)).toBe("GitHub reads: previous failed run 91, footprint map from run none, tested-tree pull request none.");
    });
  });

  describe("the default-branch push's tested-tree read", () => {
    const pushEnv = () => {
      const event = join(repo, ".push-event.json");
      writeFileSync(event, JSON.stringify({ before: base, after: head, repository: { default_branch: "main" } }));
      return { ...env, GITHUB_EVENT_NAME: "push", GITHUB_EVENT_PATH: event };
    };
    // GitHub's answers for a merged pull request 7 whose head commit "pr-head" has run modes by run id.
    const github = (over: { trees?: Record<string, string>; pulls?: unknown[]; modes?: Record<number, string> } = {}) => {
      const trees = over.trees ?? { [head]: "tree-1", "pr-head": "tree-1" };
      const pulls = over.pulls ?? [{ number: 7, merge_commit_sha: head, merged_at: "2026-12-23T10:00:00Z", head: { sha: "pr-head" } }];
      const modes = over.modes ?? { 11: "fix", 12: "reached", 13: "light" };
      return (args: string[]) => {
        if (args[0] === "run") {
          const [, , id, , , , pattern, , dir] = args;
          if (pattern !== "ci-plan" || !modes[Number(id)]) throw Object.assign(new Error("x"), { stderr: "no valid artifacts found to download" });
          writeFileSync(join(dir, "ci-plan.json"), JSON.stringify({ version: 1, mode: modes[Number(id)], jobs: {} }));
          return "";
        }
        const path = args[1];
        if (path === `repos/o/r/commits/${head}/pulls`) return JSON.stringify(pulls);
        const commit = /commits\/([^/]+)$/.exec(path)?.[1];
        if (commit && trees[commit]) return JSON.stringify({ commit: { tree: { sha: trees[commit] } } });
        if (path.includes("head_sha=pr-head")) return JSON.stringify({ workflow_runs: Object.keys(modes).map((id) => ({ id: Number(id) })) });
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
      expect(ctx.push).toEqual({ testedMode: "reached" });
      expect(ctx.reads.testedPullRequest).toBe(7);
    });

    it("prefers a green full run", () => {
      expect(read(github({ modes: { 11: "reached", 12: "full" } })).push).toEqual({ testedMode: "full" });
    });

    it("finds nothing tested when only fix, light or hold runs were green", () => {
      expect(read(github({ modes: { 11: "fix", 12: "light", 13: "hold" } })).push).toEqual({ testedMode: null });
    });

    it("finds nothing when the pull request head has a different tree", () => {
      const ctx = read(github({ trees: { [head]: "tree-1", "pr-head": "tree-2" } }));
      expect(ctx.push).toEqual({ testedMode: null });
      expect(ctx.reads.testedPullRequest).toBeNull();
    });

    it("finds nothing when no merged pull request names the commit", () => {
      const other = { number: 9, merge_commit_sha: "someone-else", merged_at: "2026-12-23T10:00:00Z", head: { sha: "pr-head" } };
      const unmerged = { number: 7, merge_commit_sha: head, merged_at: null, head: { sha: "pr-head" } };
      for (const pulls of [[], [other], [unmerged]]) expect(read(github({ pulls })).push).toEqual({ testedMode: null });
    });
  });
});
