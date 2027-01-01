import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { expect, it } from "vitest";

const recorder = resolve("scripts/ci-record.mjs");

// A failed-only CI rerun must select the files that ran, even when a shared cleanup hook fails or a worker exits early.
it("records a crash and each owning test file from one concurrent run", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "ci-failed-reporter-"));
  try {
    writeFileSync(join(root, "browser-fixture.mjs"), `
      import { after } from "node:test";
      after(() => { throw new Error("browser did not exit after it was ended"); });
    `);
    writeFileSync(join(root, "a-browser-crash.test.mjs"), "process.exit(17);\n");
    writeFileSync(join(root, "b-navigation.test.mjs"), `
      import "./browser-fixture.mjs";
      import { test } from "node:test";
      test("opens the dashboard", () => {});
    `);
    writeFileSync(join(root, "c-settings.test.mjs"), `
      import "./browser-fixture.mjs";
      import { test } from "node:test";
      test("opens settings", () => {});
    `);
    writeFileSync(join(root, "d-session.test.mjs"), `
      import { test } from "node:test";
      import { equal } from "node:assert/strict";
      test("rejects an expired session", () => equal(200, 401));
    `);

    const result = spawnSync(process.execPath, [recorder, "run", "--", "--test", "--test-concurrency=2",
      "a-browser-crash.test.mjs", "b-navigation.test.mjs", "c-settings.test.mjs", "d-session.test.mjs",
    ], { cwd: root, encoding: "utf8" });

    expect(result.status, result.stderr).toBe(1);
    const failed = JSON.parse(readFileSync(join(root, "failed-tests.json"), "utf8"));
    expect(failed.files).toEqual([
      "a-browser-crash.test.mjs", "b-navigation.test.mjs", "c-settings.test.mjs", "d-session.test.mjs",
    ]);
    expect(failed.tests.map(({ file, name }: { file: string; name: string }) => ({ file, name: basename(name) }))).toEqual([
      { file: "a-browser-crash.test.mjs", name: "a-browser-crash.test.mjs" },
      { file: "b-navigation.test.mjs", name: "browser-fixture.mjs" },
      { file: "c-settings.test.mjs", name: "browser-fixture.mjs" },
      { file: "d-session.test.mjs", name: "rejects an expired session" },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
