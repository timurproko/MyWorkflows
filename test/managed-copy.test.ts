import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, readlink, rename, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { disableClaudeAttribution, installEverything } from "../scripts/install.mjs";
import { managedGitEnvironment } from "../scripts/git-environment.mjs";
import { ensureManagedCopy, installPinned, legacyRoot, managedRoot, refreshManagedCopy, SOURCE_URL } from "../scripts/managed-copy.mjs";
import { ensureOpenspecSkills } from "../scripts/openspec-skills.mjs";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], {
  cwd, encoding: "utf8", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
});

async function upstream() {
  const root = await mkdtemp(join(tmpdir(), "delivery-managed-"));
  roots.push(root);
  const origin = join(root, "origin");
  await mkdir(join(origin, "skills", "change-delivery"), { recursive: true });
  git(origin, "init", "--quiet", "--initial-branch=main");
  await writeFile(join(origin, ".gitattributes"), "* -text\n");
  await writeFile(join(origin, "skills", "change-delivery", "SKILL.md"), "name: change-delivery\nversion one\n");
  git(origin, "add", "-A");
  git(origin, "commit", "--quiet", "-m", "one");
  const home = join(root, "home");
  await mkdir(home);
  return { root, origin, home };
}

async function publish(origin: string, text: string) {
  await writeFile(join(origin, "skills", "change-delivery", "SKILL.md"), text);
  git(origin, "commit", "--quiet", "-am", "next");
}

// Use a separate Node process so the real Git boundary inherits hook-style state without changing the test runner.
function managedChild(home: string, env: NodeJS.ProcessEnv, action: "ensure" | "refresh" = "ensure", url?: string) {
  const module = pathToFileURL(resolve("scripts/managed-copy.mjs")).href;
  const code = `import { ensureManagedCopy, refreshManagedCopy, managedRoot } from ${JSON.stringify(module)};
    const home = ${JSON.stringify(home)};
    console.log(await ${action === "ensure" ? `ensureManagedCopy({ home, url: ${JSON.stringify(url)} })`
      : "refreshManagedCopy({ home, root: managedRoot(home), force: true, refreshSkills: async () => [] })"});`;
  return execFileSync(process.execPath, ["--input-type=module", "--eval", code], {
    cwd: home, encoding: "utf8", stdio: "pipe", timeout: 30_000,
    env: { ...process.env, HOME: home, USERPROFILE: home, ...env },
  });
}

async function foreignRepository(root: string) {
  const origin = join(root, "foreign-origin");
  const foreign = join(root, "foreign");
  await mkdir(origin);
  git(origin, "init", "--quiet", "--initial-branch=main");
  await writeFile(join(origin, ".gitattributes"), "* -text\n");
  await writeFile(join(origin, "foreign.txt"), "foreign upstream\n");
  await writeFile(join(origin, "staged.txt"), "initial\n");
  git(origin, "add", "-A");
  git(origin, "commit", "--quiet", "-m", "foreign upstream");
  git(root, "clone", "--quiet", origin, foreign);
  await writeFile(join(foreign, "foreign.txt"), "foreign unpublished commit\n");
  git(foreign, "commit", "--quiet", "-am", "ahead of upstream");
  git(foreign, "branch", "keep-ref");
  git(foreign, "tag", "keep-tag");
  await writeFile(join(foreign, "staged.txt"), "staged edit\n");
  git(foreign, "add", "staged.txt");
  await writeFile(join(foreign, "staged.txt"), "unstaged on top of staged edit\n");
  await writeFile(join(foreign, "foreign.txt"), "unstaged foreign edit\n");
  await writeFile(join(foreign, "untracked.txt"), "untracked foreign content\n");
  return { foreign, foreignOrigin: origin };
}

async function workingTree(root: string, prefix = "", includeGit = false): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
    if (!prefix && entry.name === ".git" && !includeGit) continue;
    const path = join(prefix, entry.name);
    if (entry.isSymbolicLink()) files[path] = `link:${await readlink(join(root, path))}`;
    else if (entry.isDirectory()) Object.assign(files, await workingTree(root, path, includeGit));
    else files[path] = (await readFile(join(root, path))).toString("base64");
  }
  return files;
}

async function snapshot(root: string, metadata = join(root, ".git")) {
  return {
    branch: git(root, "symbolic-ref", "HEAD"), head: git(root, "rev-parse", "HEAD"),
    refs: git(root, "for-each-ref", "--format=%(refname) %(objectname) %(symref)"),
    status: git(root, "status", "--porcelain=v1", "--untracked-files=all"),
    index: (await readFile(join(metadata, "index"))).toString("base64"),
    files: await workingTree(root),
  };
}

const contaminationCases = ["absolute Git dir", "relative Git dir", "explicit worktree", "index", "common dir",
  "objects", "alternates", "shallow", "config parameters", "indexed config", "combined"];

function contamination(kind: string, cwd: string, foreign: string, foreignOrigin: string): NodeJS.ProcessEnv {
  const metadata = join(foreign, ".git");
  const indexed = { GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "core.worktree", GIT_CONFIG_VALUE_0: foreign,
    GIT_CONFIG_KEY_1: "remote.origin.url", GIT_CONFIG_VALUE_1: foreignOrigin };
  switch (kind) {
    case "absolute Git dir": return { GIT_DIR: metadata };
    case "relative Git dir": return { GIT_DIR: relative(cwd, metadata) };
    case "explicit worktree": return { GIT_DIR: metadata, GIT_WORK_TREE: foreign };
    case "index": return { GIT_INDEX_FILE: join(metadata, "index") };
    case "common dir": return { GIT_COMMON_DIR: metadata };
    case "objects": return { GIT_OBJECT_DIRECTORY: join(metadata, "objects") };
    case "alternates": return { GIT_ALTERNATE_OBJECT_DIRECTORIES: join(metadata, "objects") };
    case "shallow": return { GIT_SHALLOW_FILE: join(metadata, "missing-shallow") };
    case "config parameters": return { GIT_CONFIG_PARAMETERS: `'core.worktree'='${foreign.replaceAll("\\", "/")}'` };
    case "indexed config": return indexed;
    default: return { GIT_DIR: metadata, GIT_WORK_TREE: foreign, GIT_COMMON_DIR: metadata,
      GIT_INDEX_FILE: join(metadata, "index"), GIT_OBJECT_DIRECTORY: join(metadata, "objects"),
      GIT_ALTERNATE_OBJECT_DIRECTORIES: join(metadata, "objects"), GIT_SHALLOW_FILE: join(metadata, "missing-shallow"),
      GIT_PREFIX: "foreign/prefix/", GIT_CONFIG: join(metadata, "config"), ...indexed };
  }
}

describe("managed Git environment", () => {
  it("removes Git's local variables and all config injection entries, preserving transport and the parent", () => {
    const names = git(process.cwd(), "rev-parse", "--local-env-vars").trim().split(/\r?\n/);
    const auth = { GIT_SSH: "ssh-custom", GIT_SSH_COMMAND: "ssh -i private-key", GIT_SSH_VARIANT: "ssh",
      SSH_AUTH_SOCK: "agent", GIT_ASKPASS: "askpass", SSH_ASKPASS: "ssh-askpass", HTTPS_PROXY: "https://proxy",
      GIT_TERMINAL_PROMPT: "0", HOME: "home", USERPROFILE: "home", PATH: "bin", GIT_TRACE: "1" };
    const local = Object.fromEntries([...names, "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0", "GIT_CONFIG_KEY_400",
      "GIT_CONFIG_VALUE_400", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "git_dir", "Git_Index_File"].map(name => [name, "foreign"]));
    const parent = { ...local, ...auth };
    expect(managedGitEnvironment(parent)).toEqual(auth);
    expect(parent).toEqual({ ...local, ...auth });
  });
});

describe("managed copy", () => {
  it.each(contaminationCases)("isolates real clone, ensure and refresh Git from %s contamination", async kind => {
    const { root, origin, home } = await upstream();
    const { foreign, foreignOrigin } = await foreignRepository(root);
    const before = await snapshot(foreign);
    const originBefore = await snapshot(foreignOrigin);
    const managed = managedRoot(home);
    const cloneEnv = contamination(kind, home, foreign, foreignOrigin);
    expect(managedChild(home, cloneEnv, "ensure", origin)).toContain("downloaded");
    expect(git(managed, "rev-parse", "HEAD")).toBe(git(origin, "rev-parse", "HEAD"));
    expect(await workingTree(managed)).toEqual(await workingTree(origin));
    expect(await snapshot(foreign)).toEqual(before);

    const env = contamination(kind, managed, foreign, foreignOrigin);
    await publish(origin, "name: change-delivery\nversion two\n");
    expect(managedChild(home, env, "ensure", origin)).toContain("updated");
    expect(git(managed, "rev-parse", "HEAD")).toBe(git(origin, "rev-parse", "HEAD"));
    expect(await workingTree(managed)).toEqual(await workingTree(origin));
    expect(await snapshot(foreign)).toEqual(before);

    await publish(origin, "name: change-delivery\nversion three\n");
    expect(managedChild(home, env, "refresh")).toContain("shared workflow updated to");
    expect(git(managed, "rev-parse", "HEAD")).toBe(git(origin, "rev-parse", "HEAD"));
    expect(await workingTree(managed)).toEqual(await workingTree(origin));
    expect(await snapshot(foreign)).toEqual(before);
    expect(await snapshot(foreignOrigin)).toEqual(originBefore);
  }, 30_000);

  it.each(["foreign gitfile", "foreign metadata link", "foreign worktree", "foreign common dir", "missing metadata"])(
    "refuses ensure and refresh without fetching/resetting when identity has %s", async kind => {
      const { root, origin, home } = await upstream();
      const { foreign } = await foreignRepository(root);
      await ensureManagedCopy({ home, url: origin });
      const managed = managedRoot(home);
      const metadata = join(managed, ".git");
      const saved = join(root, "managed-metadata");
      if (["foreign gitfile", "foreign metadata link", "missing metadata"].includes(kind)) {
        await rename(metadata, saved);
        if (kind === "foreign gitfile") {
          await writeFile(metadata, `gitdir: ${join(foreign, ".git").replaceAll("\\", "/")}\n`);
          // This is the dangerous false-positive: the worktree looks right but the metadata is foreign.
          expect(resolve(git(managed, "rev-parse", "--show-toplevel").trim())).toBe(resolve(managed));
          expect(resolve(git(managed, "rev-parse", "--absolute-git-dir").trim())).toBe(resolve(foreign, ".git"));
        } else if (kind === "foreign metadata link") await symlink(join(foreign, ".git"), metadata, "junction");
      } else if (kind === "foreign worktree") git(managed, "config", "core.worktree", foreign);
      else await writeFile(join(metadata, "commondir"), join(foreign, ".git").replaceAll("\\", "/") + "\n");

      const before = await workingTree(managed, "", true);
      const foreignBefore = await workingTree(foreign, "", true);
      const savedBefore = existsSync(saved) ? await workingTree(saved, "", true) : null;
      const trace = join(root, "git-trace.log");
      expect(() => managedChild(home, { GIT_TRACE: trace }, "ensure", origin)).toThrow();
      expect(managedChild(home, { GIT_TRACE: trace }, "refresh")).toContain("shared workflow not updated:");
      const commands = await readFile(trace, "utf8").catch(() => "");
      expect(commands).not.toMatch(/built-in: git (?:fetch|reset)\b/);
      expect(await workingTree(managed, "", true)).toEqual(before);
      expect(await workingTree(foreign, "", true)).toEqual(foreignBefore);
      if (savedBefore) expect(await workingTree(saved, "", true)).toEqual(savedBefore);
    }, 30_000,
  );

  it("rechecks identity after fetch and refuses a newly redirected worktree before reset", async () => {
    const { root, origin, home } = await upstream();
    const { foreign } = await foreignRepository(root);
    await ensureManagedCopy({ home, url: origin });
    const managed = managedRoot(home);
    const before = await snapshot(managed);
    const foreignBefore = await snapshot(foreign);
    await publish(origin, "name: change-delivery\nnew upstream\n");
    const calls: string[][] = [];
    const realGit = async (cwd: string, args: string[]) => {
      calls.push(args);
      const result = git(cwd, ...args);
      if (args[0] === "fetch") git(managed, "config", "core.worktree", foreign);
      return result;
    };
    await expect(ensureManagedCopy({ home, url: origin, git: realGit })).rejects.toThrow("identity mismatch");
    expect(calls.filter(args => args[0] === "fetch")).toHaveLength(1);
    expect(calls.filter(args => args[0] === "rev-parse")).toHaveLength(2);
    expect(calls.some(args => args[0] === "reset")).toBe(false);
    git(managed, "config", "--unset", "core.worktree");
    const after = await snapshot(managed);
    expect(after.head).toBe(before.head);
    expect(after.branch).toBe(before.branch);
    expect(after.index).toBe(before.index);
    expect(after.files).toEqual(before.files);
    expect(await snapshot(foreign)).toEqual(foreignBefore);
  });

  it("accepts canonical managed paths through a home directory alias", async () => {
    const { root, origin, home } = await upstream();
    await ensureManagedCopy({ home, url: origin });
    const alias = join(root, "home-alias");
    await symlink(home, alias, "junction");
    await publish(origin, "name: change-delivery\nupdated through alias\n");
    expect(await ensureManagedCopy({ home: alias, url: origin })).toContain("updated");
    expect(git(managedRoot(home), "rev-parse", "HEAD")).toBe(git(origin, "rev-parse", "HEAD"));
  });

  it("isolates template download and the environment passed to an older delivery CLI", async () => {
    const { root, origin, home } = await upstream();
    const { foreign, foreignOrigin } = await foreignRepository(root);
    const foreignBefore = await snapshot(foreign);
    await mkdir(join(origin, "bin"));
    await writeFile(join(origin, "bin", "delivery.mjs"), `import { writeFileSync } from 'node:fs';
      writeFileSync(process.env.DELIVERY_ENV_RECORD, JSON.stringify({ env: process.env, args: process.argv.slice(2) }));`);
    git(origin, "add", "-A");
    git(origin, "commit", "--quiet", "-m", "old CLI environment recorder");
    // Normal per-user transport configuration is retained, but file-only transport prevents any network fallback.
    await writeFile(join(home, ".gitconfig"), `[url "${origin.replaceAll("\\", "/")}"]\n insteadOf = ${SOURCE_URL}\n`);
    const record = join(root, "delivery-env.json");
    const auth = { GIT_SSH_COMMAND: "ssh -i test-key", SSH_AUTH_SOCK: "fixture-agent", GIT_ASKPASS: "fixture-askpass" };
    const env = { ...process.env, HOME: home, USERPROFILE: home, CI: "", WORKFLOW_BOOTSTRAP_SKIP: "",
      ...contamination("combined", home, foreign, foreignOrigin), GIT_CONFIG_GLOBAL: join(foreign, ".git", "config"),
      ...auth, DELIVERY_ENV_RECORD: record, GIT_ALLOW_PROTOCOL: "file" };
    const result = spawnSync(process.execPath, [resolve("templates/workflow-bootstrap.mjs")], {
      cwd: foreign, env, encoding: "utf8", timeout: 30_000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout + result.stderr).toBe("");
    const child = JSON.parse(await readFile(record, "utf8"));
    expect(child.args).toEqual(["bootstrap"]);
    expect(child.env).toEqual(managedGitEnvironment(env));
    expect(git(managedRoot(home), "rev-parse", "HEAD")).toBe(git(origin, "rev-parse", "HEAD"));
    expect(await workingTree(managedRoot(home))).toEqual(await workingTree(origin));
    expect(await snapshot(foreign)).toEqual(foreignBefore);
  }, 30_000);

  it.each(["absolute Git dir", "relative Git dir"])(
    "updates only the disposable managed checkout through a real pre-push/bootstrap with %s", async kind => {
      const { root, origin, home } = await upstream();
      const { foreign, foreignOrigin } = await foreignRepository(root);
      // Carry real CLI/bootstrap/update code in the disposable managed origin, not a mock Git implementation.
      for (const folder of ["bin", "scripts"]) await cp(resolve(folder), join(origin, folder), { recursive: true });
      await cp(resolve("package.json"), join(origin, "package.json"));
      await writeFile(join(origin, ".gitignore"), ".generated/\nsettings.local.json\n");
      git(origin, "add", "-A");
      git(origin, "commit", "--quiet", "-m", "real managed CLI");
      await ensureManagedCopy({ home, url: origin });
      const managed = managedRoot(home);
      // Seed a valid generated cache without invoking npx or accessing the network.
      await ensureOpenspecSkills({ root: managed, generate: async (directory: string) => {
        const skill = join(directory, ".agents", "skills", "openspec-explore");
        await mkdir(skill, { recursive: true });
        await writeFile(join(skill, "SKILL.md"), "fixture generated skill\n");
      } });
      const stamp = join(managed, ".git", "FETCH_HEAD");
      const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
      await writeFile(stamp, "");
      await utimes(stamp, old, old);
      await publish(origin, "name: change-delivery\nnew upstream from pre-push\n");

      const template = join(foreign, "tools", "workflow-bootstrap.mjs");
      await mkdir(join(foreign, "tools"));
      await cp(resolve("templates/workflow-bootstrap.mjs"), template);
      const hooks = join(foreign, ".git", "hooks");
      git(foreign, "config", "core.hooksPath", hooks.replaceAll("\\", "/"));
      const quote = (text: string) => `'${text.replaceAll("\\", "/").replaceAll("'", "'\\''")}'`;
      const env = { ...contamination("combined", foreign, foreign, foreignOrigin),
        GIT_DIR: kind === "relative Git dir" ? ".git" : join(foreign, ".git") };
      const hook = join(hooks, "pre-push");
      await writeFile(hook, `#!/bin/sh\n${Object.entries(env).map(([key, value]) => `export ${key}=${quote(value!)}`).join("\n")}\n${quote(process.execPath)} ${quote(template)}\n`);
      await chmod(hook, 0o755);
      // Avoid npm link touching machine-global state: the real bootstrap finds this fixture command on PATH.
      const bin = join(root, "path-bin");
      await mkdir(bin);
      await writeFile(join(bin, "delivery"), "");
      await writeFile(join(bin, "delivery.cmd"), "");
      const receiver = join(root, "push-receiver.git");
      git(root, "init", "--bare", "--quiet", receiver);
      const before = await snapshot(foreign);
      const originBefore = await snapshot(foreignOrigin);
      const result = spawnSync("git", ["push", receiver, "HEAD:refs/heads/hook-proof"], {
        cwd: foreign, encoding: "utf8", timeout: 60_000,
        env: { ...process.env, HOME: home, USERPROFILE: home, CI: "", WORKFLOW_BOOTSTRAP_SKIP: "",
          PATH: [bin, process.env.PATH].join(delimiter), GIT_ALLOW_PROTOCOL: "file", GIT_OPTIONAL_LOCKS: "0" },
      });
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).toContain("shared workflow updated to");
      expect(result.stderr).not.toContain("shared workflow not updated:");
      expect(git(managed, "rev-parse", "HEAD")).toBe(git(origin, "rev-parse", "HEAD"));
      expect(git(managed, "ls-files", "--stage")).toBe(git(origin, "ls-files", "--stage"));
      expect(git(managed, "status", "--porcelain=v1", "--untracked-files=all")).toBe("");
      expect((await stat(stamp)).mtimeMs).toBeGreaterThan(old.getTime());
      expect(await snapshot(foreign)).toEqual(before);
      expect(await snapshot(foreignOrigin)).toEqual(originBefore);
      expect(git(receiver, "rev-parse", "refs/heads/hook-proof")).toBe(before.head);
      expect(await readFile(join(home, ".claude", "settings.json"), "utf8")).toContain("PreToolUse");
    }, 60_000,
  );

  it("downloads once, then fast-forwards, and the linked skill follows", async () => {
    const { origin, home } = await upstream();
    const linked: string[] = [];
    const lines = await installEverything({ home, link: async (root: string) => { linked.push(root); return "linked the delivery command"; }, ...{ url: origin } });
    expect(lines[0]).toContain("downloaded");
    expect(linked).toEqual([managedRoot(home)]);
    const skill = join(home, ".claude", "skills", "change-delivery", "SKILL.md");
    expect(await readFile(skill, "utf8")).toContain("version one");

    await publish(origin, "name: change-delivery\nversion two\n");
    expect(await ensureManagedCopy({ home, url: origin })).toContain("updated");
    expect(await readFile(skill, "utf8")).toContain("version two");
  });

  it("moves a machine off the earlier location and turns Claude Code attribution off once", async () => {
    const { origin, home } = await upstream();
    await mkdir(join(legacyRoot(home), "skills"), { recursive: true });
    await mkdir(join(home, ".claude"), { recursive: true });
    await writeFile(join(home, ".claude", "settings.json"), JSON.stringify({ theme: "dark", attribution: { other: 1 } }));
    const lines = await installEverything({ home, url: origin, link: async () => "linked the delivery command" });
    expect(managedRoot(home)).toBe(join(home, ".workflow"));
    expect(existsSync(legacyRoot(home))).toBe(false);
    expect(lines.at(-1)).toContain("removed the earlier copy");
    expect(JSON.parse(await readFile(join(home, ".claude", "settings.json"), "utf8")))
      .toEqual({ theme: "dark", attribution: { other: 1, commit: "", pr: "" }, includeCoAuthoredBy: false,
        hooks: { PreToolUse: [{ matcher: "Bash|PowerShell", hooks: [{ type: "command", command: "delivery guard" }] }] } });
    expect(lines).toContainEqual(expect.stringContaining("registered the worktree guard as a Claude Code hook"));
    expect(await disableClaudeAttribution({ home })).toContain("already off");
    await writeFile(join(home, ".claude", "settings.json"), "{ not json");
    expect(await disableClaudeAttribution({ home })).toContain("not valid JSON");
  });

  it("refreshes the managed copy at most hourly and never touches another checkout", async () => {
    const { origin, home } = await upstream();
    await ensureManagedCopy({ home, url: origin });
    const root = managedRoot(home);
    const stamp = join(root, ".git", "FETCH_HEAD");
    await publish(origin, "name: change-delivery\nversion two\n");

    expect(await refreshManagedCopy({ home, root: origin })).toBeNull();
    await writeFile(stamp, "");
    expect(await refreshManagedCopy({ home, root })).toBeNull();
    expect(await readFile(join(root, "skills", "change-delivery", "SKILL.md"), "utf8")).toContain("version one");

    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await utimes(stamp, old, old);
    expect(await refreshManagedCopy({ home, root })).toMatch(/^shared workflow updated to [0-9a-f]{7}$/);
    expect(await readFile(join(root, "skills", "change-delivery", "SKILL.md"), "utf8")).toContain("version two");
    expect(await refreshManagedCopy({ home, root, force: true })).toBe("already up to date");
  });

  it("installs the new pinned OpenSpec when the hourly refresh moves the pin, and keeps the old one when the download fails", async () => {
    const { origin, home } = await upstream();
    const name = "@fission-ai/openspec";
    const pin = async (version: string) => {
      await writeFile(join(origin, "package.json"), JSON.stringify({ dependencies: { [name]: version } }));
      await writeFile(join(origin, "package-lock.json"), "{}");
      git(origin, "add", "-A");
      git(origin, "commit", "--quiet", "-m", `pin ${version}`);
    };
    await pin("2.4.1");
    await ensureManagedCopy({ home, url: origin });
    const root = managedRoot(home);
    const stamp = join(root, ".git", "FETCH_HEAD");
    const fake = (version: string) => async (_command: string, _args: string[], options: { cwd: string }) => {
      const target = join(options.cwd, "node_modules", name);
      await mkdir(target, { recursive: true });
      await writeFile(join(target, "package.json"), JSON.stringify({ name, version }));
    };
    const installed = async () => JSON.parse(await readFile(join(root, "node_modules", name, "package.json"), "utf8")).version;
    const refresh = (run: unknown) => refreshManagedCopy({ home, root, refreshSkills: async () => [],
      installOpenspec: ({ root: at }: { root: string }) => installPinned({ root: at, run: run as never }) });
    const expire = async () => { await writeFile(stamp, ""); const old = new Date(Date.now() - 2 * 60 * 60 * 1000); await utimes(stamp, old, old); };

    await expire();
    expect(await refresh(fake("2.4.1"))).toContain("installed pinned OpenSpec 2.4.1");
    expect(await installed()).toBe("2.4.1");

    await pin("2.4.2");
    await expire();
    expect(await refresh(async () => { throw new Error("offline"); })).toContain("pinned OpenSpec not installed: offline; keeping 2.4.1");
    expect(await installed()).toBe("2.4.1");

    await expire();
    expect(await refresh(fake("2.4.2"))).toContain("installed pinned OpenSpec 2.4.2");
    expect(await installed()).toBe("2.4.2");
  });

  it("refreshes generated skill guidance on an explicit update even when the checkout head is unchanged", async () => {
    const { origin, home } = await upstream();
    await ensureManagedCopy({ home, url: origin });
    const root = managedRoot(home);
    const calls: unknown[] = [];
    const note = await refreshManagedCopy({ home, root, force: true, refreshSkills: async (options: unknown) => {
      calls.push(options); return ["generated pinned OpenSpec skills with current delivery guidance"];
    } });
    expect(calls).toEqual([{ home, root }]);
    expect(note).toBe("already up to date\ngenerated pinned OpenSpec skills with current delivery guidance");
  });

  it("reports a failed refresh in one line without throwing", async () => {
    const { origin, home } = await upstream();
    await ensureManagedCopy({ home, url: origin });
    await rm(origin, { recursive: true, force: true });
    const note = await refreshManagedCopy({ home, root: managedRoot(home), force: true });
    expect(note).toMatch(/^shared workflow not updated: /);
    expect(existsSync(managedRoot(home))).toBe(true);
  });
});
