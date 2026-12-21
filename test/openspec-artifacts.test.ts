import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parseDocument } from "yaml";
import { inspectPlanningArtifacts, missingDeliveryArtifacts, requireDeliveryArtifacts } from "../scripts/openspec-artifacts.mjs";
import { deliveryStatus, deliverySummary } from "../scripts/delivery-status.mjs";
import { reportResult } from "../scripts/publish-openspec-finalization.mjs";

const prefix = "openspec/changes/example/";
const files = () => new Map([".openspec.yaml", "proposal.md", "design.md", "tasks.md", "specs/example/spec.md"].map(name => [prefix + name, Buffer.from("fixture")]));
const status = () => ({ schemaName: "spec-driven", planningHome: { kind: "repo" }, artifacts: ["proposal", "design", "specs", "tasks"].map(id => ({ id, status: "done" })) });

describe("delivery planning artifact contract", () => {
  it("keeps metadata and design mandatory independently of upstream status", async () => {
    const entries = files(); entries.delete(prefix + ".openspec.yaml"); entries.delete(prefix + "design.md");
    const missing = [prefix + ".openspec.yaml", prefix + "design.md"];
    await expect(inspectPlanningArtifacts({ command: async () => status() }, "fixture", "example", entries))
      .rejects.toMatchObject({ archiveCode: "planning-artifacts-incomplete", missingArtifacts: missing });
    expect(missingDeliveryArtifacts(entries, prefix)).toEqual(missing);
    expect(() => requireDeliveryArtifacts(entries, prefix)).toThrow("delivery-artifact-missing");
  });

  it.each([null, "store", "custom"])("does not classify unsupported planning identity %s as absent files", async identity => {
    const value = status();
    if (identity === "custom") value.schemaName = "custom";
    else value.planningHome = { kind: identity } as any;
    await expect(inspectPlanningArtifacts({ command: async () => value }, "fixture", "example", new Map()))
      .rejects.toMatchObject({ archiveCode: "delivery-schema" });
  });

  it.each(["extra", "duplicate", "unknown-status"])("does not mask %s status evidence as missing-file waiting", async mode => {
    const value = status();
    if (mode === "extra") value.artifacts.push({ id: "unknown", status: "ready" });
    if (mode === "duplicate") value.artifacts[0]!.id = "design";
    if (mode === "unknown-status") value.artifacts[0]!.status = "unknown";
    await expect(inspectPlanningArtifacts({ command: async () => value }, "fixture", "example", new Map()))
      .rejects.toMatchObject({ archiveCode: "delivery-schema" });
  });

  it.each([
    ["openspec/config.yaml", "presets: [{path: ../outside, use: [shared]}]\n"],
    ["openspec/config.yml", "%YAML 1.1\n---\nsettings: &defaults\n  presets: [{path: ../outside, use: [shared]}]\n<<: *defaults\n"],
    [prefix + ".openspec.yaml", "schema: spec-driven\npreset: shared\n"],
  ])("rejects presets in %s before running the upstream CLI", async (file, yaml) => {
    const root = await mkdtemp(join(tmpdir(), "delivery-planning-scope-"));
    try {
      await mkdir(dirname(join(root, file)), { recursive: true });
      await writeFile(join(root, file), yaml);
      const command = vi.fn(async () => status());
      await expect(inspectPlanningArtifacts({ command, yaml: { parseDocument } }, root, "example", files()))
        .rejects.toMatchObject({ archiveCode: "delivery-preset", archiveDetail: expect.stringContaining(file) });
      expect(command).not.toHaveBeenCalled();
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("honors only the tool's explicit skipped specs status", async () => {
    const entries = files(); entries.delete(prefix + "specs/example/spec.md");
    const value = status(); value.artifacts.find(item => item.id === "specs")!.status = "skipped";
    await expect(inspectPlanningArtifacts({ command: async () => value }, "fixture", "example", entries)).resolves.toBe(value);
    await expect(inspectPlanningArtifacts({ command: async () => status() }, "fixture", "example", entries))
      .rejects.toMatchObject({ missingArtifacts: [prefix + "specs/**/spec.md"] });
  });

  it("emits a safe draft notice only for structured absent planning files", () => {
    const result = { disposition: "blocked", reason: "draft-artifacts-incomplete", missingArtifacts: [prefix + "design.md"] };
    const lines: string[] = [];
    expect(reportResult(result, line => lines.push(line))).toBe(0);
    expect(deliverySummary(7, result)).toBe(`- PR #7: PR stays draft: planning files are still missing: ${prefix}design.md. Complete and stage the plan, then run delivery check-body. No promotion or writes.`);
    expect(lines.join("\n")).not.toContain("::error");
    for (const invalid of [[], ["../design.md"], ["unknown"], null]) {
      expect(deliveryStatus({ ...result, missingArtifacts: invalid }).exitCode).toBe(1);
    }
    expect(deliveryStatus({ ...result, disposition: "failed" }).exitCode).toBe(1);
    expect(deliveryStatus({ ...result, reason: "planning-artifacts-incomplete" }).exitCode).toBe(1);
    expect(deliveryStatus({ ...result, reason: "draft-new-reason" }).exitCode).toBe(1);
    expect(deliveryStatus({ ...result, missingArtifacts: [prefix + "design.md", "openspec/changes/other/tasks.md"] }).exitCode).toBe(1);
  });
});
