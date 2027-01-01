#!/usr/bin/env node
// Wraps `node --test` for CI: writes failed-tests.json, and with --footprints records which repository files each
// test file's process loaded (NODE_V8_COVERAGE) so a full run can publish ci-footprints.json for the planner.
//
//   node ci-record.mjs run [--footprints <out.json>] [--browser-modules <json>] [--failed <failed-tests.json>] [--runner "<command>"]
//                          [--minutes <n> | --config <ci.json> --job <id>] -- <node --test args>
//   node ci-record.mjs merge <out.json> <partial.json>...
//
// --runner replaces `node --test` with the repository's own test runner command (split on spaces). The runner gets the
// reporter flags and then the arguments after `--`, and must run node --test with all of them: it adds `--test` itself.
// --browser-modules names a JSON object { "<test file>": ["<served module path>", ...] }: the modules a browser test's
// page requested, which the Node process's coverage cannot see.
// --minutes, or else the job's test_minutes in --config, is the run's time budget: at it ci-record ends the whole test
// process tree itself, writes failed-tests.json from what the reporter saw and fails, so the job ends before its own
// limit and GitHub keeps its log and uploads.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { failedTestsDocument } from "./ci-failed-reporter.mjs";

const posix = (p) => p.split("\\").join("/");
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;

/** Test files and the repository files their process loaded, from the V8 coverage dumps in `dir`. */
export function footprintsFromCoverage(dir, { cwd = process.cwd(), isTest = (f) => TEST_FILE.test(f) } = {}) {
  const tests = {};
  const root = pathToFileURL(`${resolve(cwd)}/`).href;
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    const dump = JSON.parse(readFileSync(join(dir, name), "utf8"));
    const loaded = [];
    for (const script of dump.result ?? []) {
      if (!script.url.startsWith(root) || script.url.includes("/node_modules/")) continue;
      loaded.push(posix(relative(cwd, fileURLToPath(script.url))));
    }
    // A dump with no test file is a helper process, not a test's own footprint.
    for (const test of loaded.filter(isTest)) tests[test] = [...new Set([...(tests[test] ?? []), ...loaded])].sort();
  }
  return tests;
}

export function mergeFootprints(documents, { commit = null, generated = new Date().toISOString() } = {}) {
  const tests = {};
  for (const doc of documents) {
    for (const [test, sources] of Object.entries(doc.tests ?? {})) {
      tests[test] = [...new Set([...(tests[test] ?? []), ...sources])].sort();
    }
  }
  const sorted = Object.entries(tests).sort(([a], [b]) => a.localeCompare(b));
  return { version: 1, commit, generated, tests: Object.fromEntries(sorted) };
}

/** The run's time budget in minutes: --minutes, else the job's test_minutes in --config; null when neither sets one. */
export function budgetMinutes(opts) {
  if (opts.minutes !== undefined && opts.minutes !== "") {
    const minutes = Number(opts.minutes);
    if (!(minutes > 0 && Number.isFinite(minutes))) throw new Error("--minutes must be a positive number");
    return minutes;
  }
  if (!opts.config || !opts.job || !existsSync(opts.config)) return null;
  const minutes = JSON.parse(readFileSync(opts.config, "utf8")).jobs?.[opts.job]?.test_minutes;
  if (minutes === undefined) return null;
  if (!(typeof minutes === "number" && minutes > 0 && Number.isFinite(minutes))) {
    throw new Error(`jobs.${opts.job}.test_minutes in ${opts.config} must be a positive number`);
  }
  return minutes;
}

/**
 * failed-tests.json for a run ended at its time budget, from the reporter's progress lines and the test files named in
 * the run's arguments: the failed files, the files still running and the files never started, so the next run tests
 * them all. Null when nothing names a test file, since what did not finish is then unknown.
 */
export function stoppedDocument(progress, named, { minutes, job = null, group = null }) {
  const queued = new Set(named);
  const started = new Set();
  const finished = new Set();
  const failed = new Set();
  const tests = [];
  for (const line of progress.split("\n")) {
    let entry;
    // The last line can be cut short where the reporter was writing it.
    try { entry = JSON.parse(line); } catch { continue; }
    if (typeof entry?.queued === "string") queued.add(entry.queued);
    else if (typeof entry?.started === "string") started.add(entry.started);
    else if (typeof entry?.finished === "string") finished.add(entry.finished);
    else if (typeof entry?.failed === "string") {
      failed.add(entry.failed);
      if (typeof entry.name === "string") tests.push({ file: entry.failed, name: entry.name });
    }
  }
  if (!queued.size && !started.size) return null;
  const running = [...started].filter((f) => !finished.has(f)).sort();
  const notRun = [...queued].filter((f) => !started.has(f) && !finished.has(f)).sort();
  return failedTestsDocument([...failed, ...running, ...notRun], { job, group, tests, stopped: { minutes, running, not_run: notRun } });
}

// Test files named in the arguments, for a runner that hands node its files in several runs: those not handed over
// yet were never queued.
function namedTestFiles(command, cwd = process.cwd()) {
  return command.filter((arg) => !arg.startsWith("-") && TEST_FILE.test(arg)
    && statSync(resolve(cwd, arg), { throwIfNoEntry: false })?.isFile()).map((arg) => posix(relative(cwd, resolve(cwd, arg))));
}

const GRACE_MS = 5_000;
const wait = (ms) => new Promise((done) => setTimeout(done, ms).unref());

// Ends the test runner and every process under it. On Windows taskkill follows parent process ids; elsewhere the runner
// leads its own process group, which gets SIGTERM and, after a grace period, SIGKILL.
async function endTree(child, exited) {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore", windowsHide: true });
  } else {
    const signal = (name) => { try { process.kill(-child.pid, name); } catch { /* the group has ended */ } };
    signal("SIGTERM");
    await Promise.race([exited, wait(GRACE_MS)]);
    signal("SIGKILL");
  }
  await Promise.race([exited, wait(GRACE_MS)]);
}

function parse(argv) {
  const split = argv.indexOf("--");
  const own = split < 0 ? argv : argv.slice(0, split);
  const command = split < 0 ? [] : argv.slice(split + 1);
  const opts = {};
  for (let i = 0; i < own.length; i += 2) opts[own[i].replace(/^--/, "")] = own[i + 1];
  return { opts, command };
}

export async function record(argv) {
  const { opts, command } = parse(argv);
  if (!command.length) throw new Error("give the node --test arguments after --");
  const failed = opts.failed ?? "failed-tests.json";
  const minutes = budgetMinutes(opts);
  const reporter = resolve(dirname(fileURLToPath(import.meta.url)), "ci-failed-reporter.mjs");
  const coverage = opts.footprints ? mkdtempSync(join(tmpdir(), "ci-v8-")) : null;
  const env = { ...process.env };
  if (coverage) env.NODE_V8_COVERAGE = coverage;
  const progressDir = minutes ? mkdtempSync(join(tmpdir(), "ci-progress-")) : null;
  const progress = progressDir ? join(progressDir, "progress.ndjson") : null;
  if (progress) {
    writeFileSync(progress, "");
    env.CI_RECORD_PROGRESS = progress;
  }
  // Rationale: node treats everything after the first test file as a file name, so the reporter flags go first.
  const reporterFlags = [
    "--test-reporter=spec", "--test-reporter-destination=stdout",
    `--test-reporter=${pathToFileURL(reporter).href}`, `--test-reporter-destination=${failed}`,
  ];
  const [program, ...programArgs] = opts.runner ? opts.runner.trim().split(/\s+/) : [process.execPath];
  // With a budget the runner leads its own process group on POSIX, so endTree can end every process under it.
  const detached = Boolean(minutes) && process.platform !== "win32";
  const child = spawn(program, [...programArgs, ...reporterFlags, ...command], { stdio: "inherit", env, detached });
  const exited = new Promise((done) => {
    child.once("exit", (code) => done(code ?? 1));
    child.once("error", (error) => { console.error(`ci-record: could not start ${program}: ${error.message}`); done(1); });
  });
  // In a group of their own the tests miss a signal sent to this process's group, so it passes SIGINT and SIGTERM on.
  const forward = (name) => { try { process.kill(-child.pid, name); } catch { /* the group has ended */ } };
  if (detached) for (const name of ["SIGINT", "SIGTERM"]) process.on(name, forward);
  let timer;
  const deadline = minutes ? new Promise((done) => { timer = setTimeout(done, minutes * 60_000, "deadline"); }) : new Promise(() => {});
  let status = await Promise.race([exited, deadline]);
  clearTimeout(timer);
  if (status === "deadline") {
    // Read before the tests are ended: the runner then reports every file it had running as failed.
    const document = stoppedDocument(readFileSync(progress, "utf8"), namedTestFiles(command),
      { minutes, job: process.env.CI_JOB ?? null, group: process.env.CI_GROUP ?? null });
    const stopped = document ? JSON.parse(document).stopped : null;
    const running = stopped ? (stopped.running.join(", ") || "none") : "unknown";
    console.log(`::error title=Test time budget::The tests ran past their ${minutes}-minute budget, so ci-record ended them to keep this job's log and failed-tests.json. Still running: ${running}. Not started: ${stopped ? stopped.not_run.length : "unknown"}.`);
    if (stopped?.not_run.length) console.log(`ci-record: not started: ${stopped.not_run.join(", ")}`);
    await endTree(child, exited);
    if (document) writeFileSync(failed, document);
    // No record beats one that leaves out what did not finish: the next plan then reruns the group's files.
    else rmSync(failed, { force: true });
    status = 1;
  }
  if (detached) for (const name of ["SIGINT", "SIGTERM"]) process.off(name, forward);
  if (progressDir) rmSync(progressDir, { recursive: true, force: true });
  if (coverage) {
    const tests = footprintsFromCoverage(coverage);
    if (opts["browser-modules"]) {
      const served = JSON.parse(readFileSync(opts["browser-modules"], "utf8"));
      for (const [test, modules] of Object.entries(served)) {
        tests[test] = [...new Set([...(tests[test] ?? [test]), ...modules.map(posix)])].sort();
      }
    }
    writeFileSync(opts.footprints, `${JSON.stringify({ version: 1, tests }, null, 2)}\n`);
    rmSync(coverage, { recursive: true, force: true });
  }
  return status;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [sub, ...rest] = process.argv.slice(2);
  if (sub === "run") {
    record(rest).then((status) => process.exit(status), (error) => { console.error(`ci-record: ${error.message}`); process.exit(2); });
  } else if (sub === "merge") {
    const [out, ...inputs] = rest;
    const docs = inputs.map((f) => JSON.parse(readFileSync(f, "utf8")));
    writeFileSync(out, `${JSON.stringify(mergeFootprints(docs, { commit: process.env.GITHUB_SHA ?? null }), null, 2)}\n`);
  } else {
    console.error("usage: ci-record.mjs run ... -- <args> | merge <out> <partial>...");
    process.exit(2);
  }
}
