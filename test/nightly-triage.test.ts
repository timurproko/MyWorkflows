// Guards nightly triage: its summary (failing test names, 40 log lines, merges since the last green night), the
// bounded git bisect, which must reproduce the failure at both ends and keep credentials out of the tested code, the
// fix branch's start, which the delivery App must be able to push, and the workflow token's grant.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { bisectFiles, failingTestNames, failureSummary, logTail, mergesBetween, planTriage, pushScaffold, scaffold } from "../scripts/nightly-triage.mjs";

// A node:test spec log as GitHub prints it: timestamps and escape codes included.
const specLog = [
  "2026-12-23T01:20:01.0000000Z ▶ host build",
  "2026-12-23T01:20:02.0000000Z   ✔ builds the supervisor (4310ms)",
  "2026-12-23T01:20:03.0000000Z   ✖ \u001b[31mreconnects after a dropped socket\u001b[0m (30012ms)",
  ...Array.from({ length: 60 }, (_, i) => `2026-12-23T01:21:${String(i).padStart(2, "0")}.0000000Z output line ${i}`),
  "2026-12-23T01:22:10.0000000Z ✖ pairs the headset (120ms)",
  "2026-12-23T01:22:11.0000000Z ##[error]Process completed with exit code 1.",
].join("\n");

describe("triage planning", () => {
  it("opens a draft for a failure, comments while one is open, and notes a green night", () => {
    expect(planTriage({ conclusion: "failure", openPr: null })).toBe("open");
    expect(planTriage({ conclusion: "failure", openPr: { number: 3 } })).toBe("comment-failure");
    expect(planTriage({ conclusion: "success", openPr: { number: 3 } })).toBe("comment-green");
    expect(planTriage({ conclusion: "success", openPr: null })).toBe("none");
    expect(planTriage({ conclusion: "cancelled", openPr: null })).toBe("none");
  });
});

describe("summary", () => {
  it("names the failing tests without terminal escapes or durations", () => {
    expect(failingTestNames(specLog)).toEqual(["reconnects after a dropped socket", "pairs the headset"]);
  });

  it("reads TAP failures too", () => {
    expect(failingTestNames("not ok 4 - handles empty input\nok 5 - fine")).toEqual(["handles empty input"]);
  });

  it("keeps 40 log lines before the last error and the earlier failure line", () => {
    const tail = logTail(specLog).split("\n");
    expect(tail).toContain("  ✖ reconnects after a dropped socket (30012ms)");
    expect(tail).toContain("...");
    expect(tail.slice(tail.indexOf("...") + 1)).toHaveLength(40);
    expect(tail.at(-1)).toBe("##[error]Process completed with exit code 1.");
  });

  it("lists failing tests, merges and bisect results", () => {
    const text = failureSummary({
      runUrl: "https://example.test/run/1", sha: "0123456789abcdef", lastGreenSha: "fedcba9876543210",
      jobs: [{ name: "Host build and tests", steps: ["Run tests"], tail: "boom", tests: ["pairs the headset"] }],
      merges: ["a1b2c3d fix(host): retry pairing (#412)"],
      bisect: [{ file: "host/pair.test.mjs", result: "first bad commit a1b2c3d fix(host): retry pairing (#412)" }],
    });
    expect(text).toContain("Failing tests:\n- pairs the headset");
    expect(text).toContain("### Merges since the last green night (fedcba9)\n\n- a1b2c3d fix(host): retry pairing (#412)");
    expect(text).toContain("- `host/pair.test.mjs`: first bad commit a1b2c3d");
  });

  it("scaffolds an OpenSpec change that carries the summary", () => {
    const files = scaffold({ change: "fix-nightly-2026-12-23", date: "2026-12-23", runUrl: "u", sha: "0123456789", jobs: [{ name: "Host build" }], summary: "SUMMARY" });
    expect(Object.keys(files)).toEqual([
      "openspec/changes/fix-nightly-2026-12-23/.openspec.yaml", "openspec/changes/fix-nightly-2026-12-23/proposal.md",
      "openspec/changes/fix-nightly-2026-12-23/design.md", "openspec/changes/fix-nightly-2026-12-23/tasks.md",
    ]);
    expect(files["openspec/changes/fix-nightly-2026-12-23/design.md"]).toContain("SUMMARY");
  });
});

describe("history and bisect on a real repository", () => {
  let repo: string;
  const git = (...a: string[]) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" }).trim();
  const commit = (file: string, text: string, message: string) => {
    mkdirSync(join(repo, file, ".."), { recursive: true });
    writeFileSync(join(repo, file), text);
    git("add", "-A");
    git("commit", "-q", "-m", message);
    return git("rev-parse", "HEAD");
  };
  let good: string;
  let bad: string;
  let culprit: string;

  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), "triage-repo-"));
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.test");
    git("config", "commit.gpgsign", "false");
    good = commit("check.mjs", "process.exit(0);\n", "feat: green night");
    commit("README.md", "docs\n", "docs: readme (#1)");
    culprit = commit("check.mjs", "process.exit(1);\n", "fix: break pairing (#2)");
    bad = commit("other.txt", "x\n", "chore: tidy (#3)");
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it("lists the first-parent commits since the last green night, newest first", () => {
    expect(mergesBetween({ repo, good, bad })).toEqual([
      expect.stringMatching(/^[0-9a-f]+ chore: tidy \(#3\)$/),
      expect.stringMatching(/^[0-9a-f]+ fix: break pairing \(#2\)$/),
      expect.stringMatching(/^[0-9a-f]+ docs: readme \(#1\)$/),
    ]);
  });

  it("finds the commit that first broke the file", () => {
    git("checkout", "-q", bad);
    const [result] = bisectFiles({ repo, good, bad, files: ["check.mjs"], command: "node {file}" });
    expect(result).toEqual({ file: "check.mjs", result: `first bad commit ${culprit.slice(0, 7)} fix: break pairing (#2)` });
    expect(git("rev-parse", "HEAD")).toBe(bad);
  });

  it("does not name a commit when the failure is not reproduced at the failing commit", () => {
    const [result] = bisectFiles({ repo, good, bad, files: ["check.mjs"], command: "exit 0" });
    expect(result.result).toBe("not reproduced at the failing commit (flaky or already fixed)");
  });

  it("does not name a commit when the command also fails at the last green night", () => {
    const [result] = bisectFiles({ repo, good, bad, files: ["check.mjs"], command: "exit 1" });
    expect(result.result).toMatch(/^fails at the last green night too/);
  });

  it("keeps credentials out of the tested code's environment", () => {
    process.env.GH_TOKEN = "app-token";
    process.env.GH_WORKFLOW_TOKEN = "actions-token";
    try {
      // Passes at the good end and fails at the bad end only when no token is visible to the command.
      const [result] = bisectFiles({ repo, good, bad, files: ["check.mjs"], command: 'test -z "$GH_TOKEN$GH_WORKFLOW_TOKEN" && node {file}' });
      expect(result.result).toBe(`first bad commit ${culprit.slice(0, 7)} fix: break pairing (#2)`);
    } finally {
      delete process.env.GH_TOKEN;
      delete process.env.GH_WORKFLOW_TOKEN;
    }
  });

  it("runs the setup command at every tested commit before the test command", () => {
    // Setup writes the marker the check needs; the check fails without it, so a bisect that skipped setup would find nothing.
    const [result] = bisectFiles({ repo, good, bad, files: ["check.mjs"], setup: "echo ready > .setup-marker", command: "test -f .setup-marker && node {file}" });
    expect(result.result).toBe(`first bad commit ${culprit.slice(0, 7)} fix: break pairing (#2)`);
  });

  it("does not judge the test when the setup command fails at the failing commit", () => {
    const [result] = bisectFiles({ repo, good, bad, files: ["check.mjs"], setup: "exit 1", command: "exit 1" });
    expect(result.result).toBe("not bisected: the setup command failed at the failing commit");
  });

  it("bisects at most five files and stops when the budget is used", () => {
    const files = ["a", "b", "c", "d", "e", "f"].map((n) => `${n}.mjs`);
    let clock = 0;
    const results = bisectFiles({ repo, good, bad, files, command: "exit 0", now: () => (clock += 5000), budgetMs: 25_000 });
    expect(results).toHaveLength(5);
    expect(results[0].result).not.toMatch(/^not bisected/);
    expect(results.at(-1)?.result).toMatch(/^not bisected/);
  });
});

describe("fix branch", () => {
  let root: string;
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  // GitHub refused the App's push of fix/nightly-2026-12-23 started at the failing commit, naming .github/workflows/ci.yml,
  // which the default branch had edited since: the branch must differ from the default branch only by the scaffold.
  it("starts from the default branch's newest commit, not the failing commit or the checkout", () => {
    root = mkdtempSync(join(tmpdir(), "triage-push-"));
    const origin = join(root, "origin.git");
    const upstream = join(root, "upstream");
    const work = join(root, "work");
    const gitIn = (dir: string) => (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" }).trim();
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
    execFileSync("git", ["clone", "-q", origin, upstream]);
    const up = gitIn(upstream);
    up("config", "user.name", "Test");
    up("config", "user.email", "test@example.test");
    up("config", "commit.gpgsign", "false");
    const merge = (file: string, text: string, message: string) => {
      mkdirSync(join(upstream, file, ".."), { recursive: true });
      writeFileSync(join(upstream, file), text);
      up("add", "-A");
      up("commit", "-q", "-m", message);
      up("push", "-q", "origin", "HEAD:main");
      return up("rev-parse", "HEAD");
    };
    merge(".github/workflows/ci.yml", "name: CI\non: [push]\n", "ci: add workflow");
    const failing = merge("src/pair.mjs", "export const pair = () => false;\n", "fix: break pairing (#2)");
    merge(".github/workflows/ci.yml", "name: CI\non: [push, pull_request]\n", "ci: run on pull requests (#3)");
    execFileSync("git", ["clone", "-q", origin, work]);
    const git = gitIn(work);
    git("config", "commit.gpgsign", "false");
    // Where the bisect leaves the working copy.
    git("checkout", "-q", "--detach", failing);
    const newest = merge(".github/workflows/ci.yml", "name: CI\non: [push, pull_request, schedule]\n", "ci: add the nightly (#4)");

    pushScaffold({
      repo: work, git, base: "main", branch: "fix/nightly-2026-12-23",
      author: "delivery-bot[bot] <1+delivery-bot[bot]@users.noreply.github.com>",
      message: "docs(openspec): scaffold fix-nightly-2026-12-23",
      files: scaffold({ change: "fix-nightly-2026-12-23", date: "2026-12-23", runUrl: "u", sha: failing, jobs: [{ name: "Host build" }], summary: "SUMMARY" }),
    });

    const remote = gitIn(origin);
    expect(remote("diff", "--name-only", "main", "fix/nightly-2026-12-23").split("\n").sort()).toEqual([
      "openspec/changes/fix-nightly-2026-12-23/.openspec.yaml", "openspec/changes/fix-nightly-2026-12-23/design.md",
      "openspec/changes/fix-nightly-2026-12-23/proposal.md", "openspec/changes/fix-nightly-2026-12-23/tasks.md",
    ]);
    expect(remote("rev-parse", "fix/nightly-2026-12-23^")).toBe(newest);
  });
});

describe("workflow token", () => {
  const { jobs } = parse(readFileSync(".github/workflows/nightly-triage.yml", "utf8"));
  const triageJob = jobs.triage;

  // The label and comments on the draft pull request use the workflow token; GitHub answered the label with HTTP 403
  // while the job asked only for actions read, contents read and issues write.
  it("asks for pull request write, which labelling its draft pull request needs, beside its reads and issue write", () => {
    expect(triageJob.permissions).toEqual({ actions: "read", contents: "read", issues: "write", "pull-requests": "write" });
  });

  // Runner recovery requests the rerun with the workflow token, and reads annotations of a private repository with it.
  it("gives runner recovery the rerun and private annotation reads, and keeps them out of the triage job", () => {
    expect(jobs.recover.permissions).toEqual({ actions: "write", checks: "read", contents: "read" });
    expect(triageJob.needs).toBe("recover");
  });

  // A caller granting less than a called job asks for fails at startup, so the documented caller must grant it all.
  it("documents a caller that grants everything the called jobs ask for", () => {
    const docs = readFileSync("docs/ci-planner.md", "utf8").replace(/\r\n/g, "\n");
    const section = docs.slice(docs.indexOf("\n## Nightly triage\n"));
    const caller = parse(/```yaml\n([\s\S]*?)```/.exec(section)![1]);
    expect(caller.jobs.triage.uses).toMatch(/\/nightly-triage\.yml@/);
    const asked: Record<string, string> = {};
    for (const job of Object.values(jobs)) {
      for (const [scope, level] of Object.entries(job.permissions)) if (asked[scope] !== "write") asked[scope] = level;
    }
    expect(caller.jobs.triage.permissions).toEqual(asked);
  });
});
