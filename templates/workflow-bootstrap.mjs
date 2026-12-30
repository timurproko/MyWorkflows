#!/usr/bin/env node
// Copy to scripts/workflow-bootstrap.mjs in a repository that adopts the shared delivery workflow, and run it
// from something every agent does anyway: the package manager's `prepare` script, and a Git `pre-push` hook.
// It downloads timurproko/MyWorkflows to ~/.workflow when this machine does not have it, then lets that copy keep
// itself current and link its skill and `delivery` command. This file is the one piece a repository must carry,
// because something has to exist before the download does; everything else lives in the shared repository.
//
// Invariant: it never fails its caller. Offline or without access, installing dependencies and pushing still work.
// The one exception is `pre-push <remote>`, for a repository that keeps its own Git hooks folder: its pre-push hook
// runs `node scripts/workflow-bootstrap.mjs pre-push "$1" || exit 1`, which also runs the shared pre-push check on
// the push git describes and fails the push that check refuses, or when the check is not on this machine.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Equivalent to `git rev-parse --local-env-vars`, plus every config-injection entry (including indexed keys).
// Keep this block identical in the standalone bootstrap template, which cannot import the shared checkout yet.
export function managedGitEnvironment(env = process.env) {
  const local = new Set([
    "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_OBJECT_DIRECTORY", "GIT_DIR", "GIT_WORK_TREE",
    "GIT_IMPLICIT_WORK_TREE", "GIT_GRAFT_FILE", "GIT_INDEX_FILE", "GIT_NO_REPLACE_OBJECTS",
    "GIT_REPLACE_REF_BASE", "GIT_PREFIX", "GIT_SHALLOW_FILE", "GIT_COMMON_DIR",
  ]);
  return Object.fromEntries(Object.entries(env).filter(([key]) => {
    // Windows environment names are case-insensitive; do not retain a differently-cased selector there.
    const name = key.toUpperCase();
    return !local.has(name) && name !== "GIT_CONFIG" && !name.startsWith("GIT_CONFIG_");
  }));
}

const SOURCE_URL = "https://github.com/timurproko/MyWorkflows.git";
const root = join(homedir(), ".workflow");
const command = join(root, "bin", "delivery.mjs");
// Rationale: output goes to stderr so a caller that reads this process's stdout (a hook, a script) is not disturbed.
// Hooks export their caller's Git identity. Neither clone nor even an older delivery CLI may inherit it.
const options = { env: managedGitEnvironment(), stdio: ["ignore", 2, 2], windowsHide: true, timeout: 120_000 };
const [mode, remote = "origin"] = process.argv.slice(2);
// Rationale: CI runners get the workflow from the reusable workflow, not from a machine copy; there the pull
// request's Delivery check reads the same rule.
const ci = Boolean(process.env.CI);
let push = null;
// Read before anything else runs: git describes the push on standard input, which a child must not consume.
if (mode === "pre-push" && !ci) {
  try { push = readFileSync(0, "utf8"); } catch { push = ""; }
}

try {
  if (!ci && !process.env.WORKFLOW_BOOTSTRAP_SKIP) {
    if (!existsSync(join(root, ".git"))) spawnSync("git", ["clone", "--quiet", SOURCE_URL, root], options);
    if (existsSync(command)) spawnSync(process.execPath, [command, "bootstrap"], options);
    else console.error(`shared workflow not available: could not download ${SOURCE_URL} to ${root}`);
  }
} catch (error) {
  console.error(`shared workflow bootstrap skipped: ${error.message}`);
}

if (push !== null) {
  // The check reads the repository being pushed from, so it keeps the hook's own environment.
  const check = existsSync(command)
    ? spawnSync(process.execPath, [command, "pre-push", remote], { input: push, stdio: ["pipe", 2, 2], windowsHide: true, timeout: 120_000 })
    : null;
  if (!check) console.error("Push refused: the shared commit address check is not on this machine; run delivery install.");
  // 1 is the check's own refusal, already explained. Anything else (an older copy, a time-out) explained nothing.
  else if (check.status !== 0 && check.status !== 1) console.error("Push refused: the shared commit address check did not finish; run delivery update and push again.");
  process.exitCode = check?.status === 0 ? 0 : 1;
}
