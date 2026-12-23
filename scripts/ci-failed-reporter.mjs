// A node:test reporter that writes the failing test files to its destination as failed-tests.json:
//   node --test --test-reporter=spec --test-reporter-destination=stdout \
//        --test-reporter=./ci-failed-reporter.mjs --test-reporter-destination=failed-tests.json
// Paths are made repository-relative so the planner can match them against its globs.
import { relative } from "node:path";
import { fileURLToPath } from "node:url";

export function failedTestsDocument(files, { cwd = process.cwd(), job = null, group = null } = {}) {
  const rel = [...new Set(files.map((f) => relative(cwd, f.startsWith("file:") ? fileURLToPath(f) : f).split("\\").join("/")))].sort();
  return `${JSON.stringify({ version: 1, job, group, files: rel }, null, 2)}\n`;
}

export default async function* failedReporter(source) {
  const failed = new Set();
  for await (const event of source) {
    if (event.type === "test:fail" && event.data.file) failed.add(event.data.file);
  }
  yield failedTestsDocument([...failed], { job: process.env.CI_JOB ?? null, group: process.env.CI_GROUP ?? null });
}
