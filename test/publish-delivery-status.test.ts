import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createArchiveReader } from "../scripts/openspec-archive-github.mjs";
import { createArchivePublisher } from "../scripts/openspec-archive-publication.mjs";
import { archiveFailure } from "../scripts/openspec-archive-policy.mjs";
import { main, reportFailure, reportResult } from "../scripts/publish-openspec-finalization.mjs";

vi.mock("../scripts/openspec-archive-github.mjs", async importOriginal => ({
  ...await importOriginal<typeof import("../scripts/openspec-archive-github.mjs")>(), createArchiveReader: vi.fn(),
}));
vi.mock("../scripts/openspec-archive-publication.mjs", () => ({ createArchivePublisher: vi.fn() }));

const execute = promisify(execFile);
const roots: string[] = [];
afterEach(async () => {
  vi.resetAllMocks();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })));
});
async function summaryEnvironment() {
  const root = await mkdtemp(join(tmpdir(), "delivery-status-"));
  roots.push(root);
  return { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "pull_request_target", GITHUB_REPOSITORY: "owner/repo",
    GITHUB_STEP_SUMMARY: join(root, "summary.md") };
}
const body = (checked = false) => `## Proposal\n\nDeliver the example behavior.\n\n## Implementation\n\n${Array.from({ length: 6 }, (_, index) =>
  `- [${checked || index < 3 ? "x" : " "}] Deliver observable example outcome number ${index + 1}.`).join("\n")}\n\n${checked ? "## Acceptance\n\n- Using the example preserves the updated observable behavior.\n" : ""}`;
function wire({ pullBody = body(), linked = false, overrides = {} }: { pullBody?: string; linked?: boolean; overrides?: Record<string, unknown> } = {}) {
  const pull = { number: 7, state: "open", draft: true, node_id: "PR_example", changed_files: 1,
    body: pullBody + (linked ? '\n## Automation\n\n```openspec-implementation\n{"version":3,"change":"example"}\n```\n' : ""),
    base: { ref: "develop", sha: "a".repeat(40), repo: { full_name: "owner/repo" } },
    head: { ref: "feat/example", sha: "b".repeat(40), repo: { full_name: "owner/repo" } }, ...overrides };
  const get = vi.fn(async (path: string) => {
    if (path.endsWith("/pulls/7")) return pull;
    if (path.includes("/git/trees/")) return { tree: [], truncated: false };
    if (path.includes("/git/ref/")) return { object: { sha: "a".repeat(40) } };
    throw new Error(`unexpected read ${path}`);
  });
  const reader = { repository: "owner/repo", prefix: "/repos/owner/repo", get,
    pages: vi.fn(async () => [{ filename: "src/example.js", status: "modified" }]), ancestor: vi.fn(async () => {}) };
  const publisher = { repository: "owner/repo", actor: "delivery[bot]", close: vi.fn(async () => {}),
    ready: vi.fn(async () => {}), mutate: vi.fn(async () => {}) };
  vi.mocked(createArchiveReader).mockReturnValue(reader as any);
  vi.mocked(createArchivePublisher).mockResolvedValue(publisher as any);
  return { reader, publisher };
}

describe("promotion command status and job summary", () => {
  it.each([false, true])("writes three-of-six waiting counts for a linked=%s draft without mutations", async linked => {
    const environment = await summaryEnvironment();
    const { publisher } = wire({ linked });
    const result = await main(["--pr", "7"], environment);
    expect(reportResult(result, () => {})).toBe(0);
    expect(await readFile(environment.GITHUB_STEP_SUMMARY, "utf8")).toBe(
      "## OpenSpec finalization\n- PR #7: PR stays draft: 3 of 6 outcomes are open (Implementation).\n");
    expect(publisher.ready).not.toHaveBeenCalled();
    expect(publisher.mutate).not.toHaveBeenCalled();
    expect(publisher.close).toHaveBeenCalledOnce();
  });

  it("fails malformed Automation even when the candidate used to be skipped", async () => {
    const environment = await summaryEnvironment();
    const { publisher } = wire({ pullBody: body() + '\n```openspec-implementation\n{\n```\n' });
    const result = await main(["--pr", "7"], environment);
    expect(reportResult(result, () => {})).toBe(1);
    expect(await readFile(environment.GITHUB_STEP_SUMMARY, "utf8")).toBe(
      "## OpenSpec finalization\n- PR #7: Delivery refused (malformed-metadata): Repair the delivery Automation JSON/fence to its schema and run delivery check-body before pushing again.\n");
    expect(publisher.ready).not.toHaveBeenCalled();
    expect(publisher.mutate).not.toHaveBeenCalled();
  });

  it("still promotes a complete valid plain delivery with no branch or body write", async () => {
    const environment = await summaryEnvironment();
    const { publisher } = wire({ pullBody: body(true) });
    const result = await main(["--pr", "7"], environment);
    expect(result).toMatchObject({ disposition: "promoted", promoted: true });
    expect(reportResult(result, () => {})).toBe(0);
    expect(publisher.ready).toHaveBeenCalledExactlyOnceWith(7, "PR_example");
    expect(publisher.mutate).not.toHaveBeenCalled();
    expect(await readFile(environment.GITHUB_STEP_SUMMARY, "utf8")).toBe("## OpenSpec finalization\n- PR #7: Delivery promoted.\n");
  });

  it("preserves GitHub read failures instead of misreporting them as stale ancestry", async () => {
    const environment = await summaryEnvironment();
    const { reader, publisher } = wire({ pullBody: body(true) });
    reader.ancestor.mockRejectedValueOnce(archiveFailure("github-request", "403") as never);
    await expect(main(["--pr", "7"], environment)).rejects.toMatchObject({ archiveCode: "github-request", archiveDetail: "403" });
    expect(publisher.ready).not.toHaveBeenCalled();
    expect(publisher.mutate).not.toHaveBeenCalled();
    expect(publisher.close).toHaveBeenCalledOnce();
  });

  it("writes the same actionable failure to summary and annotation, without claiming rollback", async () => {
    const environment = await summaryEnvironment();
    const lines: string[] = [];
    expect(await reportFailure(archiveFailure("delivery-artifact-missing", "design.md"), environment, line => lines.push(line))).toBe(1);
    const message = "Delivery refused (delivery-artifact-missing): Restore the named linked-change artifact/spec or correct its path, then rerun pinned validation. design.md";
    expect(lines.at(-1)).toBe(`::error title=OpenSpec finalization::${message}`);
    expect(await readFile(environment.GITHUB_STEP_SUMMARY, "utf8")).toBe(`## OpenSpec finalization\n- PR #unknown: ${message}\n`);
    expect(lines.join("\n")).not.toContain("nothing was pushed");
  });

  it("never downgrades a thrown ready-finalization failure to waiting", async () => {
    const environment = await summaryEnvironment();
    const error = Object.assign(archiveFailure("tasks-incomplete", "1.1"), { progress: { source: "OpenSpec tasks", open: 1, total: 6 } });
    expect(await reportFailure(error, environment, () => {})).toBe(1);
    expect(await readFile(environment.GITHUB_STEP_SUMMARY, "utf8")).toContain("Complete the linked change's open tasks before rerunning finalization.");
  });

  it.each([["invalid", "implementation-pr"], ["7", "trusted-workflow-required"]])("actual CLI catch exits 1 for %s and records its repair", async (pr, reason) => {
    const environment = await summaryEnvironment();
    const result = await execute(process.execPath, [resolve("scripts/publish-openspec-finalization.mjs"), "--pr", pr], {
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP,
        GITHUB_ACTIONS: "false", GITHUB_STEP_SUMMARY: environment.GITHUB_STEP_SUMMARY }, timeout: 10_000,
    }).then(() => { throw new Error("CLI incorrectly succeeded"); }, error => error);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`::error title=OpenSpec finalization::Delivery refused (${reason}): Supply a valid same-repository PR/default-target identity through the trusted workflow.`);
    expect(await readFile(environment.GITHUB_STEP_SUMMARY, "utf8")).toContain(`Delivery refused (${reason}): Supply a valid same-repository PR/default-target identity through the trusted workflow.`);
  });
});
