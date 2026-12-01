import { spawnSync } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, readFile, realpath, stat } from "node:fs/promises";
import { dirname, posix, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE = "@fission-ai/openspec";
const MANIFEST = resolve(dirname(fileURLToPath(import.meta.url)), "..", "package.json");

/** The one OpenSpec version every repository and the delivery bot use: the exact version this repository pins. */
export async function openspecVersion(manifest = MANIFEST) {
  const version = JSON.parse(await readFile(manifest, "utf8")).dependencies?.[PACKAGE];
  if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) throw new Error(`${PACKAGE} must be pinned to an exact version in package.json`);
  return version;
}

/** Resolve only explicit absolute PATH entries, never cwd or a repository-owned executable/shim. */
export async function resolveGlobalOpenspec({ platform = process.platform, cwd = process.cwd(), env = process.env } = {}) {
  const paths = platform === "win32" ? win32 : posix;
  const separator = platform === "win32" ? ";" : ":";
  const current = [paths.resolve(cwd), await realpath(cwd)];
  const within = (root, path) => {
    const relative = paths.relative(platform === "win32" ? root.toLowerCase() : root, platform === "win32" ? path.toLowerCase() : path);
    return !relative || relative !== ".." && !relative.startsWith(`..${paths.sep}`) && !paths.isAbsolute(relative);
  };
  const absolute = path => paths.isAbsolute(path) && (platform !== "win32" || /^(?:[a-z]:[\\/]|\\\\)/i.test(path));
  const repositories = new Map();
  async function inRepository(path) {
    if (!repositories.has(path)) {
      const marker = await lstat(paths.join(path, ".git")).catch(error => { if (error.code === "ENOENT") return null; throw error; });
      const parent = paths.dirname(path);
      repositories.set(path, Boolean(marker) || parent !== path && await inRepository(parent));
    }
    return repositories.get(path);
  }
  async function safePath(path, directory) {
    if (!absolute(path)) return null;
    const lexical = paths.resolve(path);
    if (current.some(root => within(root, lexical))) return null;
    try {
      const resolved = await realpath(lexical);
      if (current.some(root => within(root, resolved))) return null;
      if (await inRepository(directory ? lexical : paths.dirname(lexical))
        || await inRepository(directory ? resolved : paths.dirname(resolved))) return null;
      return resolved;
    } catch { return null; }
  }
  const directories = [];
  for (const raw of (env.PATH ?? env.Path ?? "").split(separator)) {
    const entry = raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
    const directory = await safePath(entry, true);
    if (directory && (await stat(directory)).isDirectory() && !directories.includes(directory)) directories.push(directory);
  }
  // Strip credentials and code-loading environment variables. Shim helpers also get only the safe PATH.
  const probeEnv = { PATH: directories.join(separator), NO_COLOR: "1", CI: "true", OPENSPEC_TELEMETRY: "0" };
  const systemRoot = env.SystemRoot ?? env.SYSTEMROOT ?? env.WINDIR;
  if (platform === "win32" && systemRoot) Object.assign(probeEnv, { SystemRoot: systemRoot, WINDIR: systemRoot });
  for (const directory of directories) {
    for (const suffix of platform === "win32" ? [".exe", ".com", ".cmd", ".bat"] : [""]) {
      const executable = await safePath(paths.join(directory, `openspec${suffix}`), false);
      if (!executable || !(await stat(executable)).isFile()) continue;
      if (platform !== "win32") {
        try { await access(executable, constants.X_OK); } catch { continue; }
      }
      if (platform === "win32" && /\.(?:cmd|bat)$/i.test(executable)) {
        // cmd expands metacharacters even in some quoted contexts; an unsafe shim is simply unprobeable.
        if (/[%!^&|<>"\r\n]/.test(executable) || !systemRoot) continue;
        const interpreter = await safePath(paths.join(systemRoot, "System32", "cmd.exe"), false);
        if (!interpreter) continue;
        return { command: interpreter, args: ["/d", "/s", "/c", `""${executable}" --version"`],
          cwd: paths.dirname(executable), env: probeEnv, windowsVerbatimArguments: true };
      }
      return { command: executable, args: ["--version"], cwd: paths.dirname(executable), env: probeEnv };
    }
  }
  return null;
}

/** One bounded, read-only PATH probe. Never install, update, or use the global tool to validate. */
export async function globalOpenspecWarning({ run = spawnSync, platform = process.platform,
  cwd = process.cwd(), env = process.env, resolveCommand = resolveGlobalOpenspec } = {}) {
  const pinned = await openspecVersion();
  try {
    const probe = await resolveCommand({ platform, cwd, env });
    if (!probe) return null;
    const { command, args, ...options } = probe;
    const result = run(command, args, { ...options, encoding: "utf8", shell: false,
      timeout: 1500, maxBuffer: 4096, windowsHide: true });
    if (result.status !== 0 || result.error) return null;
    const global = String(result.stdout ?? "").trim();
    if (!/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(global) || global === pinned) return null;
    return `delivery: global openspec ${global} differs from pinned ${pinned}; use delivery openspec <args>, not the global command, for validation/status.`;
  } catch { return null; }
}

/** Run the OpenSpec command line at that version in the current folder. Returns its exit status. */
export async function runOpenspec(args, { run = spawnSync } = {}) {
  const version = await openspecVersion();
  const result = run("npx", ["--yes", `${PACKAGE}@${version}`, ...args], { stdio: "inherit", shell: process.platform === "win32" });
  return result.status ?? 1;
}
