#!/usr/bin/env node
// Flaky-test triage, run by the shared nightly triage: gathers the tests that failed on a pull request's first attempt
// and passed on its retry (the `flaky-from-retry-<run id>` artifacts ci-required uploads) and opens one draft bot PR
// `fix(ci): flaky tests <date>`, labelled `flaky-tests`, that lists each test and the runs where it flaked. With none
// recorded it opens nothing. While such a PR is open, a changed list replaces its branch, title and body. It never
// merges, marks ready or arms auto-merge.
//
//   node flaky-triage.mjs --repo <checkout> --author "<name> <email>"
//   (GH_TOKEN as the repo's GitHub App, GH_WORKFLOW_TOKEN with Actions read, Issues write and Pull requests write,
//   GITHUB_REPOSITORY)
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { apiClients, pushScaffold } from "./nightly-triage.mjs";

export const FLAKY_LABEL = "flaky-tests";
export const FLAKY_ARTIFACT_PREFIX = "flaky-from-retry-";
// ci-required uploads with 14 days of retention, so nothing older can be read.
export const RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
// 100 is the most GitHub returns per page; ten pages bound the read of a repository with many artifacts.
const MAX_ARTIFACT_PAGES = 10;

export const FLAKY_IMPLEMENTATION_ITEMS = Object.freeze([
  "Reproduce each listed flake and find its cause, such as shared state, ordering, a timer or a race.",
  "Fix each cause without weakening any test, assertion, timeout or budget, and without skipping or deleting a test.",
]);

const code = (text) => `\`${String(text).replaceAll("`", "'").replaceAll("\n", " ")}\``;

/**
 * Each test that passed only on retry, once, with the runs it flaked in: [{ file, name, runs: [{ runId, runUrl,
 * pullRequest }] }] sorted by file and name. A document of another repository or version is ignored.
 */
export function flakyList(documents, repoName) {
  const tests = new Map();
  for (const d of documents) {
    if (d?.version !== 1 || String(d.repository).toLowerCase() !== repoName.toLowerCase() || !Array.isArray(d.tests)) continue;
    for (const { file, name } of d.tests) {
      if (typeof file !== "string") continue;
      const key = `${file}\0${name ?? ""}`;
      const entry = tests.get(key) ?? { file, name: typeof name === "string" ? name : null, runs: [] };
      if (!entry.runs.some((r) => r.runId === d.runId)) entry.runs.push({ runId: d.runId, runUrl: d.runUrl, pullRequest: d.pullRequest });
      tests.set(key, entry);
    }
  }
  return [...tests.values()]
    .map((t) => ({ ...t, runs: t.runs.sort((a, b) => a.runId - b.runId) }))
    .sort((a, b) => a.file.localeCompare(b.file) || String(a.name).localeCompare(String(b.name)));
}

/** Short digest of a list, kept in the PR body so an unchanged list is recognised on the next day. */
export const listDigest = (list) => createHash("sha256").update(JSON.stringify(list)).digest("hex").slice(0, 16);

export const digestLine = (list) => `<!-- flaky-tests: ${listDigest(list)} -->`;

/** The digest an open PR's body records, or null. */
export const recordedDigest = (body) => /<!-- flaky-tests: ([0-9a-f]{16}) -->/.exec(String(body ?? ""))?.[1] ?? null;

function testLines(list) {
  return list.flatMap((t) => [
    `- ${code(t.file)}${t.name ? ` > ${code(t.name)}` : " (the report named no test, only the file)"}`,
    ...t.runs.map((r) => `  - [run ${r.runId}](${r.runUrl}), pull request #${r.pullRequest}`),
  ]);
}

export function flakyBody({ change, date, list }) {
  return [
    "## Proposal", "",
    `Fix the ${list.length} test${list.length === 1 ? "" : "s"} that failed on a pull request's first CI attempt and passed on its retry, as of ${date}.`, "",
    "## Flaky tests", "", ...testLines(list), "",
    "## Implementation", "", ...FLAKY_IMPLEMENTATION_ITEMS.map((i) => `- [ ] ${i}`), "",
    "## Acceptance", "",
    `- Each listed test passes on its first attempt, without weakened tests, assertions, timeouts or budgets.`, "",
    digestLine(list), "",
    "## Automation", "", "<details>", "<summary>Used by CI to link this PR to its OpenSpec change</summary>", "",
    "```openspec-implementation", JSON.stringify({ version: 3, change }), "```", "", "</details>",
  ].join("\n");
}

export function flakyScaffold({ change, date, list }) {
  const dir = `openspec/changes/${change}`;
  return {
    [`${dir}/.openspec.yaml`]: `schema: spec-driven\ncreated: ${date}\n# A fix that changes behaviour adds spec deltas and drops this line.\nskip_specs: true\n`,
    [`${dir}/proposal.md`]: [
      "## Why", "",
      `${list.length} test${list.length === 1 ? "" : "s"} failed on a pull request's first CI attempt and passed on its retry, so a pull request waits for a rerun nobody asked for.`, "",
      "## What Changes", "", ...FLAKY_IMPLEMENTATION_ITEMS.map((i) => `- ${i}`), "",
    ].join("\n"),
    [`${dir}/design.md`]: [
      "# Design", "", "## Context", "",
      "Opened by the flaky-test triage from the tests that passed only on a retry. The workflow did not edit the default branch.", "",
      "## Decisions", "", "- To be written once each cause is known: what flaked, why, and the smallest safe fix.", "",
      "## Evidence", "", ...testLines(list), "",
    ].join("\n"),
    [`${dir}/tasks.md`]: [
      "# Tasks", "", "## 1. Reproduce", "",
      "- [ ] 1.1 Reproduce each listed flake, or record why it cannot be reproduced; verify the cause is recorded in `design.md`.", "",
      "## 2. Fix", "",
      "- [ ] 2.1 Fix each cause without weakening any test, assertion, timeout or budget; verify each test passes repeatedly on the fix head.", "",
    ].join("\n"),
  };
}

/**
 * Artifacts of the retry's green runs created after `since`: the distinct ids of their runs, newest list first.
 * `list(page)` returns GitHub's artifact listing page, newest first.
 */
export function flakyRuns({ list, since }) {
  const runs = new Set();
  for (let page = 1; page <= MAX_ARTIFACT_PAGES; page++) {
    const { artifacts = [] } = list(page);
    for (const a of artifacts) {
      if (a.name.startsWith(FLAKY_ARTIFACT_PREFIX) && !a.expired && Date.parse(a.created_at) > since && a.workflow_run?.id) runs.add(a.workflow_run.id);
    }
    if (artifacts.length < 100 || Date.parse(artifacts.at(-1).created_at) <= since) break;
  }
  return [...runs];
}

function readDocuments(dir) {
  const found = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".json")) {
        try { found.push(JSON.parse(readFileSync(p, "utf8"))); } catch { /* a damaged document records nothing */ }
      }
    }
  };
  walk(dir);
  return found;
}

function downloadFlakes(repoName, token) {
  return (runId, folder) => {
    try {
      execFileSync("gh", ["run", "download", String(runId), "-R", repoName, "-p", `${FLAKY_ARTIFACT_PREFIX}*`, "-D", folder], {
        stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, GH_TOKEN: token },
      });
    } catch (error) {
      const reason = String(error.stderr || error.message || error).trim();
      if (!/no artifact matches|no valid artifacts/i.test(reason)) console.warn(`run ${runId}: flaky-test artifact not downloaded: ${reason}`);
    }
  };
}

/**
 * Gathers the flakes recorded since the newest closed flaky PR (at most RETENTION_MS back) and opens or replaces the
 * PR. `clients` are apiClients' three; `download(runId, folder)` fetches a run's flaky-test artifacts. Returns
 * 'none', 'unchanged', 'opened' or 'replaced'.
 */
export async function flakyTriage({ repoName, repo, author, clients, download, git, gitAuth = git, now = Date.now(), log = console.log }) {
  const { repository: api, workflow: workflowApi, actions: actionsApi } = clients;
  const base = workflowApi(`repos/${repoName}`).default_branch;
  const issues = (state) => workflowApi(`repos/${repoName}/issues?state=${state}&labels=${FLAKY_LABEL}&sort=updated&direction=desc&per_page=10`)
    .filter((i) => i.pull_request);
  const [open] = issues("open");
  const [closed] = issues("closed");
  // A closed PR took the earlier list; a PR still open keeps its tests in the newer list.
  const since = Math.max(now - RETENTION_MS, closed?.closed_at ? Date.parse(closed.closed_at) : 0);

  const runs = flakyRuns({ list: (page) => actionsApi(`repos/${repoName}/actions/artifacts?per_page=100&page=${page}`), since });
  const dir = mkdtempSync(path.join(tmpdir(), "flaky-"));
  let list;
  try {
    for (const id of runs) download(id, path.join(dir, String(id)));
    list = flakyList(readDocuments(dir), repoName);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (!list.length) {
    log("flaky tests: none recorded, nothing opened");
    return "none";
  }
  if (open && recordedDigest(open.body) === listDigest(list)) {
    log(`flaky tests: #${open.number} already lists these ${list.length}`);
    return "unchanged";
  }

  const date = new Date(now).toISOString().slice(0, 10);
  const change = `fix-flaky-tests-${date}`;
  const branch = open ? workflowApi(`repos/${repoName}/pulls/${open.number}`).head.ref : `fix/flaky-tests-${date}`;
  pushScaffold({ repo, git, gitAuth, base, branch, author, message: `docs(openspec): scaffold ${change}`, files: flakyScaffold({ change, date, list }), replace: Boolean(open) });
  const title = `fix(ci): flaky tests ${date}`;
  const body = flakyBody({ change, date, list });
  if (open) {
    api(`repos/${repoName}/pulls/${open.number}`, "PATCH", { title, body });
    workflowApi(`repos/${repoName}/issues/${open.number}/comments`, "POST", { body: `The list changed and replaced the earlier one: ${list.length} flaky test${list.length === 1 ? "" : "s"} as of ${date}.` });
    log(`replaced the list of #${open.number}`);
    return "replaced";
  }
  const pr = api(`repos/${repoName}/pulls`, "POST", { title, head: branch, base, draft: true, body });
  workflowApi(`repos/${repoName}/issues/${pr.number}/labels`, "POST", { labels: [FLAKY_LABEL] });
  log(`opened draft #${pr.number}`);
  return "opened";
}

async function main(a) {
  const repoName = process.env.GITHUB_REPOSITORY;
  for (const k of ["repo", "author"]) if (!a[k]) throw new Error(`missing --${k}`);
  const workflowToken = process.env.GH_WORKFLOW_TOKEN;
  const clients = apiClients({ repositoryToken: process.env.GH_TOKEN, workflowToken });
  const git = (...g) => execFileSync("git", ["-C", a.repo, ...g], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  // As in the nightly triage, the App credential goes only to the fetch and push, never into the checkout's config.
  const header = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${process.env.GH_TOKEN}`).toString("base64")}`;
  const gitAuth = (...g) => git("-c", `http.https://github.com/.extraheader=${header}`, ...g);
  await flakyTriage({ repoName, repo: a.repo, author: a.author, clients, git, gitAuth, download: downloadFlakes(repoName, workflowToken) });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const argv = process.argv.slice(2);
  const a = {};
  for (let i = 0; i < argv.length; i += 2) a[argv[i].replace(/^--/, "")] = argv[i + 1];
  try {
    await main(a);
  } catch (e) {
    console.error(String(e.stderr || e.message || e));
    process.exit(1);
  }
}
