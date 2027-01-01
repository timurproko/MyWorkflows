// A node:test reporter that writes the failing test files to its destination as failed-tests.json:
//   node --test --test-reporter=spec --test-reporter-destination=stdout \
//        --test-reporter=./ci-failed-reporter.mjs --test-reporter-destination=failed-tests.json
// Paths are made repository-relative so the planner can match them against its globs.
import { relative } from "node:path";
import { fileURLToPath } from "node:url";

const relativeFile = (f, cwd) => relative(cwd, f.startsWith("file:") ? fileURLToPath(f) : f).split("\\").join("/");

// `tests` names each failed test beside its file: the nightly flaky-test triage lists the ones a retry later passed.
export function failedTestsDocument(files, { cwd = process.cwd(), job = null, group = null, tests = [] } = {}) {
  const rel = [...new Set(files.map((f) => relativeFile(f, cwd)))].sort();
  const named = [...new Map(tests.map(({ file, name }) => [`${relativeFile(file, cwd)}\0${name}`, { file: relativeFile(file, cwd), name }])).values()]
    .sort((a, b) => a.file.localeCompare(b.file) || a.name.localeCompare(b.name));
  return `${JSON.stringify({ version: 1, job, group, files: rel, tests: named }, null, 2)}\n`;
}

export default async function* failedReporter(source) {
  const failed = new Set();
  const tests = [];
  const pending = [];
  const flush = (file) => {
    for (const data of pending) {
      // A child can emit failures before dying, leaving a later file to emit the next summary.
      const target = file && (!data.entryFile || data.entryFile === file) ? file : data.file;
      if (!target) continue;
      failed.add(target);
      // A failed suite repeats the failure of its tests.
      if (data.details?.type !== "suite") tests.push({ file: target, name: data.name });
    }
    pending.length = 0;
  };
  for await (const { type, data } of source) {
    if (type === "test:summary") {
      flush(data.file);
    } else if (type === "test:fail") {
      pending.push(data);
      // The parent runner can report an abrupt child exit in place of its file summary.
      if (!data.entryFile && data.details?.error?.exitCode !== undefined) flush();
    }
  }
  flush();
  yield failedTestsDocument([...failed], { tests, job: process.env.CI_JOB ?? null, group: process.env.CI_GROUP ?? null });
}
