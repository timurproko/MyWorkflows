import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { RULE_URL } from "./commit-addresses.mjs";
import { defaultGit, samePath } from "./worktree-cleanup.mjs";

// The line that tells this hook from one someone else wrote; only a hook carrying it is ever rewritten.
const MARK = "# Written by the shared delivery workflow's bootstrap, which rewrites it when the workflow changes it.";
// A hook of the repository's own that already runs the shared check, through its bootstrap file or the command.
const RUNS_CHECK = /(?:delivery(?:\.mjs)?|workflow-bootstrap\.mjs)["']?\s+pre-push\b/;

/** The pre-push hook the bootstrap writes into a clone: it runs `delivery pre-push` from the managed copy at `root`. */
export function prePushHook(root) {
  const check = join(root, "bin", "delivery.mjs").replaceAll("\\", "/").replaceAll("'", "'\\''");
  return [
    "#!/bin/sh",
    MARK,
    "# It refuses a push whose new commits name someone by an address that is not a GitHub no-reply address.",
    `check='${check}'`,
    "if [ ! -f \"$check\" ]; then",
    "  echo \"Push refused: the shared commit address check is missing on this machine; run delivery install.\" >&2",
    "  exit 1",
    "fi",
    "exec node \"$check\" pre-push \"$@\"",
    "",
  ].join("\n");
}

/**
 * Give the clone at `cwd` the shared pre-push check. The hook is written only into the clone's own hooks folder
 * (`.git/hooks`), never into a folder `core.hooksPath` names, which the repository or the machine owns, and never
 * over a hook someone else wrote, such as Git LFS's. Returns one report line, or `null` when nothing needs saying.
 */
export async function installPrePushHook({ cwd = process.cwd(), root, git = defaultGit } = {}) {
  let hooks, common;
  try {
    [hooks, common] = (await git(cwd, ["rev-parse", "--path-format=absolute", "--git-path", "hooks", "--git-common-dir"])).trim().split(/\r?\n/);
  } catch {
    return null;
  }
  if (!hooks || !common) return null;
  const file = join(hooks, "pre-push");
  const shown = file.replaceAll("\\", "/");
  const wanted = prePushHook(root);
  const current = await readFile(file, "utf8").catch(() => null);
  if (current?.includes(MARK)) {
    if (current === wanted) return null;
    await writeFile(file, wanted);
    await chmod(file, 0o755);
    return `updated the shared pre-push hook ${shown}`;
  }
  if (current !== null && RUNS_CHECK.test(current)) return null;
  if (!samePath(resolve(hooks), resolve(common, "hooks"))) {
    return `the pre-push hook in this repository's own hooks folder ${hooks.replaceAll("\\", "/")} does not run the shared commit address check; add it as ${RULE_URL} shows`;
  }
  if (current !== null) return `left the existing pre-push hook ${shown} as it is; it does not run the shared commit address check, so add it as ${RULE_URL} shows`;
  // Git LFS uploads objects from its own pre-push hook; taking that place would push pointers without their files.
  if (await stat(join(common, "lfs")).catch(() => null)) return `no pre-push hook written to ${shown}: this clone uses Git LFS, which needs that hook; add the shared commit address check to it as ${RULE_URL} shows`;
  await mkdir(hooks, { recursive: true });
  await writeFile(file, wanted, { mode: 0o755 });
  return `installed the shared pre-push hook ${shown}`;
}
