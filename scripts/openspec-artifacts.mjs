import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { archiveFailure } from "./openspec-archive-policy.mjs";

// The archive gate already requires these files. Status/strict validation alone do not require metadata or design.
export const PLANNING_ARTIFACTS = Object.freeze([".openspec.yaml", "proposal.md", "design.md", "tasks.md"]);

export function missingDeliveryArtifacts(entries, prefix, { archived = false } = {}) {
  return [...PLANNING_ARTIFACTS, ...(archived ? ["acceptance.md"] : [])]
    .map(name => `${prefix}${name}`).filter(path => !entries.has(path));
}

export function requireDeliveryArtifacts(entries, prefix, options) {
  const missing = missingDeliveryArtifacts(entries, prefix, options);
  if (missing.length) throw archiveFailure("delivery-artifact-missing", missing.join(", "));
}

/** Status (not just archive) can fetch preset repos or read machine-local collections. Check the sandbox first. */
async function requirePlanningWithoutPresets(yaml, root, prefix) {
  for (const [file, key] of [["openspec/config.yaml", "presets"], ["openspec/config.yml", "presets"], [`${prefix}.openspec.yaml`, "preset"]]) {
    const text = await readFile(join(root, file), "utf8").catch(error => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (text === null) continue;
    let value;
    try {
      // Resolve YAML aliases (including merges where enabled) without loading any preset collection.
      value = yaml.parseDocument(text).toJS();
    } catch {
      throw archiveFailure("delivery-schema", `Cannot inspect ${file} for presets. Fix its YAML before retrying delivery.`);
    }
    if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) continue;
    const selected = value[key];
    if (key === "presets" && (selected == null || Array.isArray(selected) && selected.length === 0)) continue;
    throw archiveFailure("delivery-preset", `Remove ${key} from ${file} and use repository-local spec-driven planning for delivery.`);
  }
}

/** Only known absent planning files are waiting on a draft. Schema/home/tool failures are not missing files. */
export async function inspectPlanningArtifacts(tool, root, change, entries) {
  const prefix = `openspec/changes/${change}/`;
  await requirePlanningWithoutPresets(tool.yaml, root, prefix);
  const status = await tool.command(root, ["status", "--change", change, "--json"]);
  if (status.schemaName !== "spec-driven" || status.planningHome?.kind !== "repo"
    || !Array.isArray(status.artifacts) || status.artifacts.length !== 4
    || status.artifacts.some(item => !["done", "skipped", "ready", "blocked"].includes(item.status))
    || ["proposal", "design", "specs", "tasks"].some(id => !status.artifacts.some(item => item.id === id))) {
    throw archiveFailure("delivery-schema", "Delivery requires repository-local spec-driven planning.");
  }
  const missing = missingDeliveryArtifacts(entries, prefix);
  if (status.artifacts.find(item => item.id === "specs").status !== "skipped"
    && ![...entries.keys()].some(path => path.startsWith(`${prefix}specs/`) && path.endsWith("/spec.md"))) {
    missing.push(`${prefix}specs/**/spec.md`);
  }
  if (missing.length) {
    const error = archiveFailure("planning-artifacts-incomplete", missing.join(", "));
    error.missingArtifacts = missing;
    throw error;
  }
  if (status.artifacts.some(item => !["done", "skipped"].includes(item.status))) throw archiveFailure("artifacts-incomplete");
  return status;
}
