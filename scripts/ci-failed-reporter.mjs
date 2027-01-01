// A node:test reporter that writes the failing test files to its destination as failed-tests.json:
//   node --test --test-reporter=spec --test-reporter-destination=stdout \
//        --test-reporter=./ci-failed-reporter.mjs --test-reporter-destination=failed-tests.json
// Paths are made repository-relative so the planner can match them against its globs.
import { appendFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const toPath = (f) => (f.startsWith("file:") ? fileURLToPath(f) : f);
const relativeFile = (f, cwd) => relative(cwd, toPath(f)).split("\\").join("/");

// `tests` names each failed test beside its file: the nightly flaky-test triage lists the ones a retry later passed.
// `stopped` is set only when ci-record ended the run at its time budget: { minutes, running, not_run }.
export function failedTestsDocument(files, { cwd = process.cwd(), job = null, group = null, tests = [], stopped = null } = {}) {
  const rel = [...new Set(files.map((f) => relativeFile(f, cwd)))].sort();
  const named = [...new Map(tests.map(({ file, name }) => [`${relativeFile(file, cwd)}\0${name}`, { file: relativeFile(file, cwd), name }])).values()]
    .sort((a, b) => a.file.localeCompare(b.file) || a.name.localeCompare(b.name));
  return `${JSON.stringify({ version: 1, job, group, files: rel, tests: named, ...(stopped ? { stopped } : {}) }, null, 2)}\n`;
}

// A file a run ended at its time budget never started is listed in `files` so the next run tests it, but it failed
// nothing: the flaky-test list and the nightly bisect leave it out.
export const notRunFiles = (report) => new Set((Array.isArray(report?.stopped?.not_run) ? report.stopped.not_run : [])
  .filter((file) => typeof file === "string"));

// The runner reports a test file as a test at nesting 0 whose name is the file's path.
const PROGRESS = { "test:enqueue": "queued", "test:dequeue": "started", "test:complete": "finished" };
const isFileTest = (data, cwd) => data?.nesting === 0 && typeof data.file === "string" && typeof data.name === "string"
  && resolve(cwd, data.name) === resolve(cwd, toPath(data.file));

export default async function* failedReporter(source) {
  const cwd = process.cwd();
  // Set by ci-record when it has a time budget: a run it ends there never writes the document below, so it builds
  // failed-tests.json from these lines instead, one per test file queued, started, finished or failed.
  const log = process.env.CI_RECORD_PROGRESS;
  const progress = (entry) => { if (log) appendFileSync(log, `${JSON.stringify(entry)}\n`); };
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
      const suite = data.details?.type === "suite";
      if (!suite) tests.push({ file: target, name: data.name });
      progress(suite ? { failed: relativeFile(target, cwd) } : { failed: relativeFile(target, cwd), name: data.name });
    }
    pending.length = 0;
  };
  for await (const { type, data } of source) {
    if (log && PROGRESS[type] && isFileTest(data, cwd)) progress({ [PROGRESS[type]]: relativeFile(data.file, cwd) });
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
