// Guards the recorder: it wraps a real `node --test` with NODE_V8_COVERAGE, writes per-test-file source footprints,
// merges them into ci-footprints.json, and writes failed-tests.json for the failing test files.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mergeFootprints } from "../scripts/ci-record.mjs";

const recorder = resolve("scripts/ci-record.mjs");
let root: string;

const write = (rel: string, text: string) => {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const run = (args: string[]) => spawnSync(process.execPath, [recorder, ...args], { cwd: root, encoding: "utf8" });

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "ci-record-"));
  write("package.json", '{"type":"module"}');
  write("src/math.js", "export const add = (a, b) => a + b;\n");
  write("src/text.js", "export const shout = (s) => s.toUpperCase();\n");
  write("src/unused.js", "export const never = 1;\n");
  write("test/math.test.js", 'import test from "node:test"; import assert from "node:assert"; import { add } from "../src/math.js";\ntest("adds", () => assert.equal(add(1, 2), 3));\n');
  // A helper process loads a source file but is not a test: its coverage dump must not become a footprint entry.
  write("test/helper.test.js", 'import test from "node:test"; import { execFileSync } from "node:child_process";\ntest("spawns a helper", () => { execFileSync(process.execPath, ["--input-type=module", "-e", "import(\'./src/unused.js\')"], { stdio: "ignore" }); });\n');
  write("test/text.test.js", 'import test from "node:test"; import assert from "node:assert"; import { shout } from "../src/text.js";\ntest("shouts", () => assert.equal(shout("a"), "B"));\n');
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("ci-record", () => {
  it("writes per-test-file footprints and the failing test file", () => {
    const result = run(["run", "--footprints", "part.json", "--failed", "failed-tests.json", "--", "--test", "test/math.test.js", "test/text.test.js", "test/helper.test.js"]);
    expect(result.status).toBe(1);
    const part = JSON.parse(readFileSync(join(root, "part.json"), "utf8"));
    expect(part.tests["test/math.test.js"]).toEqual(["src/math.js", "test/math.test.js"]);
    expect(part.tests["test/text.test.js"]).toEqual(["src/text.js", "test/text.test.js"]);
    expect(Object.keys(part.tests).sort()).toEqual(["test/helper.test.js", "test/math.test.js", "test/text.test.js"]);
    expect(part.tests["test/helper.test.js"]).toEqual(["test/helper.test.js"]);
    const failed = JSON.parse(readFileSync(join(root, "failed-tests.json"), "utf8"));
    expect(failed.files).toEqual(["test/text.test.js"]);
    // Source: the flaky-test triage lists the failed test by name, and the file's other tests stay out.
    expect(failed.tests).toEqual([{ file: "test/text.test.js", name: "shouts" }]);
  });

  it("keeps the exit code zero and an empty failure list when every test passes", () => {
    const result = run(["run", "--failed", "ok.json", "--", "--test", "test/math.test.js"]);
    expect(result.status).toBe(0);
    expect(JSON.parse(readFileSync(join(root, "ok.json"), "utf8")).files).toEqual([]);
  });

  it("runs the repository's test runner command and still writes failed-tests.json", () => {
    // The runner stands in for a repository wrapper such as tools/test-runner/run.mjs: it adds --test itself and
    // forwards every argument it was given, the reporter flags included.
    write("runner.mjs", 'import { spawnSync } from "node:child_process";\nconst r = spawnSync(process.execPath, ["--test", ...process.argv.slice(2)], { stdio: "inherit" });\nprocess.exit(r.status ?? 1);\n');
    const result = run(["run", "--runner", "node runner.mjs", "--failed", "runner.json", "--", "test/math.test.js", "test/text.test.js"]);
    expect(result.status).toBe(1);
    expect(JSON.parse(readFileSync(join(root, "runner.json"), "utf8")).files).toEqual(["test/text.test.js"]);
  });

  it("ends the tests at the job's test_minutes and records the files that failed, stalled or never started", async () => {
    // Node runs the files in name order, one at a time here. The stalled file's own child must end too: on Windows nothing
    // else ends it, and it could hold the job's output.
    write("test/u-stall.test.js", 'import test from "node:test"; import { spawn } from "node:child_process"; import { writeFileSync } from "node:fs";\ntest("waits forever", () => { writeFileSync("stall.pid", String(spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }).pid)); return new Promise(() => setInterval(() => {}, 1000)); });\n');
    write("test/v-queued.test.js", 'import test from "node:test";\ntest("never starts", () => {});\n');
    write(".delivery/ci.json", JSON.stringify({ jobs: { cp: { test_minutes: 0.1 } } }));
    const started = Date.now();
    const result = spawnSync(process.execPath, [recorder, "run", "--config", ".delivery/ci.json", "--job", "cp", "--failed", "stopped.json",
      "--", "--test", "--test-concurrency=1", "test/text.test.js", "test/u-stall.test.js", "test/v-queued.test.js"],
    { cwd: root, encoding: "utf8", timeout: 60_000, env: { ...process.env, CI_JOB: "cp", CI_GROUP: "2" } });
    expect(result.status, result.stderr).toBe(1);
    expect(Date.now() - started).toBeLessThan(30_000);
    expect(result.stdout).toContain("::error title=Test time budget::The tests ran past their 0.1-minute budget");
    expect(result.stdout).toContain("Still running: test/u-stall.test.js. Not started: 1.");
    expect(JSON.parse(readFileSync(join(root, "stopped.json"), "utf8"))).toEqual({
      version: 1, job: "cp", group: "2", files: ["test/text.test.js", "test/u-stall.test.js", "test/v-queued.test.js"],
      tests: [{ file: "test/text.test.js", name: "shouts" }],
      stopped: { minutes: 0.1, running: ["test/u-stall.test.js"], not_run: ["test/v-queued.test.js"] },
    });
    const pid = Number(readFileSync(join(root, "stall.pid"), "utf8"));
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 5_000 });
  });

  it("adds the modules a browser test's page was served", () => {
    write("served.json", JSON.stringify({ "test/math.test.js": ["ui/app.js", "ui/lib/math-view.js"] }));
    run(["run", "--footprints", "browser.json", "--browser-modules", "served.json", "--failed", "b.json", "--", "--test", "test/math.test.js"]);
    const tests = JSON.parse(readFileSync(join(root, "browser.json"), "utf8")).tests;
    expect(tests["test/math.test.js"]).toEqual(["src/math.js", "test/math.test.js", "ui/app.js", "ui/lib/math-view.js"]);
  });

  it("merges partial maps from several jobs into ci-footprints.json", () => {
    const merged = mergeFootprints([
      { tests: { "test/a.test.js": ["src/a.js"] } },
      { tests: { "test/b.test.js": ["src/b.js"], "test/a.test.js": ["src/shared.js"] } },
    ], { commit: "abc", generated: "2026-12-23T01:17:00Z" });
    expect(merged).toEqual({
      version: 1, commit: "abc", generated: "2026-12-23T01:17:00Z",
      tests: { "test/a.test.js": ["src/a.js", "src/shared.js"], "test/b.test.js": ["src/b.js"] },
    });
  });

  it("merges through the command line", () => {
    write("p1.json", JSON.stringify({ tests: { "test/a.test.js": ["src/a.js"] } }));
    write("p2.json", JSON.stringify({ tests: { "test/b.test.js": ["src/b.js"] } }));
    expect(run(["merge", "ci-footprints.json", "p1.json", "p2.json"]).status).toBe(0);
    expect(Object.keys(JSON.parse(readFileSync(join(root, "ci-footprints.json"), "utf8")).tests)).toEqual(["test/a.test.js", "test/b.test.js"]);
  });
});
