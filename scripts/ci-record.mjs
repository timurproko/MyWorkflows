#!/usr/bin/env node
// Wraps `node --test` for CI: writes failed-tests.json, and with --footprints records which repository files each
// test file's process loaded (NODE_V8_COVERAGE) so the nightly can publish ci-footprints.json for the planner.
//
//   node ci-record.mjs run [--footprints <out.json>] [--browser-modules <json>] [--failed <failed-tests.json>] [--runner "<command>"] -- <node --test args>
//   node ci-record.mjs merge <out.json> <partial.json>...
//
// --runner replaces `node --test` with the repository's own test runner command (split on spaces). The runner gets the
// reporter flags and then the arguments after `--`, and must run node --test with all of them: it adds `--test` itself.
// --browser-modules names a JSON object { "<test file>": ["<served module path>", ...] }: the modules a browser test's
// page requested, which the Node process's coverage cannot see.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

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

function parse(argv) {
  const split = argv.indexOf("--");
  const own = split < 0 ? argv : argv.slice(0, split);
  const command = split < 0 ? [] : argv.slice(split + 1);
  const opts = {};
  for (let i = 0; i < own.length; i += 2) opts[own[i].replace(/^--/, "")] = own[i + 1];
  return { opts, command };
}

export function record(argv) {
  const { opts, command } = parse(argv);
  if (!command.length) throw new Error("give the node --test arguments after --");
  const failed = opts.failed ?? "failed-tests.json";
  const reporter = resolve(dirname(fileURLToPath(import.meta.url)), "ci-failed-reporter.mjs");
  const coverage = opts.footprints ? mkdtempSync(join(tmpdir(), "ci-v8-")) : null;
  const env = { ...process.env };
  if (coverage) env.NODE_V8_COVERAGE = coverage;
  // Rationale: node treats everything after the first test file as a file name, so the reporter flags go first.
  const reporterFlags = [
    "--test-reporter=spec", "--test-reporter-destination=stdout",
    `--test-reporter=${pathToFileURL(reporter).href}`, `--test-reporter-destination=${failed}`,
  ];
  const [program, ...programArgs] = opts.runner ? opts.runner.trim().split(/\s+/) : [process.execPath];
  const result = spawnSync(program, [...programArgs, ...reporterFlags, ...command], { stdio: "inherit", env });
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
  return result.status ?? 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [sub, ...rest] = process.argv.slice(2);
  if (sub === "run") process.exit(record(rest));
  if (sub === "merge") {
    const [out, ...inputs] = rest;
    const docs = inputs.map((f) => JSON.parse(readFileSync(f, "utf8")));
    writeFileSync(out, `${JSON.stringify(mergeFootprints(docs, { commit: process.env.GITHUB_SHA ?? null }), null, 2)}\n`);
  } else {
    console.error("usage: ci-record.mjs run ... -- <args> | merge <out> <partial>...");
    process.exit(2);
  }
}
