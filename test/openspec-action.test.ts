import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { parse } from "yaml";
import { openspecVersion } from "../scripts/openspec-version.mjs";

it("runs the shared action's pinned default flags with valid and invalid local lifecycle config", async () => {
  const action = parse(await readFile("actions/openspec/action.yml", "utf8"));
  expect(action.inputs.args.default).toBe("validate --all --strict --no-interactive");
  const args = action.inputs.args.default.split(" ");
  const cli = resolve("node_modules/@fission-ai/openspec/bin/openspec.js");
  const root = await mkdtemp(join(tmpdir(), "delivery-action-"));
  const home = join(root, "home");
  const specs = join(root, "openspec", "specs", "example");
  const config = join(root, "openspec", "config.yaml");
  const execute = promisify(execFile);
  // Use the installed package the action would select, without an npm registry dependency in this test.
  const run = (argv: string[]) => execute(process.execPath, [cli, ...argv], { cwd: root, timeout: 15_000, env: {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
    HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, XDG_DATA_HOME: home,
    TMP: home, TEMP: home, TMPDIR: home, CI: "true", NO_COLOR: "1", OPENSPEC_TELEMETRY: "0",
  } });
  try {
    await mkdir(home);
    await mkdir(specs, { recursive: true });
    await writeFile(join(specs, "spec.md"), `# example Specification

## Purpose

Describe the fixture for shared action validation.

## Requirements

### Requirement: Example result
The system SHALL return the expected result.

#### Scenario: An example runs
- **WHEN** an example is evaluated
- **THEN** the expected result is returned
`);
    expect((await run(["--version"])).stdout.trim()).toBe(await openspecVersion());
    await writeFile(config, "schema: spec-driven\nlifecycle: {actions: {}, triggers: []}\n");
    expect((await run(args)).stdout).toMatch(/lifecycle/i);
    await writeFile(config, "schema: spec-driven\nlifecycle: {typo: true}\n");
    await expect(run(args)).rejects.toMatchObject({
      code: 1, stderr: expect.stringContaining("Unknown key(s) in lifecycle: typo"),
    });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 35_000);
