import { execFile, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { main } from "../scripts/openspec-finalization-state.mjs";

// Intent: a repository without the CI planner holds validation until the delivery bot finalizes the change its pull
// request links, read from the event head's tree by the Delivery check's rule, never from description entries.
const repository = "owner/repo";
const change = "count-each-pinch-once";
const archive = `openspec/changes/archive/2026-12-18-${change}/`;
const published = await readFile("test/fixtures/story-description/published.md", "utf8");
const plainBody = "## Proposal\n\nDeliver the example behavior.\n\n## Implementation\n\n- [x] The example behavior ships.\n";
const olderBody = (finalizedHead: string) => `${plainBody}\n## Acceptance\n\n- The example behavior is delivered.\n\n## Automation\n\n`
  + `\`\`\`openspec-implementation\n${JSON.stringify({ version: 3, change, archive, acceptanceManifest: `${archive}acceptance.md`, finalizedHead })}\n\`\`\`\n`;

let root: string;
let repo: string;
const heads = { active: "", finalized: "", codeOnly: "" };
const trees = new Map<string, unknown>();

async function commit(files: Record<string, string>, message: string) {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(repo, path)), { recursive: true });
    await writeFile(join(repo, path), text);
  }
  git("add", "--all");
  git("commit", "--quiet", "-m", message);
  return git("rev-parse", "HEAD").trim();
}

function git(...args: string[]) {
  return execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "-c", "commit.gpgsign=false", ...args],
    { cwd: repo, encoding: "utf8" });
}

/** The head's recursive tree as GitHub's git/trees API lists it, read from the commit Git made. */
function apiTree(sha: string) {
  const tree = git("ls-tree", "-r", "-t", "-l", "-z", sha).split("\0").filter(Boolean).map(line => {
    const [meta, path] = line.split("\t");
    const [mode, type, object, size] = meta.split(/\s+/);
    return { path, mode, type, sha: object, ...(type === "blob" ? { size: Number(size) } : {}),
      url: `https://api.github.com/repos/${repository}/git/${type}s/${object}` };
  });
  return { sha, url: `https://api.github.com/repos/${repository}/git/trees/${sha}`, tree, truncated: false };
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "openspec-finalization-"));
  repo = join(root, "repo");
  await mkdir(repo);
  git("init", "--quiet");
  const spec = "# hand-input Specification\n\n## Purpose\n\nRead hand input.\n\n## Requirements\n\n### Requirement: Pinch counts\nThe system SHALL count pinches per hand.\n\n#### Scenario: A pinch\n- **WHEN** a hand pinches\n- **THEN** one pinch is counted\n";
  await commit({ "openspec/config.yaml": "schema: spec-driven\n", "openspec/specs/hand-input/spec.md": spec,
    "packages/runtime/src/hand-pinch.ts": "export const pinches = 0;\n" }, "base");
  const active = `openspec/changes/${change}/`;
  heads.active = await commit({
    [`${active}.openspec.yaml`]: "schema: spec-driven\ncreated: 2026-12-17\n",
    [`${active}proposal.md`]: "## Why\n\nQuick pinches merge into one click.\n",
    [`${active}design.md`]: "## Decisions\n\nRead counts from the hand's first sighting.\n",
    [`${active}tasks.md`]: "## 1. Counts\n\n- [x] 1.1 Count each pinch once\n",
    [`${active}specs/hand-input/spec.md`]: "## ADDED Requirements\n\n### Requirement: One click per pinch\nThe system SHALL click once per pinch.\n\n#### Scenario: Two quick pinches\n- **WHEN** two pinches close between frames\n- **THEN** two clicks are given\n",
    "packages/runtime/src/hand-pinch.ts": "export const pinches = 1;\n",
  }, "feat: count each pinch once");
  // Finalization as the delivery bot pushes it: the change moves to its dated archive folder with an acceptance record.
  await mkdir(join(repo, "openspec/changes/archive"));
  git("mv", `openspec/changes/${change}`, archive.slice(0, -1));
  heads.finalized = await commit({ [`${archive}acceptance.md`]: "# Acceptance\n\nRecorded by the delivery bot.\n",
    "openspec/specs/hand-input/spec.md": `${spec}\n### Requirement: One click per pinch\nThe system SHALL click once per pinch.\n` }, "chore: finalize count-each-pinch-once");
  heads.codeOnly = await commit({ "packages/runtime/src/hand-pinch.ts": "export const pinches = 2;\n" }, "fix: keep the pinch count");
  for (const sha of Object.values(heads)) trees.set(sha, apiTree(sha));
});

afterAll(async () => { await rm(root, { recursive: true, force: true }); });

async function eventFile(name: string, body: string, head: string) {
  const path = join(root, `${name}.json`);
  await writeFile(path, JSON.stringify({ action: "synchronize", number: 42, repository: { full_name: repository },
    pull_request: { number: 42, state: "open", draft: false, body, head: { sha: head, ref: `fix/${change}`, repo: { full_name: repository } },
      base: { ref: "main", repo: { full_name: repository } } } }));
  return path;
}

/** Runs the script in-process against GitHub's tree reads and returns its outputs and the URLs it read. */
async function run(name: string, body: string, head: string) {
  const reads: string[] = [];
  const fetchImpl = async (url: string) => {
    reads.push(url);
    const sha = /\/repos\/owner\/repo\/git\/trees\/([a-f0-9]{40})\?recursive=1$/.exec(url)?.[1];
    return sha && trees.has(sha) ? new Response(JSON.stringify(trees.get(sha))) : new Response("{}", { status: 404 });
  };
  const output = join(root, `${name}.out`);
  await writeFile(output, "");
  await main({ GITHUB_EVENT_PATH: await eventFile(name, body, head), GITHUB_REPOSITORY: repository,
    GITHUB_API_URL: "https://api.github.com", GH_TOKEN: "fixture-token", GITHUB_OUTPUT: output }, { fetchImpl, log: () => {} });
  return { outputs: readOutputs(await readFile(output, "utf8")), reads };
}

const readOutputs = (text: string) => Object.fromEntries(text.split("\n").filter(Boolean).map(line => line.split(/=(.*)/s).slice(0, 2)));
const treeRead = (sha: string) => `https://api.github.com/repos/${repository}/git/trees/${sha}?recursive=1`;

describe("openspec-finalization action", () => {
  it("says a finalized pull request is finalized when its description holds only the link", async () => {
    const { outputs, reads } = await run("finalized", published, heads.finalized);
    expect(outputs).toEqual({ linked: "true", change, finalized: "true" });
    expect(reads).toEqual([treeRead(heads.finalized)]);
  });

  it("says a pull request whose head still holds the active change is not finalized", async () => {
    const { outputs } = await run("active", published, heads.active);
    expect(outputs).toEqual({ linked: "true", change, finalized: "false" });
  });

  it("counts a code-only commit after finalization as finalized, reading that commit's tree", async () => {
    const { outputs, reads } = await run("code-only", published, heads.codeOnly);
    expect(outputs).toEqual({ linked: "true", change, finalized: "true" });
    expect(reads).toEqual([treeRead(heads.codeOnly)]);
  });

  it("reads an older description's archive, acceptanceManifest and finalizedHead as the link alone", async () => {
    // finalizedHead names the finalization commit, not the newer event head; the tree still decides.
    expect((await run("older-newer-head", olderBody(heads.finalized), heads.codeOnly)).outputs)
      .toEqual({ linked: "true", change, finalized: "true" });
    // The same entries on a head that still holds the active change do not make it finalized.
    expect((await run("older-active-head", olderBody(heads.finalized), heads.active)).outputs)
      .toEqual({ linked: "true", change, finalized: "false" });
  });

  it("says a pull request without an Automation block links nothing, without reading a tree", async () => {
    const { outputs, reads } = await run("unlinked", plainBody, heads.codeOnly);
    expect(outputs).toEqual({ linked: "false", change: "", finalized: "false" });
    expect(reads).toEqual([]);
  });
});

describe("openspec-finalization action as a workflow runs it", () => {
  const action = parse(readFileSync("actions/openspec-finalization/action.yml", "utf8"));
  const [step] = action.runs.steps;
  let server: ReturnType<typeof createServer>;
  let api: string;

  beforeAll(async () => {
    server = createServer((request, response) => {
      const sha = /^\/repos\/owner\/repo\/git\/trees\/([a-f0-9]{40})\?recursive=1$/.exec(request.url ?? "")?.[1];
      const found = sha && trees.has(sha) && request.headers.authorization === "Bearer fixture-token";
      response.writeHead(found ? 200 : 404, { "content-type": "application/json" });
      response.end(JSON.stringify(found ? trees.get(sha) : { message: "Not Found" }));
    });
    await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
    api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => { await new Promise(done => server.close(done)); });

  /** The action's one step as the runner starts it: its script under the action's folder, with the step's environment. */
  async function runStep(name: string, body: string, head: string) {
    const script = /^node "\$GITHUB_ACTION_PATH\/([^"]+)"$/.exec(step.run.trim())?.[1];
    expect(script).toBeTruthy();
    expect(step.env).toEqual({ GH_TOKEN: "${{ inputs.token }}" });
    const output = join(root, `${name}.step.out`);
    await writeFile(output, "");
    const { PATH, SystemRoot } = process.env;
    const result = await promisify(execFile)(process.execPath, [resolve("actions/openspec-finalization", script!)], {
      env: { PATH, SystemRoot, GITHUB_EVENT_PATH: await eventFile(name, body, head), GITHUB_REPOSITORY: repository,
        GITHUB_API_URL: api, GH_TOKEN: "fixture-token", GITHUB_OUTPUT: output },
    }).then(({ stdout }) => ({ code: 0, stdout }), (error: { code: number; stdout: string }) => ({ code: error.code, stdout: error.stdout }));
    const stepOutputs = readOutputs(await readFile(output, "utf8"));
    const outputs = Object.fromEntries(Object.entries(action.outputs as Record<string, { value: string }>).map(([key, { value }]) => {
      const [, id, name] = /^\$\{\{ steps\.([\w-]+)\.outputs\.([\w-]+) \}\}$/.exec(value) ?? [];
      return [key, id === step.id ? stepOutputs[name] : undefined];
    }));
    return { ...result, outputs };
  }

  it("passes and maps the step's outputs to the action's outputs", async () => {
    const { code, outputs } = await runStep("step-finalized", published, heads.finalized);
    expect(code).toBe(0);
    expect(outputs).toEqual({ linked: "true", change, finalized: "true" });
  });

  it("fails the step on a malformed Automation block with a printable code and no outputs", async () => {
    const malformed = `${plainBody}\n## Automation\n\n\`\`\`openspec-implementation\n{"version": 3, "change": "${change}",}\n\`\`\`\n`;
    const { code, stdout, outputs } = await runStep("step-malformed", malformed, heads.finalized);
    expect(code).toBe(1);
    expect(stdout.trim().split("\n")).toEqual([expect.stringMatching(/^::error title=OpenSpec finalization::malformed-implementation-metadata \(metadata-json\): \S/)]);
    expect(outputs).toEqual({ linked: undefined, change: undefined, finalized: undefined });
  });
});
