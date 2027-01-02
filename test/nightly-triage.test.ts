// Guards nightly triage: its summary (failing test names, 40 log lines, merges since the last green night), the
// bounded git bisect, which must reproduce the failure at both ends and keep credentials out of the tested code, the
// fix branch's start, which the delivery App must be able to push, the workflow token's grant, the trend judge across
// nights, green notes when one caller triages several workflows, and the failed jobs it lists: a job that never
// started, and not the gates ignore_jobs names.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { bisectFiles, failingTestNames, failureSummary, logTail, mergesBetween, planTriage, pushScaffold, scaffold, triage } from "../scripts/nightly-triage.mjs";
import { claimed as claimedJobs, held as heldJobs } from "./nightly-gate-readings";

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
  it("opens a draft for a failure, comments while one is open, and notes a green night where it records the workflow", () => {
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

  // a1 tests with Vitest (task brief: Vitest failing-test names in the shared triage). Passing tests there print
  // `suite > test` too, and the failed test's FAIL line comes once per error.
  it("reads Vitest failures as file > suite > test, once each, from a1's log", () => {
    const { log } = JSON.parse(readFileSync("test/fixtures/nightly-triage/a1-vitest-failure.json", "utf8"));
    expect(failingTestNames(log)).toEqual([
      "test/foundation/release/release-state.test.ts > atomic release references > serializes competing state writers recovering a proven-dead gate owner",
    ]);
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

const a1 = JSON.parse(readFileSync("test/fixtures/nightly-triage/a1-nightly.json", "utf8"));
const SHA = "21ee04d4c7b5ee6a043708e10f01473f9b393040";
const url = (id: number) => `https://github.com/timurproko/a1/actions/runs/${id}`;
type Write = { path: string; method: string; body: any };

/**
 * GitHub as a1's readings answer the triage: `runs` by id and by workflow, newest first, `jobs` listings by run id (a1's
 * own listing of a run the test gives none), and open nightly pull requests with their comments. Writes are recorded,
 * and the pull request the triage opens is #1031.
 */
function a1GitHub({ runs, jobs, pr = null, comments = [], pulls = pr ? [{ issue: pr, comments }] : [] }: {
  runs: any[]; jobs: Record<number, unknown>; pr?: object | null; comments?: object[];
  pulls?: { issue: object; comments: object[] }[];
}) {
  const writes: Write[] = [];
  const read = (p: string) => {
    const [route, query = ""] = p.split("?");
    const q = new URLSearchParams(query);
    let m: RegExpExecArray | null;
    if ((m = /^repos\/timurproko\/a1\/actions\/runs\/(\d+)$/.exec(route))) return runs.find((r) => r.id === Number(m![1]));
    if ((m = /^repos\/timurproko\/a1\/actions\/runs\/(\d+)\/jobs$/.exec(route)) && (jobs[Number(m[1])] ?? a1.jobs[m[1]])) return jobs[Number(m[1])] ?? a1.jobs[m[1]];
    if ((m = /^repos\/timurproko\/a1\/actions\/workflows\/(\d+)\/runs$/.exec(route))) {
      const created = q.get("created");
      const event = q.get("event");
      return {
        workflow_runs: runs
          .filter((r) => r.workflow_id === Number(m![1]) && r.head_branch === q.get("branch") && [r.status, r.conclusion].includes(q.get("status")))
          .filter((r) => (!event || r.event === event) && (!created || !created.startsWith("<") || r.created_at < created.slice(1)))
          .sort((a, b) => b.created_at.localeCompare(a.created_at)),
      };
    }
    if (route === "repos/timurproko/a1/issues") return pulls.map(({ issue }) => issue);
    if ((m = /^repos\/timurproko\/a1\/issues\/(\d+)\/comments$/.exec(route))) {
      const pull = pulls.find(({ issue }) => "number" in issue && issue.number === Number(m![1]));
      if (pull) return q.get("page") === "1" ? pull.comments : [];
    }
    throw new Error(`unexpected read ${p}`);
  };
  const client = (p: string, method = "GET", body?: unknown) => {
    if (method === "GET") return read(p);
    writes.push({ path: p, method, body });
    return p === "repos/timurproko/a1/pulls" ? { number: 1031 } : {};
  };
  return { client, writes };
}

describe("same-day nightly repairs", () => {
  const date = "2027-01-01";
  const failure = (run: any, id: number) => ({
    ...run, id, html_url: url(id), created_at: `${date}T00:00:00Z`, event: "schedule", status: "completed", conclusion: "failure",
  });
  const regression = failure(a1.fullRegressionRuns[0], 53212256478);
  const publication = failure(a1.publicationRuns[0], 53212256479);
  const issue = (run: typeof regression, number: number) => ({
    issue: { number, pull_request: {} },
    comments: [{ body: `<!-- nightly-triage: workflow ${run.workflow_id}, run ${run.id} -->` }],
  });
  let repo: string;
  beforeAll(() => { repo = mkdtempSync(join(tmpdir(), "triage-repairs-")); });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  async function repair(run: typeof regression, pulls: ReturnType<typeof issue>[] = [], tree = "", refs = "") {
    const { client, writes } = a1GitHub({ runs: [run, regression, publication], jobs: { [run.id]: { jobs: [] } }, pulls });
    const gitOutput: Record<string, string> = { "rev-parse": SHA, "ls-tree": tree, "ls-remote": refs };
    const plan = await triage({
      repoName: "timurproko/a1", runId: String(run.id), repo, author: "Delivery Bot <1+bot@users.noreply.github.com>",
      clients: { repository: client, workflow: client, actions: client }, readJobLog: async () => "",
      failedTests: () => [], download: () => {}, log: () => {},
      git: (...g: string[]) => gitOutput[g[0]] ?? "",
    });
    const pull = writes.find((w) => w.path === "repos/timurproko/a1/pulls")?.body;
    return { plan, pull, writes };
  }

  it("opens separate repairs for two workflows on one date, and sends a repeat to its own open repair", async () => {
    const first = await repair(regression);
    const second = await repair(publication, [issue(regression, 1047)]);
    expect([first.plan, second.plan]).toEqual(["open", "open"]);
    for (const [run, pull] of [[regression, first.pull], [publication, second.pull]]) {
      const name = `nightly-${run.workflow_id}-${date}`;
      expect(pull.head).toBe(`fix/${name}`);
      expect(pull.body).toContain(`"change":"fix-${name}"`);
    }
    const repeat = await repair(failure(regression, 53212256480), [issue(publication, 1051), issue(regression, 1047)]);
    expect(repeat.plan).toBe("comment-failure");
    expect(repeat.writes.map((w) => w.path)).toEqual(["repos/timurproko/a1/issues/1047/comments"]);

    const legacy = {
      issue: { ...issue(regression, 1047).issue, body: `[\`${SHA.slice(0, 7)}\`](${regression.html_url})` },
      comments: [],
    };
    const old = await repair(failure(regression, 53212256480), [issue(publication, 1051), legacy]);
    expect(old.writes.map((w) => w.path)).toEqual(["repos/timurproko/a1/issues/1047/comments"]);
  });

  it("skips names already archived on the base, including a previous repair of this workflow and date", async () => {
    const name = `nightly-${publication.workflow_id}-${date}`;
    const tree = [
      `openspec/changes/archive/${date}-fix-nightly-${date}`,
      `openspec/changes/archive/${date}-fix-${name}`,
    ].join("\n");
    const { plan, pull } = await repair(publication, [], tree);
    expect(plan).toBe("open");
    expect(pull.head).toBe(`fix/${name}-2`);
    expect(pull.body).toContain(`"change":"fix-${name}-2"`);
    expect(existsSync(join(repo, `openspec/changes/fix-${name}-2/tasks.md`))).toBe(true);

    const next = await repair(publication, [], tree, `${SHA}\trefs/heads/fix/${name}-2`);
    expect(next.pull.head).toBe(`fix/${name}-3`);
    expect(next.pull.body).toContain(`"change":"fix-${name}-3"`);
  });
});

describe("completion-triggered nightly repairs", () => {
  it.each(["workflow_run", "schedule"])("compares the gate-tested commits with a last green from %s", async (event) => {
    const publication = (id: number, day: number, trigger: string, conclusion = "success") => ({
      ...a1.publicationRuns[0], id, event: trigger, conclusion, html_url: url(id), head_sha: "a".repeat(40),
      created_at: `2027-01-0${day}T03:48:00Z`,
    });
    const bad = publication(10, 4, "workflow_run", "failure");
    const good = publication(20, 2, event);
    const held = publication(30, 3, "workflow_run");
    const manual = publication(40, 3, "workflow_dispatch");
    const later = publication(50, 5, "workflow_run");
    const old = publication(60, 1, "schedule");
    const regressions = ["b", "c"].map((c, i) => ({
      ...a1.fullRegressionRuns[0], id: 100 + i, conclusion: "success", head_sha: c.repeat(40),
    }));
    const jobs = Object.fromEntries([bad, good, held, manual, later, old].map((run) => [run.id, {
      jobs: (run === old ? [] : run === held ? heldJobs(run.id) : claimedJobs(run.id)).map((j, i) => ({ ...j, id: run.id + i })),
    }]));
    const pr = { number: 1031, pull_request: {} };
    const { client, writes } = a1GitHub({
      runs: [bad, good, held, manual, later, old, ...regressions], jobs, pr,
      comments: [{ body: `<!-- nightly-triage: workflow ${bad.workflow_id}, run 1 -->` }],
    });
    const gitCalls: string[][] = [];
    const logs: number[] = [];
    await triage({
      repoName: "timurproko/a1", runId: String(bad.id), repo: ".", author: "unused",
      clients: { repository: client, workflow: client, actions: client }, log: () => {},
      readJobLog: async (id: number) => {
        logs.push(id);
        if (id !== bad.id && id !== good.id) throw new Error(`unexpected job log ${id}`);
        const day = id === bad.id ? 4 : 2;
        return `2027-01-0${day}T03:48:21.1234567Z Run ${id === bad.id ? 100 : 101} of full-regression.yml passed and no run has claimed the night that began 2027-01-0${day}T01:00:00Z (02:00 Europe/Warsaw), so this try runs it.\r\n`;
      },
      git: (...args: string[]) => {
        gitCalls.push(args);
        return args[0] === "log" ? "introducing-commit (#143)" : "";
      },
      failedTests: () => [], download: () => {},
    });
    const [failure, lastGreen] = regressions.map((r) => r.head_sha);
    expect(gitCalls.find(([cmd]) => cmd === "fetch")).toContain(failure);
    expect(gitCalls.find(([cmd]) => cmd === "log")?.at(-1)).toBe(`${lastGreen}..${failure}`);
    expect(writes[0].body.body).toContain(`failed at ${failure.slice(0, 7)}`);
    expect(writes[0].body.body).toContain(`Merges since the last green night (${lastGreen.slice(0, 7)})`);
    expect(logs).toEqual([bad.id, good.id]);
  });
});

// a1 sends its scheduled Full regression and its Nightly development publication to one caller, and judges its startup
// time over three nights (task brief: a trend judge and per-workflow green notes in the shared triage). The runs, startup
// evidence and failed job are a1's own readings; GitHub, the artifact download and git are stand-ins that serve them.
describe("trend judge and several workflows", () => {
  const failedRun = JSON.parse(readFileSync("test/fixtures/runner-recovery/allocation-only.json", "utf8"));
  const runs = [...a1.fullRegressionRuns, ...a1.publicationRuns];
  const PATTERN = "full-regression-*-windows-2025-node24-package";
  const openPr = { number: 1031, title: "fix(ci): nightly failure 2026-12-31", pull_request: { url: "https://api.github.com/repos/timurproko/a1/pulls/1031" } };
  // A judge of one key, the a1 profile's warm start: a finding when every run in the folder measured over the limit
  // given as its first argument.
  const judge = [
    'import { readdirSync, readFileSync } from "node:fs";',
    'import { join } from "node:path";',
    "const [limit, dir] = process.argv.slice(2);",
    'const files = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? files(join(d, e.name)) : e.name.startsWith("startup-") ? [join(d, e.name)] : []);',
    'const { runs } = JSON.parse(readFileSync(join(dir, "index.json"), "utf8"));',
    "const rows = runs.map((run) => {",
    "  const [file] = files(join(dir, run.folder));",
    '  const warm = file && JSON.parse(readFileSync(file, "utf8")).measurements.find((m) => m.profileId === "a1" && m.launchKind === "warm");',
    "  return { run, ms: warm?.elapsedMs };",
    "});",
    "if (!rows.every((row) => row.ms > Number(limit))) process.exit(0);",
    'console.log(["| Run | a1 warm start |", "| --- | ---: |", ...rows.map(({ run, ms }) => `| [#${run.number}](${run.url}) | ${Math.round(ms)} ms |`)].join("\\n"));',
    "process.exit(1);",
  ].join("\n");
  let root: string;
  let repo: string;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "triage-trend-"));
    repo = join(root, "work");
    mkdirSync(repo);
    writeFileSync(join(repo, "judge.mjs"), judge);
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  // `tries` are scheduled runs the nightly gate held back, beside a1's own runs; `git` answers the triage's git calls.
  async function night({ runId, limit, pr = null, comments = [], command = `node judge.mjs ${limit}`, tries = [], git = (...g: string[]) => (g[0] === "rev-parse" ? SHA : "") }: {
    runId: number; limit?: number; pr?: object | null; comments?: object[]; command?: string; tries?: any[]; git?: (...g: string[]) => string;
  }) {
    const held = Object.fromEntries(tries.map((t) => [t.id, { total_count: 2, jobs: heldJobs(t.id) }]));
    const { client, writes } = a1GitHub({ runs: [...runs, ...tries], jobs: { [failedRun.run.id]: failedRun.jobs, ...held }, pr, comments });
    const downloads: [number, string][] = [];
    const trendRoot = mkdtempSync(join(root, "trend-root-"));
    const plan = await triage({
      repoName: "timurproko/a1", runId: String(runId), repo, author: "a1-delivery[bot] <1+a1-delivery[bot]@users.noreply.github.com>",
      trend: { command, artifacts: PATTERN, runs: "3" },
      clients: { repository: client, workflow: client, actions: client },
      readJobLog: async (id: number) => {
        if (id !== 163769589378) throw new Error(`unexpected log ${id}`);
        return a1.gateLog;
      },
      failedTests: () => [],
      download: (id: number, pattern: string, folder: string) => {
        downloads.push([id, pattern]);
        const upload = a1.startup[id];
        if (!upload) return;
        mkdirSync(join(folder, upload.artifact, dirname(upload.file)), { recursive: true });
        writeFileSync(join(folder, upload.artifact, upload.file), JSON.stringify(upload.evidence));
      },
      git,
      trendRoot, log: () => {},
    });
    const [trendDir] = readdirSync(trendRoot);
    return { plan, writes, downloads, trend: trendDir && join(trendRoot, trendDir) };
  }

  const recordedFailure = async () => {
    const { writes } = await night({ runId: 52897207046, limit: 2000 });
    return [{ id: 1, user: { login: "github-actions[bot]" }, body: writes.find((w) => w.path.endsWith("/comments"))!.body.body }];
  };

  it("gives the trend command this run and the two runs before it, newest first, with no tokens in its environment", async () => {
    process.env.GH_TOKEN = "app-token";
    process.env.GH_WORKFLOW_TOKEN = "actions-token";
    try {
      // A token visible to the command fails it, which the triage would report as a finding.
      const result = await night({ runId: 52673523687, command: 'test -z "$GH_TOKEN$GH_WORKFLOW_TOKEN" && node judge.mjs 2000' });
      expect(result.plan).toBe("none");
      expect(result.writes).toEqual([]);
      expect(result.downloads).toEqual([[52673523687, PATTERN], [52452789798, PATTERN], [52216407200, PATTERN]]);
      expect(JSON.parse(readFileSync(join(result.trend, "index.json"), "utf8"))).toEqual({
        version: 1,
        runs: [
          { id: 52673523687, number: 139, head_sha: SHA, url: url(52673523687), folder: "52673523687" },
          { id: 52452789798, number: 138, head_sha: SHA, url: url(52452789798), folder: "52452789798" },
          { id: 52216407200, number: 137, head_sha: SHA, url: url(52216407200), folder: "52216407200" },
        ],
      });
      expect(existsSync(join(result.trend, "52452789798", a1.startup[52452789798].artifact, "validation/startup-windows-2025-node24.json"))).toBe(true);
    } finally {
      delete process.env.GH_TOKEN;
      delete process.env.GH_WORKFLOW_TOKEN;
    }
  });

  it("opens the nightly pull request for a trend finding on a green run", async () => {
    const { plan, writes } = await night({ runId: 52673523687, limit: 750 });
    expect(plan).toBe("open");
    const pull = writes.find((w) => w.path === "repos/timurproko/a1/pulls")!.body;
    const fullRegression = runs.find((r) => r.id === 52673523687);
    expect(pull).toMatchObject({ title: "fix(ci): nightly failure 2026-12-30", head: `fix/nightly-${fullRegression.workflow_id}-2026-12-30`, base: "develop" });
    expect(pull.body).toContain("where its trend judge reported a finding;");
    const comment = writes.find((w) => w.path === "repos/timurproko/a1/issues/1031/comments")!.body.body;
    expect(comment).toContain([
      "Nightly triage opened this repair from the trend finding below.", "",
      `Nightly \`Full regression\` on the default branch passed at 21ee04d, but its trend judge reported a finding: ${url(52673523687)}`, "",
      "### Trend", "",
      "| Run | a1 warm start |", "| --- | ---: |",
      `| [#139](${url(52673523687)}) | 1070 ms |`, `| [#138](${url(52452789798)}) | 1210 ms |`, `| [#137](${url(52216407200)}) | 871 ms |`,
    ].join("\n"));
  });

  it("comments a trend finding on the open pull request instead of a green note", async () => {
    const { plan, writes } = await night({ runId: 52673523687, limit: 750, pr: openPr, comments: await recordedFailure() });
    expect(plan).toBe("comment-failure");
    expect(writes).toHaveLength(1);
    expect(writes[0].path).toBe("repos/timurproko/a1/issues/1031/comments");
    expect(writes[0].body.body).toMatch(/^Nightly triage recorded a trend finding while this repair is open\./);
    expect(writes[0].body.body).toContain(`| [#139](${url(52673523687)}) | 1070 ms |`);
  });

  it("adds a trend finding to a failed run's summary", async () => {
    const { plan, writes } = await night({ runId: 52897207046, limit: 750 });
    expect(plan).toBe("open");
    const comment = writes.find((w) => w.path === "repos/timurproko/a1/issues/1031/comments")!.body.body;
    expect(comment).toContain(`Nightly \`Full regression\` on the default branch failed at 21ee04d: ${url(52897207046)}`);
    expect(comment).toContain("### Full regression / Complete regression required\n\nFailed step: Require every exact-run native lane");
    expect(comment).toContain("Error: complete-regression jobs or evidence are incomplete");
    expect(comment).toContain([
      "### Trend", "",
      "| Run | a1 warm start |", "| --- | ---: |",
      `| [#140](${url(52897207046)}) | 773 ms |`, `| [#139](${url(52673523687)}) | 1070 ms |`, `| [#138](${url(52452789798)}) | 1210 ms |`,
    ].join("\n"));
  });

  it("notes a green run of the workflow whose failure the open pull request records, naming the workflow", async () => {
    const { plan, writes } = await night({ runId: 52673523687, limit: 2000, pr: openPr, comments: await recordedFailure() });
    expect(plan).toBe("comment-green");
    expect(writes).toEqual([{
      path: "repos/timurproko/a1/issues/1031/comments", method: "POST",
      body: { body: `Nightly \`Full regression\` on the default branch is green again at 21ee04d: ${url(52673523687)}` },
    }]);
  });

  it("posts nothing for a green run of another workflow while the open pull request records only Full regression's failure", async () => {
    const { plan, writes } = await night({ runId: 52917393656, limit: 2000, pr: openPr, comments: await recordedFailure() });
    expect(plan).toBe("none");
    expect(writes).toEqual([]);
  });

  // Task brief: nightly triage and the trend judge are not fooled by a try the nightly gate held back. A try is a
  // scheduled run of the same workflow and branch, with the gate's job listing (test/fixtures/nightly-gate).
  const heldTry = (id: number, created_at: string, head_sha = SHA) => ({
    ...a1.fullRegressionRuns[0], id, head_sha, created_at, status: "completed", conclusion: "success", html_url: url(id),
  });

  it("passes over a green try the nightly gate held back, though the open pull request records Full regression's failure", async () => {
    const later = heldTry(52899207046, "2026-12-31T04:54:07Z");
    const { plan, writes, downloads } = await night({ runId: later.id, limit: 2000, pr: openPr, comments: await recordedFailure(), tries: [later] });
    expect(plan).toBe("none");
    expect(writes).toEqual([]);
    expect(downloads).toEqual([]);
  });

  it("fills the trend folder with the nights' runs, passing over the tries held back between them", async () => {
    const tries = [heldTry(52460000000, "2026-12-29T05:58:30Z"), heldTry(52650000000, "2026-12-30T00:45:32Z")];
    const { downloads } = await night({ runId: 52673523687, limit: 2000, tries });
    expect(downloads).toEqual([[52673523687, PATTERN], [52452789798, PATTERN], [52216407200, PATTERN]]);
  });

  it("lists the merges since the last green night that ran the work, not since a newer held-back try", async () => {
    // Triaged again the next morning, after a try of the same night had run on a newer commit and been held back.
    const later = heldTry(53080000000, "2027-01-01T00:40:00Z", "cbdff5ee89ea148de0e3ae31ac4e6c7b4d20da6a");
    const ranges: string[] = [];
    const git = (...g: string[]) => {
      if (g[0] === "log") ranges.push(g[g.length - 1]);
      return g[0] === "rev-parse" ? SHA : "";
    };
    await night({ runId: 52897207046, limit: 2000, tries: [later], git });
    expect(ranges).toEqual([`${SHA}..${SHA}`]);
  });
});

// a1's Full regression of Dec 27 2026: GitHub cancelled the macOS 15 lane before any step, since no hosted runner
// acquired it, and the gate that needs every lane failed. Runner recovery reruns such a run until max_attempt; after
// that the triage proposes the fix, which must name the lane and leave out the gate a1's ignore_jobs names (task brief:
// jobs cancelled before any step, and ignore_jobs in the triage's own job filter). The jobs and logs are a1's own readings.
describe("a run whose lane never started", () => {
  const { jobs, gateLog } = JSON.parse(readFileSync("test/fixtures/nightly-triage/a1-unstarted-lane.json", "utf8"));
  const RUN = 52047012601;
  const GATE_JOB = 160934395843;
  const MACOS = "Full regression / Complete non-physical regression (macos-15, node 24)";
  let repo: string;
  beforeAll(() => { repo = mkdtempSync(join(tmpdir(), "triage-lane-")); });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it("names the lane as having run no step, reads no log for it and leaves out the gate ignore_jobs names", async () => {
    // GitHub as it read when the run completed: the newest green night was the one before it.
    const completed = a1.fullRegressionRuns.find((r: any) => r.id === RUN).created_at;
    const { client, writes } = a1GitHub({ runs: a1.fullRegressionRuns.filter((r: any) => r.created_at <= completed), jobs: { [RUN]: jobs } });
    const plan = await triage({
      repoName: "timurproko/a1", runId: String(RUN), repo, author: "a1-delivery[bot] <1+a1-delivery[bot]@users.noreply.github.com>",
      ignoreJobs: "Complete regression required",
      clients: { repository: client, workflow: client, actions: client },
      // GitHub keeps no log for a job that never started: reading the lane's answered HTTP 404 (BlobNotFound).
      readJobLog: async (id: number) => {
        if (id === GATE_JOB) return gateLog;
        throw new Error(`job ${id} log: HTTP 404`);
      },
      failedTests: () => [], download: () => {}, git: (...g: string[]) => (g[0] === "rev-parse" ? SHA : ""), log: () => {},
    });
    expect(plan).toBe("open");
    const comment = writes.find((w) => w.path === "repos/timurproko/a1/issues/1031/comments")!.body.body;
    expect(comment).toContain([
      `Nightly \`Full regression\` on the default branch failed at 21ee04d: ${url(RUN)}`, "",
      `### ${MACOS}`, "",
      "No step ran: GitHub cancelled the job before its first step",
    ].join("\n"));
    expect(comment).not.toContain("Complete regression required");
    expect(writes.find((w) => w.path === "repos/timurproko/a1/pulls")!.body.body).toContain(`where \`${MACOS}\` failed;`);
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
