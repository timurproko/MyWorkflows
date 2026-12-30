import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { deliveryCheckExitCode, main } from "../scripts/delivery-check.mjs";
import { createRulesMergeReader } from "../scripts/repository-rules.mjs";

const repository = "example/workspace", prefix = `/repos/${repository}`;
const skill = ".delivery/skills/build-ui/SKILL.md";
const manifest = ".delivery/repo.json";
const gitEnv = { ...process.env };
for (const key of ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"]) delete gitEnv[key];

// A stale GitHub test merge for a rules-changing PR must not require a new head, or hide conflicts or bad inputs.
it.each([
  { scenario: "unrelated main advance", outcome: "pass", reason: "unlinked", detail: "" },
  { scenario: "current main removed the cataloged skill", outcome: "fail", reason: "repository-instructions", detail: "listed skill is missing" },
  { scenario: "main and the PR conflict outside the rules directory", outcome: "fail", reason: "repository-instructions", detail: "current target and exact PR head conflict" },
  { scenario: "the fetched pull ref disagrees with the event head", outcome: "wait", reason: "repository-rules-merge-pending", detail: "target or PR head changed during Git fetch" },
])("checks a stale test merge on the original head: $scenario", async ({ scenario, outcome, reason, detail }) => {
  const root = await mkdtemp(join(tmpdir(), "delivery-stale-merge-test-"));
  const published = join(root, "published.git");
  const gitAt = (cwd: string, ...args: string[]) => execFileSync("git", args, {
    cwd, env: gitEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }).trimEnd();
  const git = (...args: string[]) => gitAt(root, ...args);
  async function write(path: string, text: string) { await writeFile(join(root, path), `${text}\n`); }
  function commit(message: string) {
    git("add", "--all");
    git("commit", "-m", message);
    return git("rev-parse", "HEAD");
  }
  try {
    git("init", "-b", "main");
    git("config", "user.name", "Repository maintainer");
    git("config", "user.email", "maintainer@example.test");
    await mkdir(join(root, ".delivery", "skills", "build-ui"), { recursive: true });
    await write(skill, "Run the web build before opening a pull request.");
    await write("README.md", "Build and test the workspace.");
    const oldTarget = commit("Document the workspace build");
    git("switch", "-c", "catalog-build-guidance");
    await write(manifest, JSON.stringify({ version: 1, skills: ["build-ui"] }));
    const conflicted = scenario === "main and the PR conflict outside the rules directory";
    if (conflicted) await write("README.md", "Use the documented offline build.");
    const head = commit("Catalog the project build guidance");
    const staleTree = git("rev-parse", "HEAD^{tree}");
    const staleMerge = git("commit-tree", staleTree, "-p", oldTarget, "-p", head, "-m", "Test merge before main advances");
    git("switch", "main");
    if (scenario === "current main removed the cataloged skill") git("rm", "--", skill);
    await write("README.md", "Run the workspace build and the browser smoke test.");
    const target = commit("Update the workspace build instructions");
    const publishedHead = scenario === "the fetched pull ref disagrees with the event head" ? oldTarget : head;
    git("init", "--bare", published);
    git("push", published, "refs/heads/main", `${publishedHead}:refs/pull/5/head`, `${staleMerge}:refs/pull/5/merge`);
    const publishedRef = (ref: string) => gitAt(published, "rev-parse", ref);
    const files = [{ filename: manifest, status: "added" }, ...(conflicted ? [{ filename: "README.md", status: "modified" }] : [])];
    const pull = { state: "open", draft: false, number: 5, title: "Catalog the project build guidance", body: "",
      head: { sha: head, ref: "catalog-build-guidance", repo: { full_name: repository } },
      base: { ref: "main", sha: oldTarget, repo: { full_name: repository } }, changed_files: files.length };
    const apiRef = (ref: string) => ({ ref, object: { sha: publishedRef(ref), type: "commit" } });
    const reader = { repository, prefix, readMergedRules: createRulesMergeReader({ repository, remoteUrl: pathToFileURL(published).href }),
      pages: async (route: string) => {
        if (route === "/pulls/5/files") return files;
        if (route === "/pulls/5/commits") return [{ sha: head, commit: { message: "Catalog the project build guidance",
          author: { name: "Maintainer", email: "1+maintainer@users.noreply.github.com", date: new Date().toISOString() },
          committer: { name: "GitHub", email: "noreply@github.com", date: new Date().toISOString() } } }];
        throw new Error(`Unexpected pagination: ${route}`);
      },
      get: async (route: string) => {
        if (route === `${prefix}/pulls/5`) return pull;
        if (route === `${prefix}/git/ref/heads/main`) return apiRef("refs/heads/main");
        if (route === `${prefix}/git/ref/pull/5/merge`) return apiRef("refs/pull/5/merge");
        if (route === `${prefix}/git/commits/${staleMerge}`) return { sha: staleMerge,
          parents: gitAt(published, "show", "-s", "--format=%P", staleMerge).split(" ").map(sha => ({ sha })), tree: { sha: staleTree } };
        if (route === `${prefix}/compare/${oldTarget}...${head}?per_page=100&page=1`) {
          const commits = gitAt(published, "rev-list", "--reverse", `${oldTarget}..${head}`).split("\n").map(sha => ({ sha }));
          return { status: "ahead", base_commit: { sha: oldTarget }, total_commits: commits.length, commits,
            merge_base_commit: { sha: gitAt(published, "merge-base", oldTarget, head) } };
        }
        const [object, query] = route.split("/").at(-1)!.split("?");
        if (route.startsWith(`${prefix}/git/trees/`)) {
          const entries = gitAt(published, "ls-tree", ...(query === "recursive=1" ? ["-r", "-t"] : []), object);
          return { sha: gitAt(published, "rev-parse", `${object}^{tree}`), truncated: false, tree: entries.split("\n").filter(Boolean).map(line => {
            const [, mode, type, sha, path] = /^(\d+) (\w+) ([a-f0-9]{40})\t(.*)$/.exec(line)!;
            return { mode, type, sha, path };
          }) };
        }
        if (route.startsWith(`${prefix}/git/blobs/`)) {
          const bytes = execFileSync("git", ["cat-file", "blob", object], { cwd: published, env: gitEnv });
          return { sha: object, size: bytes.length, encoding: "base64", content: bytes.toString("base64") };
        }
        throw new Error(`Unexpected read: ${route}`);
      } };
    const result = await main({ GITHUB_REPOSITORY: repository, DELIVERY_PR_NUMBER: "5", DELIVERY_EXPECTED_HEAD: head },
      { reader, settle: { attempts: 1 } });
    expect(result).toMatchObject({ outcome, reason, ...(detail && { detail: expect.stringContaining(detail) }) });
    expect(deliveryCheckExitCode(result)).toBe(outcome === "pass" ? 0 : 1);
    expect(publishedRef("refs/pull/5/head")).toBe(publishedHead);
    expect(publishedRef("refs/pull/5/merge")).toBe(staleMerge);
    expect(publishedRef("refs/heads/main")).toBe(target);
  } finally { await rm(root, { force: true, recursive: true }); }
}, 30_000);
