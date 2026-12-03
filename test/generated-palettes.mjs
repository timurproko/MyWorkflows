// Run the unmodified full suite against exactly the data a reference PR publishes.
// Isolated source copies avoid racing tests or editing the agent's published palette.
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { labelMetadata } from "../scripts/repository-labels.mjs";
import { reconcileReferenceManifest } from "../scripts/reference-labels.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const bootstrap = JSON.parse(await readFile(join(root, "labels/base.json"), "utf8"));
// Synthetic identities are fixture data only; source bootstrap uses signed created events.
for (const [index, label] of Object.values(bootstrap.labels).entries()) label.reference ??= {
  id: 900000 + index, nodeId: `GENERATED_${index}`, ...labelMetadata(label),
};
const live = Object.values(bootstrap.labels).map(label => ({ ...labelMetadata(label), id: label.reference.id, node_id: label.reference.nodeId }));
const snapshot = reconcileReferenceManifest({ manifest: bootstrap, live }).manifest;
const edited = live.map((label, index) => ({ ...label, name: ["Reading", "Accepted", "Integrate", "Revise"][index],
  color: ["123abc", "abc123", "345cde", "234bcd"][index], description: `Reference description ${index}` }));
const renamed = reconcileReferenceManifest({ manifest: snapshot, live: edited }).manifest;
const variants = [["snapshot-refresh", snapshot], ["ui-rename-metadata", renamed]];
// Optional focused runs keep disposable output in a task-owned external folder.
const artifacts = process.env.DELIVERY_PALETTE_OUTPUT ? resolve(process.env.DELIVERY_PALETTE_OUTPUT) : join(root, ".artifacts");
const targeted = process.argv.slice(2);
await mkdir(artifacts, { recursive: true });
let failed = false;
for (const [name, manifest] of variants) {
  const copy = await mkdtemp(join(artifacts, `palette-${name}-`));
  for (const entry of await readdir(root)) {
    if (![".git", ".artifacts", "node_modules"].includes(entry)) await cp(join(root, entry), join(copy, entry), { recursive: true });
  }
  await symlink(join(root, "node_modules"), join(copy, "node_modules"), "junction");
  await writeFile(join(copy, "labels/base.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  try {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, [join(root, "node_modules/vitest/vitest.mjs"), "run", ...targeted],
      { cwd: copy, timeout: 180_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
    await writeFile(join(artifacts, `palette-${name}.log`), stdout + stderr);
    console.log(`Generated ${name}: ${targeted.length ? "targeted tests" : "full suite"} passed without guidance, fixture or test edits.`);
  } catch (error) {
    await writeFile(join(artifacts, `palette-${name}.log`), (error.stdout ?? "") + (error.stderr ?? ""));
    console.error(`Generated ${name}: tests failed; see ${join(artifacts, `palette-${name}.log`)}`);
    failed = true;
  }
}
if (failed) process.exitCode = 1;
