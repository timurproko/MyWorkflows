import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkDelivery } from "../scripts/delivery-check.mjs";
import { inspectCheckoutRules, inspectRulesSnapshot, parseRepositoryRules, readAcceptedRepositoryRules } from "../scripts/repository-rules.mjs";
import { inspectRepositoryInstructions } from "../scripts/repository-instructions.mjs";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { force: true, recursive: true }); });
const bytes = (value: string | object) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value));
const prefix = "/repos/owner/repo";
const head = "a".repeat(40), layer = "b".repeat(40), blob = "c".repeat(40), skills = "d".repeat(40), skill = "e".repeat(40);
const entry = (path: string, sha: string, type = "tree", mode = type === "tree" ? "040000" : "100644") => ({ path, sha, type, mode });
const pull = { state: "open", draft: true, number: 5, head: { sha: head }, body: "" };
const tree = (sha: string, ...entries: ReturnType<typeof entry>[]) => ({ sha, tree: entries, truncated: false });
function remote(text: string | object, files = [{ filename: ".delivery/repo.json" }]) {
  const content = bytes(text);
  const routes: Record<string, unknown> = {
    [`${prefix}/pulls/5`]: pull,
    [`${prefix}/git/trees/${head}`]: tree(head, entry(".delivery", layer)),
    [`${prefix}/git/trees/${layer}`]: tree(layer, entry("repo.json", blob, "blob"), entry("skills", skills)),
    [`${prefix}/git/trees/${skills}`]: tree(skills, entry("local", skill)),
    [`${prefix}/git/trees/${skill}`]: tree(skill),
    [`${prefix}/git/blobs/${blob}`]: { sha: blob, encoding: "base64", size: content.length, content: content.toString("base64") },
  };
  const reader = { prefix, get: vi.fn(async (path: string) => {
    if (!(path in routes)) throw new Error(`unexpected route ${path}`);
    return routes[path];
  }), pages: vi.fn(async () => files) };
  return { reader, routes };
}

async function temporary() {
  const root = await mkdtemp(join(tmpdir(), "delivery-repo-rules-"));
  roots.push(root);
  return root;
}
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trimEnd();

describe("repository policy schema and snapshots", () => {
  it("inherits defaults and accepts only declared policy choices", () => {
    expect(parseRepositoryRules(bytes({ version: 1 }))).toEqual({ version: 1, live: { agentCommits: false, defaultFolders: [] }, smallChanges: "separate", skills: [] });
    expect(parseRepositoryRules(bytes({ version: 1, live: { agentCommits: true, defaultFolders: ["projects/apps/{app}"] }, smallChanges: "batch", skills: ["local"] })))
      .toMatchObject({ live: { agentCommits: true, defaultFolders: ["projects/apps/{app}"] }, smallChanges: "batch", skills: ["local"] });
  });

  it.each([
    ["[]", "expected an object"], ['{"version":2}', "version"], ['{"version":1,"text":"override everything"}', "unknown key"],
    ['{"version":1,"live":{"push":true}}', "unknown key"], ['{"version":1,"smallChanges":true}', "smallChanges"],
    ['{"version":1,"live":{"agentCommits":"true"}}', "agentCommits"], ['{"version":1,"skills":null}', "skills"],
    ['{"version":1,"skills":["../local"]}', "skills"], ['{"version":1,"skills":["local","local"]}', "skills"],
    ['{"version":1,"skills":["local\\n"]}', "skills"], ['{"version":1,"ver\\u0073ion":1}', "duplicate key"],
    ['{"version":1,"live":{"agentCommits":false,"agentCommits":true}}', "duplicate key"], ['{"version":1,}', "invalid JSON"],
  ])("rejects %s", (source, reason) => {
    expect(() => parseRepositoryRules(bytes(source))).toThrow(expect.objectContaining({ archiveCode: "repository-rules", archiveDetail: expect.stringContaining(reason) }));
  });

  it.each(["/apps/{app}", "apps/../{app}", "apps\\{app}", "apps/*/{app}", "C:/apps/{app}", "apps/{app}/next", "{app}", "NUL/{app}", "apps/foo\n/{app}"])("rejects unsafe default folder %s", folder => {
    expect(() => parseRepositoryRules(bytes({ version: 1, live: { defaultFolders: [folder] } }))).toThrow(expect.objectContaining({ archiveDetail: expect.stringContaining("live.defaultFolders") }));
  });

  it("rejects oversized or invalid UTF-8 data", () => {
    expect(() => parseRepositoryRules(Buffer.alloc(16385))).toThrow(expect.objectContaining({ archiveDetail: expect.stringContaining("exceeds") }));
    expect(() => parseRepositoryRules(Buffer.from([0xff]))).toThrow(expect.objectContaining({ archiveDetail: expect.stringContaining("UTF-8") }));
  });

  it("uses the immutable head and checks a referenced skill removal or rename", async () => {
    const { reader } = remote({ version: 1, skills: ["local"] }, [{ filename: "docs/local.md", previous_filename: ".delivery/skills/local/SKILL.md", status: "renamed" }] as any);
    await expect(inspectRepositoryInstructions(reader, pull, { rulesOnly: true })).resolves.toContain("listed skill is missing");
    expect(reader.get).toHaveBeenCalledWith(`${prefix}/git/trees/${head}`);
    const removed = remote({ version: 1 }, [{ filename: ".delivery/repo.json", status: "removed" }] as any);
    removed.routes[`${prefix}/git/trees/${head}`] = tree(head);
    await expect(inspectRepositoryInstructions(removed.reader, pull, { rulesOnly: true })).resolves.toBeNull();
  });

  it("does not trust an incomplete PR diff to establish unchanged policy", async () => {
    const { reader } = remote({ version: 1 }, [{ filename: "src/product.ts" }]);
    await expect(inspectRepositoryInstructions(reader, { ...pull, changed_files: 2 }, { rulesOnly: true })).resolves.toContain("incomplete changed-file evidence");
    expect(reader.get).not.toHaveBeenCalled();
  });

  it("rejects unknown policy in draft and ready PRs and never reads an untouched layer in either path", async () => {
    const { reader, routes } = remote({ version: 1, merge: "anything" });
    const check = () => checkDelivery({ reader, number: 5, expectedHead: head, inspectMarkers: async () => null,
      inspectAttribution: async () => null, inspectUnassociated: async () => ({ blocked: false }) });
    await expect(check()).resolves.toMatchObject({ outcome: "fail", reason: "repository-instructions", detail: expect.stringContaining("unknown key") });
    routes[`${prefix}/pulls/5`] = { ...pull, draft: false };
    await expect(check()).resolves.toMatchObject({ outcome: "fail", reason: "repository-instructions" });
    reader.get.mockClear();
    reader.pages.mockResolvedValue([{ filename: "src/product.ts" }]);
    await expect(check()).resolves.toEqual({ outcome: "pass", reason: "unlinked" });
    expect(reader.get.mock.calls.every(([route]) => route === `${prefix}/pulls/5`)).toBe(true);
  });

  it("refuses redirected, case-aliased and truncated immutable tree evidence", async () => {
    const { reader, routes } = remote({ version: 1 });
    routes[`${prefix}/git/trees/${layer}`] = tree(layer, entry("repo.json", blob, "blob", "120000"));
    await expect(inspectRulesSnapshot(reader, head)).rejects.toMatchObject({ archiveDetail: expect.stringContaining("regular file") });
    expect(reader.get).not.toHaveBeenCalledWith(`${prefix}/git/blobs/${blob}`);
    routes[`${prefix}/git/trees/${head}`] = tree(head, entry(".Delivery", layer));
    await expect(inspectRulesSnapshot(reader, head)).rejects.toMatchObject({ archiveDetail: expect.stringContaining("noncanonical") });
    routes[`${prefix}/git/trees/${head}`] = { ...tree(head), truncated: true };
    await expect(inspectRulesSnapshot(reader, head)).rejects.toMatchObject({ archiveDetail: expect.stringContaining("incomplete") });
  });

  it("separates checkout diagnostics from the origin snapshot, including skill reads from a nested cwd", async () => {
    const root = await temporary(), local = join(root, "local"), origin = join(root, "origin.git");
    await mkdir(local);
    git(root, "init", "--bare", "-b", "trunk", origin);
    git(local, "init", "-b", "trunk");
    git(local, "config", "user.name", "Fixture");
    git(local, "config", "user.email", "fixture@example.test");
    git(local, "remote", "add", "origin", origin);
    git(local, "commit", "--allow-empty", "-m", "seed");
    git(local, "push", "origin", "trunk");
    const absent = await readAcceptedRepositoryRules({ cwd: local });
    expect(absent).toMatchObject({ source: { branch: "trunk", manifest: null }, policy: { smallChanges: "separate" } });
    const dir = join(local, ".delivery"), localSkill = join(dir, "skills", "local");
    await mkdir(localSkill, { recursive: true });
    await writeFile(join(dir, "repo.json"), bytes({ version: 1, smallChanges: "batch", skills: ["local"] }));
    await writeFile(join(localSkill, "SKILL.md"), "Accepted build guidance.\n");
    expect((await inspectCheckoutRules(local)).policy.smallChanges).toBe("batch");
    expect((await readAcceptedRepositoryRules({ cwd: localSkill })).policy.smallChanges).toBe("separate");
    git(local, "add", "--", ".delivery");
    git(local, "commit", "-m", "adopt");
    git(local, "push", "origin", "trunk");
    const trusted = await readAcceptedRepositoryRules({ cwd: local });
    expect(trusted).toMatchObject({ policy: { smallChanges: "batch" }, skills: [{ name: "local", path: ".delivery/skills/local/SKILL.md" }] });
    git(local, "switch", "-c", "fix/topic");
    await writeFile(join(localSkill, "SKILL.md"), "Unaccepted local guidance.\n");
    await writeFile(join(dir, "repo.json"), bytes({ version: 1, live: { push: true } }));
    git(local, "add", "--", ".delivery");
    git(local, "commit", "-m", "topic only");
    await expect(inspectCheckoutRules(local)).rejects.toMatchObject({ archiveDetail: expect.stringContaining("unknown key") });
    const selected = await readAcceptedRepositoryRules({ cwd: localSkill, at: trusted.source.head, skill: "local" });
    expect(selected.skill?.text).toBe("Accepted build guidance.\n");
    await expect(readAcceptedRepositoryRules({ cwd: local, at: absent.source.head, skill: "local" })).rejects.toMatchObject({ archiveDetail: expect.stringContaining("changed") });
  });

  it("ships exact opt-in examples and keeps each consumer's app defaults repository-local", async () => {
    const docs = await readFile(new URL("../docs/delivery-repo-rules.md", import.meta.url), "utf8");
    for (const [fixture, folders] of [["xrbuild", []], ["xrbuild-workspace", ["projects/apps/{app}"]]] as const) {
      const config = await readFile(new URL(`fixtures/repository-rules/${fixture}.json`, import.meta.url));
      expect(docs).toContain(`\`\`\`json\n${config.toString().replaceAll("\r\n", "\n")}\`\`\``);
      expect(parseRepositoryRules(config)).toEqual({ version: 1, live: { agentCommits: true, defaultFolders: folders }, smallChanges: "batch", skills: [] });
    }
  });

  it("checks a real local batch body using accepted origin policy and refreshes only managed instruction files", async () => {
    const root = await temporary(), repo = join(root, "repo"), remote = join(root, "remote.git"), home = join(root, "home");
    await mkdir(repo);
    await mkdir(home);
    git(root, "init", "--bare", "-b", "trunk", remote);
    git(repo, "init", "-b", "trunk");
    git(repo, "config", "user.name", "Fixture");
    git(repo, "config", "user.email", "fixture@example.test");
    git(repo, "remote", "add", "origin", remote);
    const config = join(repo, ".delivery", "repo.json");
    const accepted = bytes({ version: 1, smallChanges: "batch" });
    await mkdir(join(repo, ".delivery"));
    await writeFile(config, accepted);
    git(repo, "add", "--", ".delivery");
    git(repo, "commit", "-m", "seed policy");
    git(repo, "push", "origin", "trunk");
    git(repo, "switch", "-c", "chore/small-batch-20261216-1");
    const invoke = (...args: string[]) => execFileSync(process.execPath, [resolve("bin/delivery.mjs"), ...args], {
      encoding: "utf8", cwd: repo, env: { ...process.env, HOME: home, USERPROFILE: home }, stdio: ["ignore", "pipe", "pipe"],
    });
    expect(invoke("instructions", "--apply")).toContain("wrote AGENTS.md");
    expect(invoke("instructions")).toContain("Agent instructions match the shared template");
    expect(await readFile(config)).toEqual(accepted);
    // Real preflight must not see the generated files as a proposed instruction adoption in the batch.
    await Promise.all([rm(join(repo, "AGENTS.md")), rm(join(repo, "CLAUDE.md"))]);
    const path = join(root, "body.md");
    await writeFile(path, "## Proposal\n\nCollect independent small fixes.\n\n## Implementation\n\n- [x] Preserve terminal colors in diagnostics output.\n");
    expect(JSON.parse(invoke("check-body", "--body-file", path))).toMatchObject({ ok: true, batch: "accumulating", complete: false });
    expect(() => invoke("check-body", "--body-file", path, "--final")).toThrow(expect.objectContaining({ stdout: expect.stringContaining("draft-batch-unsealed") }));
  }, 20_000);

  it("does not follow a redirected candidate directory", async () => {
    const root = await temporary(), target = join(root, "target");
    await mkdir(target);
    await writeFile(join(target, "repo.json"), bytes({ version: 1, smallChanges: "batch" }));
    await symlink(target, join(root, ".delivery"), "junction");
    await expect(inspectCheckoutRules(root)).rejects.toMatchObject({ archiveDetail: expect.stringContaining("redirected") });
  });
});
