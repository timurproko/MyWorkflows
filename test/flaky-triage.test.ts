// Guards the flaky-test route from the task "tests that pass only on retry reach an agent": the failed-test report names
// each test, a green retry records those tests per run, and the nightly triage turns the recorded list into one draft
// bot PR a day, or nothing when the list is empty.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { failedTestsDocument } from "../scripts/ci-failed-reporter.mjs";
import { flakyDocument } from "../scripts/ci-required.mjs";
import { flakyList, flakyRuns, flakyTriage, listDigest, FLAKY_LABEL } from "../scripts/flaky-triage.mjs";

const repoName = "timurproko/xrbuild";
const NOW = Date.parse("2026-12-31T03:00:00Z");
const day = 24 * 60 * 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();
const runUrl = (id: number) => `https://github.com/${repoName}/actions/runs/${id}`;

const document = (runId: number, pullRequest: number, tests: { file: string; name: string | null }[]) => ({
  version: 1, repository: repoName, runId, attempt: 2, pullRequest, head: "a".repeat(40),
  runUrl: runUrl(runId), tests: tests.map((t) => ({ job: "node", group: 1, ...t })),
});
const reconnect = { file: "test/net/socket.test.js", name: "reconnects after a dropped socket" };

describe("failed-test report", () => {
  it("names each failed test beside its file, once", () => {
    const text = failedTestsDocument([], { cwd: "/w", job: "node", group: "2", tests: [
      { file: "/w/test/b.test.js", name: "second" }, { file: "/w/test/a.test.js", name: "first" }, { file: "/w/test/a.test.js", name: "first" },
    ] });
    expect(JSON.parse(text).tests).toEqual([{ file: "test/a.test.js", name: "first" }, { file: "test/b.test.js", name: "second" }]);
  });
});

describe("what a green retry records", () => {
  const retryPlan = { mode: "retry", jobs: { node: { state: "run" } }, flaked: [
    { job: "node", group: 1, files: ["test/net/socket.test.js", "test/old.test.js"], tests: [reconnect] },
  ] };
  const env = { GITHUB_REPOSITORY: repoName, GITHUB_RUN_ID: "5001", GITHUB_RUN_ATTEMPT: "2", GITHUB_SERVER_URL: "https://github.com" };

  it("holds the repository, run and pull request, and still names a file whose report named no test", () => {
    const recorded = flakyDocument({ plan: JSON.stringify(retryPlan), receipt: JSON.stringify({ number: 627, head: "b".repeat(40) }), env });
    expect(recorded).toEqual({
      version: 1, repository: repoName, runId: 5001, attempt: 2, pullRequest: 627, head: "b".repeat(40), runUrl: runUrl(5001),
      tests: [{ job: "node", group: 1, ...reconnect }, { job: "node", group: 1, file: "test/old.test.js", name: null }],
    });
  });

  it("records nothing for a plan that is not a retry", () => {
    expect(flakyDocument({ plan: { mode: "reached", jobs: {} }, receipt: { number: 1, head: "c" }, env })).toBeNull();
  });
});

describe("the list", () => {
  it("lists each test once with every run it flaked in, and ignores another repository's record", () => {
    const list = flakyList([
      document(5002, 640, [reconnect]), document(5001, 627, [reconnect, { file: "test/a.test.js", name: "adds" }]),
      { ...document(5003, 9, [reconnect]), repository: "timurproko/a1" },
    ], repoName);
    expect(list).toEqual([
      { file: "test/a.test.js", name: "adds", runs: [{ runId: 5001, runUrl: runUrl(5001), pullRequest: 627 }] },
      { ...reconnect, runs: [{ runId: 5001, runUrl: runUrl(5001), pullRequest: 627 }, { runId: 5002, runUrl: runUrl(5002), pullRequest: 640 }] },
    ]);
  });

  it("reads only artifacts of the flaky-test name that are unexpired and newer than the cut-off", () => {
    const artifacts = [
      { name: "flaky-from-retry-5002", created_at: iso(NOW - 3600e3), expired: false, workflow_run: { id: 5002 } },
      { name: "failed-tests-node-1", created_at: iso(NOW - 3600e3), expired: false, workflow_run: { id: 5003 } },
      { name: "flaky-from-retry-5001", created_at: iso(NOW - 3 * day), expired: false, workflow_run: { id: 5001 } },
      { name: "flaky-from-retry-4000", created_at: iso(NOW - 1 * day), expired: true, workflow_run: { id: 4000 } },
    ];
    expect(flakyRuns({ list: () => ({ artifacts }), since: NOW - 2 * day })).toEqual([5002]);
  });
});

describe("the daily pull request", () => {
  let root: string;
  beforeAll(() => { root = mkdtempSync(join(tmpdir(), "flaky-triage-")); });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  type Write = { path: string; method: string; body: any };
  // GitHub, the artifact download and git are stand-ins that serve the recorded documents.
  async function night({ docs, open = null, closed = null }: { docs: Record<number, object>; open?: any; closed?: any }) {
    const writes: Write[] = [];
    const pushes: string[][] = [];
    const repo = mkdtempSync(join(root, "work-"));
    const artifacts = Object.keys(docs).map((id) => ({ name: `flaky-from-retry-${id}`, created_at: iso(NOW - 3600e3), expired: false, workflow_run: { id: Number(id) } }));
    const client = (path: string, method = "GET", body?: unknown): any => {
      if (method !== "GET") { writes.push({ path, method, body }); return path.endsWith("/pulls") ? { number: 700 } : {}; }
      if (path.includes("issues?state=open")) return open ? [open] : [];
      if (path.includes("issues?state=closed")) return closed ? [closed] : [];
      if (path.includes("/actions/artifacts")) return { artifacts };
      if (path.endsWith(`/pulls/${open?.number}`)) return { head: { ref: "fix/flaky-tests-2026-12-30" } };
      if (path === `repos/${repoName}`) return { default_branch: "main" };
      throw new Error(`unexpected read ${path}`);
    };
    const result = await flakyTriage({
      repoName, repo, author: "xrbuild-delivery[bot] <1+xrbuild-delivery[bot]@users.noreply.github.com>", now: NOW, log: () => {},
      clients: { repository: client, workflow: client, actions: client },
      download: (id: number, folder: string) => { mkdirSync(folder, { recursive: true }); writeFileSync(join(folder, "flaky-from-retry.json"), JSON.stringify(docs[id])); },
      git: (...g: string[]) => { pushes.push(g); return g[0] === "rev-parse" ? "d".repeat(40) : ""; },
    });
    return { result, writes, pushes };
  }

  it("opens nothing when no test passed only on a retry", async () => {
    const { result, writes, pushes } = await night({ docs: {} });
    expect([result, writes, pushes]).toEqual(["none", [], []]);
  });

  it("opens one draft titled fix(ci): flaky tests <date>, labelled, listing each test and its runs", async () => {
    const { result, writes } = await night({ docs: { 5001: document(5001, 627, [reconnect]), 5002: document(5002, 640, [reconnect]) } });
    expect(result).toBe("opened");
    const pr = writes.find((w) => w.path === `repos/${repoName}/pulls`)!;
    expect(pr.body).toMatchObject({ title: "fix(ci): flaky tests 2026-12-31", head: "fix/flaky-tests-2026-12-31", base: "main", draft: true });
    expect(pr.body.body).toContain("- `test/net/socket.test.js` > `reconnects after a dropped socket`");
    expect(pr.body.body).toContain(`[run 5001](${runUrl(5001)}), pull request #627`);
    expect(pr.body.body).toContain(`[run 5002](${runUrl(5002)}), pull request #640`);
    expect(pr.body.body).toContain("without weakened tests, assertions, timeouts or budgets");
    expect(writes.find((w) => w.path === `repos/${repoName}/issues/700/labels`)!.body).toEqual({ labels: [FLAKY_LABEL] });
  });

  it("leaves an open PR that already lists the same tests alone", async () => {
    const list = flakyList([document(5001, 627, [reconnect])], repoName);
    const open = { number: 690, body: `x\n<!-- flaky-tests: ${listDigest(list)} -->`, pull_request: {} };
    const { result, writes } = await night({ docs: { 5001: document(5001, 627, [reconnect]) }, open });
    expect([result, writes]).toEqual(["unchanged", []]);
  });

  it("replaces the older open PR's list with the newer one instead of opening a second PR", async () => {
    const open = { number: 690, body: "<!-- flaky-tests: 0123456789abcdef -->", pull_request: {} };
    const { result, writes, pushes } = await night({ docs: { 5001: document(5001, 627, [reconnect]) }, open });
    expect(result).toBe("replaced");
    expect(writes.map((w) => `${w.method} ${w.path}`)).toEqual([`PATCH repos/${repoName}/pulls/690`, `POST repos/${repoName}/issues/690/comments`]);
    expect(writes[0].body.title).toBe("fix(ci): flaky tests 2026-12-31");
    expect(pushes).toContainEqual(["push", "--quiet", "--force", "origin", "HEAD:refs/heads/fix/flaky-tests-2026-12-30"]);
  });

  it("does not list again what a closed flaky PR already took", async () => {
    const closed = { number: 650, closed_at: iso(NOW - 30 * 60e3), pull_request: {} };
    const { result, writes } = await night({ docs: { 5001: document(5001, 627, [reconnect]) }, closed });
    expect([result, writes]).toEqual(["none", []]);
  });
});
