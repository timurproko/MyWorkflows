import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkDelivery, deliveryCheckExitCode } from "../scripts/delivery-check.mjs";
import { checkLocalLiveMarkers, checkPullLiveMarkers, inspectLiveMarkers, isLiveMarkerPath } from "../scripts/live-marker-check.mjs";
import { liveEligibility, liveGit, liveOn } from "../scripts/live-folders.mjs";

const base = "a".repeat(40), head = "b".repeat(40), middle = "c".repeat(40), treeId = "d".repeat(40), blob = "e".repeat(40);
const marker = (path = "demo/.delivery-live", mode = "100644", sha = blob) => ({ path, mode, sha, type: mode === "040000" ? "tree" : "blob" });
function fixture({ trees = {} as Record<string, any[]>, commits = [head], draft = false } = {}) {
  const pull = { number: 5, state: "open", draft, body: "", changed_files: 1, head: { sha: head, repo: { full_name: "owner/repo" } }, base: { sha: base, repo: { full_name: "owner/repo" } } };
  const reader = { prefix: "/repos/owner/repo", repository: "owner/repo", pages: vi.fn(async (path: string) => {
    if (path !== "/pulls/5/files") throw new Error(`unexpected metadata list ${path}`);
    return [{ filename: "demo/source.js", status: "modified", additions: 1, deletions: 1 }];
  }), get: vi.fn(async (path: string): Promise<any> => {
    if (path === "/repos/owner/repo/pulls/5") return structuredClone(pull);
    const sha = /\/git\/trees\/([a-f0-9]{40})\?recursive=1$/.exec(path)?.[1];
    if (sha) return { sha: treeId, truncated: false, tree: trees[sha] ?? [] };
    if (path.startsWith(`/repos/owner/repo/compare/${base}...${head}?`)) return { base_commit: { sha: base }, merge_base_commit: { sha: base }, status: "ahead", total_commits: commits.length, commits: commits.map(sha => ({ sha })) };
    throw new Error(`unexpected metadata read ${path}`);
  }) };
  return { pull, reader };
}
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 3 }); });

describe("reserved live-marker publication", () => {
  it("recognizes reserved components across depth, case, slashes, links and directory entries", () => {
    for (const path of [".delivery-live", "app/.delivery-live", "app\\.DELIVERY-LIVE", "app/.delivery-live/data"]) expect(isLiveMarkerPath(path)).toBe(true);
    for (const path of ["docs/delivery-live.md", "app/.delivery-live-copy", "app/source.js"]) expect(isLiveMarkerPath(path)).toBe(false);
  });
  it.each(["100644", "120000", "040000"])("rejects a head marker in mode %s without reading content", async mode => {
    const { reader, pull } = fixture({ trees: { [head]: [marker("app/.DELIVERY-LIVE", mode)] } });
    expect(await inspectLiveMarkers(reader, pull)).toContain("reserved live marker");
    expect(reader.get.mock.calls.every(([path]) => path.includes("/git/trees/"))).toBe(true);
  });
  it("passes a marker-free head/history and catches add-then-delete in an earlier introduced commit", async () => {
    const clean = fixture();
    expect(await inspectLiveMarkers(clean.reader, clean.pull)).toBeNull();
    const history = fixture({ trees: { [middle]: [marker()] }, commits: [middle, head] });
    expect(await inspectLiveMarkers(history.reader, history.pull)).toContain(middle.slice(0, 7));
  });
  it("permits inherited-base remediation but not newly modified markers in introduced history", async () => {
    const clean = fixture({ trees: { [base]: [marker()], [middle]: [marker()] }, commits: [middle, head] });
    expect(await inspectLiveMarkers(clean.reader, clean.pull)).toBeNull();
    const changed = fixture({ trees: { [base]: [marker()], [middle]: [marker("demo/.delivery-live", "100644", "f".repeat(40))] }, commits: [middle, head] });
    expect(await inspectLiveMarkers(changed.reader, changed.pull)).toContain("introduced");
  });
  it.each(["truncated", "invalid-tree", "missing-commit", "wrong-base", "duplicate", "wrong-head", "page-limit"])("blocks incomplete %s evidence", async kind => {
    const { reader, pull } = fixture();
    const original = reader.get.getMockImplementation()!;
    reader.get.mockImplementation(async path => {
      const value = await original(path);
      if (path.includes("/git/trees/")) {
        if (kind === "truncated") value.truncated = true;
        if (kind === "invalid-tree") value.tree = [{}];
      } else if (path.includes("/compare/")) {
        if (kind === "missing-commit") value.total_commits = 2;
        if (kind === "wrong-base") value.base_commit.sha = middle;
        if (kind === "duplicate") { value.total_commits = 2; value.commits = [{ sha: head }, { sha: head }]; }
        if (kind === "wrong-head") value.commits = [{ sha: middle }];
        if (kind === "page-limit") value.total_commits = 1001;
      }
      return value;
    });
    await expect(inspectLiveMarkers(reader, pull)).rejects.toMatchObject({ archiveCode: "live-marker-evidence" });
  });
  it("preserves permission refusals instead of falling back to another credential", async () => {
    const { reader, pull } = fixture();
    const denied = Object.assign(new Error("forbidden"), { status: 403 });
    reader.get.mockRejectedValue(denied);
    await expect(inspectLiveMarkers(reader, pull)).rejects.toBe(denied);
  });
  it("fails an open draft before its waiting shortcut, while preserving closed and clean-draft behavior", async () => {
    for (const draft of [true, false]) {
      const { reader, pull } = fixture({ draft, trees: { [head]: [marker()] } });
      const result = await checkDelivery({ reader, number: 5, expectedHead: head, inspectAttribution: async () => { throw new Error("must not run"); } });
      expect(result).toMatchObject({ outcome: "fail", reason: "live-marker-committed" });
      expect(deliveryCheckExitCode(result)).toBe(1);
      expect(reader.pages).not.toHaveBeenCalled();
      pull.state = "closed";
      expect(await checkDelivery({ reader, number: 5, expectedHead: head })).toEqual({ outcome: "pass", reason: "closed" });
    }
    const { reader } = fixture({ draft: true });
    const waiting = await checkDelivery({ reader, number: 5, expectedHead: head });
    expect(waiting).toEqual({ outcome: "wait", reason: "draft" });
    expect(deliveryCheckExitCode(waiting)).toBe(0);
    expect(waiting.outcome).not.toBe("pass");
    expect(reader.pages).toHaveBeenCalledExactlyOnceWith("/pulls/5/files", 3000);
    const workflow = await readFile(resolve(".github/workflows/delivery.yml"), "utf8");
    const check = workflow.split("\n  check:\n")[1].split("\n  diagnostics:\n")[0];
    expect(check).not.toContain("pull_request.draft == false");
    expect(check).toContain("node scripts/delivery-check.mjs");
  });
  it("keeps exact-head supersession and changed-body snapshots non-certifying", async () => {
    const { reader, pull } = fixture({ draft: true });
    const original = reader.get.getMockImplementation()!;
    let reads = 0;
    reader.get.mockImplementation(async path => {
      if (path.endsWith("/pulls/5") && ++reads > 1) return { ...pull, head: { ...pull.head, sha: middle } };
      return original(path);
    });
    expect(await checkDelivery({ reader, number: 5, expectedHead: head })).toEqual({ outcome: "superseded", reason: "head-replaced", expectedHead: head, replacementHead: middle });
  });
  it("checks remote publication metadata and refuses drift", async () => {
    const { reader, pull } = fixture();
    await expect(checkPullLiveMarkers(5, { reader })).resolves.toBeUndefined();
    const original = reader.get.getMockImplementation()!;
    let reads = 0;
    reader.get.mockImplementation(async path => path.endsWith("/pulls/5") && ++reads > 1 ? { ...pull, base: { sha: middle } } : original(path));
    await expect(checkPullLiveMarkers(5, { reader })).rejects.toMatchObject({ archiveCode: "live-marker-evidence" });
  });
  it("refuses staged markers but ignores a legitimate untracked local live marker", async () => {
    await mkdir(resolve(".artifacts/live-publication"), { recursive: true });
    const root = await realpath(await mkdtemp(resolve(".artifacts/live-publication/repo-")));
    roots.push(root);
    await liveGit(root, ["init", "--quiet", "--initial-branch=main"]);
    await mkdir(join(root, "demo"));
    await liveOn({ cwd: root, folder: "demo" });
    await expect(checkLocalLiveMarkers({ cwd: root })).resolves.toBeUndefined();
    await liveGit(root, ["add", "--force", "demo/.delivery-live"]);
    expect(await liveEligibility({ cwd: root, folder: "demo", briefLive: true })).toBe(false);
    await expect(checkLocalLiveMarkers({ cwd: root })).rejects.toMatchObject({ archiveCode: "live-marker-committed" });
    const body = join(root, ".git", "body.md");
    await writeFile(body, "## Proposal\n\nDeliver the example behavior.\n\n## Implementation\n\n- [ ] The example command returns the selected folder and its bounded request expiry.\n");
    const result = await promisify(execFile)(process.execPath, [resolve("scripts/check-delivery-body.mjs"), "--body-file", body], { cwd: root }).catch(error => error);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, reason: "draft-live-marker-committed" });
  });
});
