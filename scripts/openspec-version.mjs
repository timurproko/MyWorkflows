import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE = "@fission-ai/openspec";
const MANIFEST = resolve(dirname(fileURLToPath(import.meta.url)), "..", "package.json");

/** The one OpenSpec version every repository and the delivery bot use: the exact version this repository pins. */
export async function openspecVersion(manifest = MANIFEST) {
  const version = JSON.parse(await readFile(manifest, "utf8")).dependencies?.[PACKAGE];
  if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) throw new Error(`${PACKAGE} must be pinned to an exact version in package.json`);
  return version;
}

/** One bounded, read-only PATH probe. Never install, update, or use the global tool to validate. */
export async function globalOpenspecWarning({ run = spawnSync, platform = process.platform } = {}) {
  const pinned = await openspecVersion();
  try {
    // A static cmd payload supports npm's Windows .cmd shim without Node's shell-args warning.
    const result = platform === "win32"
      ? probe(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", "openspec --version"])
      : probe("openspec", ["--version"]);
    function probe(command, args) { return run(command, args, { encoding: "utf8", shell: false,
      timeout: 1500, maxBuffer: 4096, windowsHide: true,
      env: { ...process.env, NO_COLOR: "1", OPENSPEC_TELEMETRY: "0" } }); }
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
