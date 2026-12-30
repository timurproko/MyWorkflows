import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkDelivery, deliveryCheckExitCode, main as runDeliveryCheck, settleDelivery } from "../scripts/delivery-check.mjs";
import { inspectCheckoutRules, inspectRulesSnapshot, parseRepositoryRules, readAcceptedRepositoryRules, validateRulesMerge } from "../scripts/repository-rules.mjs";
import { checkPullOpenSpec } from "../scripts/openspec-preflight.mjs";
import { inspectRepositoryInstructions } from "../scripts/repository-instructions.mjs";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { force: true, recursive: true }); });
const bytes = (value: string | object) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value));
const repository = "owner/repo";
const prefix = `/repos/${repository}`;
const target = "0".repeat(39) + "1", merged = "0".repeat(39) + "2", mergedTree = "0".repeat(39) + "3";
const head = "a".repeat(40), layer = "b".repeat(40), blob = "c".repeat(40), skills = "d".repeat(40), skill = "e".repeat(40);
const entry = (path: string, sha: string, type = "tree", mode = type === "tree" ? "040000" : "100644") => ({ path, sha, type, mode });
const pull = { state: "open", draft: true, number: 5, head: { sha: head }, base: { ref: "trunk", sha: target, repo: { full_name: repository } }, body: "" };
const apiRef = (ref: string, sha: string) => ({ ref: `refs/${ref}`, object: { sha, type: "commit" } });
const prRoute = `${prefix}/pulls/5`, mergeRoute = `${prefix}/git/ref/pull/5/merge`;
const checkDependencies = { inspectMarkers: async () => null, inspectAttribution: async () => null, inspectAddresses: async () => null,
  inspectUnassociated: async () => ({ blocked: false }) };
const tree = (sha: string, ...entries: ReturnType<typeof entry>[]) => ({ sha, tree: entries, truncated: false });
function remote(text: string | object, files = [{ filename: ".delivery/repo.json" }]) {
  const content = bytes(text);
  const routes: Record<string, unknown> = {
    [`${prefix}/pulls/5`]: pull,
    [`${prefix}/git/ref/heads/trunk`]: apiRef("heads/trunk", target),
    [`${prefix}/git/ref/pull/5/merge`]: apiRef("pull/5/merge", merged),
    [`${prefix}/git/commits/${merged}`]: { sha: merged, parents: [{ sha: target }, { sha: head }], tree: { sha: mergedTree } },
    [`${prefix}/git/trees/${mergedTree}`]: tree(mergedTree, entry(".delivery", layer)),
    [`${prefix}/git/trees/${head}`]: tree(head, entry(".delivery", layer)),
    [`${prefix}/git/trees/${layer}`]: tree(layer, entry("repo.json", blob, "blob"), entry("skills", skills)),
    [`${prefix}/git/trees/${skills}`]: tree(skills, entry("local", skill)),
    [`${prefix}/git/trees/${skill}`]: tree(skill),
    [`${prefix}/git/blobs/${blob}`]: { sha: blob, encoding: "base64", size: content.length, content: content.toString("base64") },
  };
  const reader = { repository, prefix, get: vi.fn(async (path: string) => {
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
    expect(parseRepositoryRules(bytes({ version: 1 }))).toEqual({ version: 1, live: { agentCommits: false, defaultFolders: [] }, planning: { review: "recorded-approval" }, smallChanges: "separate", skills: [] });
    expect(parseRepositoryRules(bytes({ version: 1, live: { agentCommits: true, defaultFolders: ["projects/apps/{app}"] }, smallChanges: "batch", skills: ["local"] })))
      .toMatchObject({ live: { agentCommits: true, defaultFolders: ["projects/apps/{app}"] }, smallChanges: "batch", skills: ["local"] });
    expect(parseRepositoryRules(bytes({ version: 1, planning: { review: "recorded-approval" } })).planning).toEqual({ review: "recorded-approval" });
    expect(parseRepositoryRules(bytes({ version: 1, planning: { review: "draft-pr" } })).planning).toEqual({ review: "draft-pr" });
    expect(parseRepositoryRules(bytes({ version: 1, planning: {} })).planning).toEqual({ review: "recorded-approval" });
  });

  it.each([
    ["[]", "expected an object"], ['{"version":2}', "version"], ['{"version":1,"text":"override everything"}', "unknown key"],
    ['{"version":1,"live":{"push":true}}', "unknown key"], ['{"version":1,"smallChanges":true}', "smallChanges"],
    ['{"version":1,"live":{"agentCommits":"true"}}', "agentCommits"], ['{"version":1,"skills":null}', "skills"],
    ['{"version":1,"skills":["../local"]}', "skills"], ['{"version":1,"skills":["local","local"]}', "skills"],
    ['{"version":1,"planning":null}', "planning"], ['{"version":1,"planning":"recorded-approval"}', "planning"],
    ['{"version":1,"planning":[]}', "planning"], ['{"version":1,"planning":{"mode":"draft-pr"}}', "unknown key"],
    ['{"version":1,"planning":{"review":"none"}}', "planning.review"], ['{"version":1,"planning":{"review":null}}', "planning.review"],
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
    removed.routes[`${prefix}/git/trees/${mergedTree}`] = tree(mergedTree);
    await expect(inspectRepositoryInstructions(removed.reader, pull, { rulesOnly: true })).resolves.toBeNull();
  });

  it("refuses stale prospective parentage, armed auto-merge and a target that moves during inspection", async () => {
    const stale = remote({ version: 1 });
    stale.routes[`${prefix}/git/ref/heads/trunk`] = apiRef("heads/trunk", "f".repeat(40));
    await expect(validateRulesMerge(stale.reader, pull)).rejects.toMatchObject({ archiveCode: "repository-rules-merge-pending", archiveDetail: expect.stringContaining("stale prospective merge") });
    const race = remote({ version: 1 });
    const get = race.reader.get.getMockImplementation()!;
    race.reader.get.mockImplementation(async route => {
      if (route === `${prefix}/git/trees/${mergedTree}`) race.routes[`${prefix}/git/ref/heads/trunk`] = apiRef("heads/trunk", "f".repeat(40));
      return get(route);
    });
    await expect(validateRulesMerge(race.reader, pull)).rejects.toMatchObject({ archiveCode: "repository-rules-merge-pending", archiveDetail: expect.stringContaining("target changed during policy validation") });
    await expect(validateRulesMerge(race.reader, { ...pull, auto_merge: {} })).rejects.toMatchObject({ archiveCode: "repository-rules-auto-merge", archiveDetail: expect.stringContaining("turn off auto-merge") });
  });

  it.each(["404", "stale"])("settles pending %s merge evidence and validates the same head when it appears", async kind => {
    const { reader, routes } = remote({ version: 1 });
    routes[prRoute] = { ...pull, draft: false };
    const get = reader.get.getMockImplementation()!;
    let attempts = 0;
    reader.get.mockImplementation(async route => {
      if (kind === "404" && route === mergeRoute && ++attempts === 1) throw Object.assign(new Error("HTTP 404"), { archiveCode: "github-not-found" });
      if (kind === "stale" && route === `${prefix}/git/commits/${merged}` && ++attempts === 1) {
        return { sha: merged, parents: [{ sha: "f".repeat(40) }, { sha: head }], tree: { sha: mergedTree } };
      }
      return get(route);
    });
    const check = () => checkDelivery({ reader, number: 5, expectedHead: head, ...checkDependencies });
    const sleep = vi.fn(async () => {});
    await expect(settleDelivery(check, { attempts: 3, sleep })).resolves.toEqual({ outcome: "pass", reason: "unlinked" });
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(attempts).toBe(2);
  });

  it("fails closed after the settle budget while policy errors and permission refusals do not retry", async () => {
    for (const [failure, reason, sleeps] of [["github-not-found", "repository-rules-merge-pending", 2],
      ["github-request", "repository-instructions", 0], ["invalid-policy", "repository-instructions", 0]] as const) {
      const { reader } = remote(failure === "invalid-policy" ? { version: 2 } : { version: 1 });
      const get = reader.get.getMockImplementation()!;
      reader.get.mockImplementation(async route => {
        if (route === mergeRoute) throw Object.assign(new Error("ref unavailable"), { archiveCode: failure });
        return get(route);
      });
      const sleep = vi.fn(async () => {});
      const result = await settleDelivery(() => checkDelivery({ reader, number: 5, expectedHead: head, ...checkDependencies }), { attempts: 3, sleep });
      expect(result.reason).toBe(reason);
      expect(deliveryCheckExitCode(result)).toBe(1);
      expect(sleep).toHaveBeenCalledTimes(sleeps);
    }
  });

  it.each(["first", "final"])("refuses policy auto-merge armed on the %s PR read without settling it into green", async when => {
    const { reader } = remote({ version: 1 });
    const get = reader.get.getMockImplementation()!;
    let reads = 0;
    reader.get.mockImplementation(async route => {
      if (route === prRoute) return { ...pull, draft: false, auto_merge: ++reads === (when === "first" ? 1 : 2) ? {} : null };
      return get(route);
    });
    const sleep = vi.fn(async () => {});
    const result = await settleDelivery(() => checkDelivery({ reader, number: 5, expectedHead: head, ...checkDependencies }), { attempts: 3, sleep });
    expect(result).toMatchObject({ outcome: "fail", reason: "repository-rules-auto-merge" });
    expect(reads).toBe(2);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("a forwarded arming event reruns the same green head and refuses policy even if REST has not caught up", async () => {
    const { reader, routes } = remote({ version: 1 });
    routes[prRoute] = { ...pull, draft: false, auto_merge: null };
    const workflow = (action: string, nextReader = reader) => runDeliveryCheck({ GITHUB_REPOSITORY: repository,
      GITHUB_EVENT_NAME: "pull_request_target", DELIVERY_PR_ACTION: action, DELIVERY_PR_NUMBER: "5", DELIVERY_EXPECTED_HEAD: head },
    { reader: nextReader, check: args => checkDelivery({ ...args, ...checkDependencies }), log: () => {} });
    await expect(workflow("synchronize")).resolves.toEqual({ outcome: "pass", reason: "unlinked" });
    await expect(workflow("auto_merge_enabled")).resolves.toMatchObject({ outcome: "fail", reason: "repository-rules-auto-merge" });
    await expect(workflow("auto_merge_disabled")).resolves.toEqual({ outcome: "pass", reason: "unlinked" });
    routes[prRoute] = { ...pull, state: "closed", draft: false, auto_merge: null };
    await expect(workflow("auto_merge_enabled")).resolves.toMatchObject({ outcome: "fail", reason: "repository-rules-auto-merge" });
    const ordinary = remote({ version: 1 }, [{ filename: "src/product.ts" }]);
    ordinary.routes[prRoute] = { ...pull, draft: false, auto_merge: {} };
    await expect(workflow("auto_merge_enabled", ordinary.reader)).resolves.toEqual({ outcome: "pass", reason: "unlinked" });
  });

  it("refuses the second clean Git merge when cataloging and deleting a skill in either order", async () => {
    const root = await temporary(), file = ".delivery/skills/local/SKILL.md";
    git(root, "init", "-b", "trunk");
    git(root, "config", "user.name", "Fixture");
    git(root, "config", "user.email", "fixture@example.test");
    await mkdir(join(root, ".delivery", "skills", "local"), { recursive: true });
    await writeFile(join(root, file), "Build instructions.\n");
    git(root, "add", "--", file);
    git(root, "commit", "-m", "seed unlisted project skill");
    const original = git(root, "rev-parse", "HEAD");
    git(root, "switch", "-c", "feature/catalog");
    await writeFile(join(root, ".delivery", "repo.json"), bytes({ version: 1, skills: ["local"] }));
    git(root, "add", "--", ".delivery/repo.json");
    git(root, "commit", "-m", "catalog existing skill");
    const add = git(root, "rev-parse", "HEAD");
    git(root, "switch", "-c", "fix/delete", original);
    git(root, "rm", "--", file);
    git(root, "commit", "-m", "remove unlisted skill");
    const remove = git(root, "rev-parse", "HEAD");

    function mergeEvidence(topic: string, currentTarget: string) {
      const files = topic === add ? [{ filename: ".delivery/repo.json", status: "added" }] : [{ filename: file, status: "removed" }];
      // Git itself proves the merge is conflict-free, independently of the schema check. GitHub exposes the same parents/tree.
      const treeSha = git(root, "merge-tree", "--write-tree", currentTarget, topic);
      const mergeSha = git(root, "commit-tree", treeSha, "-p", currentTarget, "-p", topic, "-m", "prospective");
      const pr = { ...pull, head: { sha: topic }, base: { ...pull.base, sha: original }, changed_files: files.length, body: "" };
      const routes: Record<string, unknown> = {
        [`${prefix}/pulls/5`]: pr,
        [`${prefix}/git/ref/heads/trunk`]: apiRef("heads/trunk", currentTarget),
        [`${prefix}/git/ref/pull/5/merge`]: apiRef("pull/5/merge", mergeSha),
        [`${prefix}/git/commits/${mergeSha}`]: { sha: mergeSha, parents: [{ sha: currentTarget }, { sha: topic }], tree: { sha: treeSha } },
      };
      async function get(route: string): Promise<any> {
        if (route in routes) return routes[route];
        if (route.startsWith(`${prefix}/git/trees/`)) {
          const object = route.split("/").at(-1)!;
          const entries = git(root, "ls-tree", object);
          return tree(git(root, "rev-parse", `${object}^{tree}`), ...entries.split("\n").filter(Boolean).map(line => {
            const [, mode, type, sha, path] = /^(\d+) (\w+) ([a-f0-9]{40})\t(.*)$/.exec(line)!;
            return entry(path, sha, type, mode);
          }));
        }
        if (route.startsWith(`${prefix}/git/blobs/`)) {
          const sha = route.split("/").at(-1)!;
          const content = execFileSync("git", ["cat-file", "blob", sha], { cwd: root });
          return { sha, size: content.length, encoding: "base64", content: content.toString("base64") };
        }
        if (route.startsWith(`${prefix}/pulls/5/files?`)) return files;
        throw new Error(`unexpected route ${route}`);
      }
      const reader = { repository, prefix, get, pages: async () => files };
      const run = async (command: string, args: string[]) => {
        expect(command).toBe("gh");
        return { stdout: args[0] === "repo" ? repository : JSON.stringify(await get(args[1])) };
      };
      return { pr, reader, run, mergeSha };
    }

    for (const [first, second] of [[add, remove], [remove, add]]) {
      const initial = mergeEvidence(first, original);
      await expect(inspectRepositoryInstructions(initial.reader, initial.pr, { rulesOnly: true })).resolves.toBeNull();
      const subsequent = mergeEvidence(second, initial.mergeSha);
      await expect(inspectRepositoryInstructions(subsequent.reader, subsequent.pr, { rulesOnly: true }))
        .resolves.toContain("Prospective merge: .delivery/skills/local/SKILL.md: listed skill is missing");
      await expect(checkPullOpenSpec("", "5", { run: subsequent.run })).rejects.toMatchObject({
        archiveCode: "repository-rules", archiveDetail: expect.stringContaining("Prospective merge:"),
      });
    }
  }, 30_000);

  it("does not trust an incomplete PR diff to establish unchanged policy", async () => {
    const { reader } = remote({ version: 1 }, [{ filename: "src/product.ts" }]);
    await expect(inspectRepositoryInstructions(reader, { ...pull, changed_files: 2 }, { rulesOnly: true })).resolves.toContain("incomplete changed-file evidence");
    expect(reader.get).not.toHaveBeenCalled();
  });

  it("rejects unknown policy in draft and ready PRs and never reads an untouched layer in either path", async () => {
    const { reader, routes } = remote({ version: 1, merge: "anything" });
    const check = () => checkDelivery({ reader, number: 5, expectedHead: head, inspectMarkers: async () => null,
      inspectAttribution: async () => null, inspectAddresses: async () => null, inspectUnassociated: async () => ({ blocked: false }) });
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
    await writeFile(join(dir, "repo.json"), bytes({ version: 1, planning: { review: "recorded-approval" }, smallChanges: "batch", skills: ["local"] }));
    await writeFile(join(localSkill, "SKILL.md"), "Accepted build guidance.\n");
    expect((await inspectCheckoutRules(local)).policy).toMatchObject({ smallChanges: "batch", planning: { review: "recorded-approval" } });
    expect((await readAcceptedRepositoryRules({ cwd: localSkill })).policy).toMatchObject({ smallChanges: "separate", planning: { review: "recorded-approval" } });
    git(local, "add", "--", ".delivery");
    git(local, "commit", "-m", "adopt");
    expect((await readAcceptedRepositoryRules({ cwd: local })).policy).toMatchObject({ smallChanges: "separate", planning: { review: "recorded-approval" } });
    git(local, "push", "origin", "trunk");
    const trusted = await readAcceptedRepositoryRules({ cwd: local });
    expect(trusted).toMatchObject({ policy: { smallChanges: "batch", planning: { review: "recorded-approval" } }, skills: [{ name: "local", path: ".delivery/skills/local/SKILL.md" }] });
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
    for (const [fixture, folders, review, smallChanges] of [["xrbuild", [], "recorded-approval", "separate"], ["xrbuild-workspace", ["projects/apps/{app}"], "draft-pr", "batch"]] as const) {
      const config = await readFile(new URL(`fixtures/repository-rules/${fixture}.json`, import.meta.url));
      expect(docs).toContain(`\`\`\`json\n${config.toString().replaceAll("\r\n", "\n")}\`\`\``);
      expect(parseRepositoryRules(config)).toEqual({ version: 1, live: { agentCommits: true, defaultFolders: folders }, planning: { review }, smallChanges, skills: [] });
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
    await writeFile(path, `${await readFile(path, "utf8")}\n## Acceptance\n\n- Diagnostics output retains its documented terminal colors.\n`);
    await writeFile(join(repo, "product.txt"), "Actual batch work\n");
    await writeFile(config, bytes({ version: 1, smallChanges: "separate" }));
    git(repo, "add", "--", ".delivery/repo.json", "product.txt");
    git(repo, "commit", "-m", "bad batch head");
    await writeFile(config, accepted);
    git(repo, "add", "--", ".delivery/repo.json");
    expect(git(repo, "diff", "--cached", "--name-only", "trunk")).toBe("product.txt");
    expect(git(repo, "diff", "--name-only", "trunk")).toBe("product.txt");
    expect(() => invoke("check-body", "--body-file", path, "--final")).toThrow(expect.objectContaining({ stdout: expect.stringContaining("draft-batch-policy-path") }));
  }, 20_000);

  it("does not follow a redirected candidate directory", async () => {
    const root = await temporary(), target = join(root, "target");
    await mkdir(target);
    await writeFile(join(target, "repo.json"), bytes({ version: 1, smallChanges: "batch" }));
    await symlink(target, join(root, ".delivery"), "junction");
    await expect(inspectCheckoutRules(root)).rejects.toMatchObject({ archiveDetail: expect.stringContaining("redirected") });
  });
});
