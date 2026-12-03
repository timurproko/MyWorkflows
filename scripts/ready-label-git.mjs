import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { SHA } from "./ready-label-policy.mjs";
import { validateRepository } from "./repository-labels.mjs";

/** Git object data only: no checkout, hooks, PR code, dependencies or artifacts. */
export async function proveCleanMerge({ repository, commit, token }) {
  validateRepository(repository);
  const parents = commit.parents?.map(parent => parent.sha);
  if (parents?.length !== 2 || !parents.every(sha => SHA.test(sha)) || !SHA.test(commit.commit?.tree?.sha ?? "")) return false;
  const dir = await mkdtemp(join(tmpdir(), "delivery-merge-proof-"));
  const run = promisify(execFile);
  const git = args => run("git", ["--no-replace-objects", "-c", "core.hooksPath=/dev/null", ...args], {
    cwd: dir, timeout: 30_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  try {
    await git(["init", "--bare", "--quiet"]);
    const auth = token ? ["-c", `http.extraHeader=Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`] : [];
    await git([...auth, "fetch", "--quiet", "--no-tags", `https://github.com/${repository}.git`, ...parents]);
    const result = await git(["merge-tree", "--write-tree", ...parents]);
    return result.stdout.trim() === commit.commit.tree.sha;
  } catch { return false; } finally { await rm(dir, { recursive: true, force: true }); }
}
