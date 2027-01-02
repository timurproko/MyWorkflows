// Shared CI test selection. Pure functions: the caller gathers git and GitHub facts (scripts/ci-plan.mjs) and this
// module decides, per job, run or skip and which test files each matrix group runs. See docs/ci-planner.md.

// Rationale: no dependency and no node:path glob (still experimental on older runners); paths are repository-relative
// with forward slashes, `*` stays inside one folder, `**` crosses folders, `{a,b}` alternates.
export function globToRegExp(glob) {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        i++;
        if (glob[i + 1] === "/") { i++; out += "(?:.*/)?"; } else out += ".*";
      } else out += "[^/]*";
    } else if (c === "?") out += "[^/]";
    else if (c === "{") out += "(?:";
    else if (c === "}") out += ")";
    else if (c === ",") out += /\{[^}]*$/.test(glob.slice(0, i)) ? "|" : ",";
    else out += c.replace(/[.+^$()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`);
}

const compiled = new Map();
export function matchesAny(path, globs = []) {
  return globs.some((g) => {
    if (!compiled.has(g)) compiled.set(g, globToRegExp(g));
    return compiled.get(g).test(path);
  });
}

const MODE_VALUES = { main_push: ["reached", "full"], fix_scope: ["failed-plus-reach", "failed-only"] };

// The first run of a pull request: two runners and fifteen minutes of test files unless the repository says otherwise.
// Shared: a changed file that more tests than this load or import is shared; only the tests named after it run.
const FIRST_RUN = { max_jobs: 2, max_minutes: 15, shared: 10 };

export function normalizeConfig(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("ci.json must be an object");
  const jobs = raw.jobs;
  if (!jobs || typeof jobs !== "object" || !Object.keys(jobs).length) throw new Error("ci.json needs a non-empty jobs object");
  const list = (v, where) => {
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw new Error(`${where} must be a list of strings`);
    return v;
  };
  const max = raw.max_test_jobs ?? {};
  for (const key of ["pull_request", "night"]) {
    if (!Number.isInteger(max[key]) || max[key] < 1) throw new Error(`max_test_jobs.${key} must be a positive integer`);
  }
  const minGroupSeconds = raw.min_group_seconds ?? 60;
  if (typeof minGroupSeconds !== "number" || !(minGroupSeconds >= 0)) throw new Error("min_group_seconds must be a non-negative number");
  const mainPush = raw.main_push ?? "reached";
  const fixScope = raw.fix_scope ?? "failed-plus-reach";
  if (!MODE_VALUES.main_push.includes(mainPush)) throw new Error(`main_push must be ${MODE_VALUES.main_push.join(" or ")}`);
  if (!MODE_VALUES.fix_scope.includes(fixScope)) throw new Error(`fix_scope must be ${MODE_VALUES.fix_scope.join(" or ")}`);
  const normalized = {
    jobs: {},
    globalInputs: list(raw.global_inputs, "global_inputs"),
    durations: raw.durations ?? {},
    maxTestJobs: { pull_request: max.pull_request, night: max.night },
    minGroupSeconds,
    mainPush,
    fixScope,
    openspecDir: raw.openspec_changes_dir ?? "openspec/changes",
    reads: raw.reads === undefined ? null : normalizeReads(raw.reads),
  };
  for (const [id, job] of Object.entries(jobs)) {
    normalized.jobs[id] = {
      name: job.name ?? id,
      inputs: list(job.inputs, `jobs.${id}.inputs`),
      ignore: list(job.ignore, `jobs.${id}.ignore`),
      tests: job.tests === undefined ? null : list(job.tests, `jobs.${id}.tests`),
      // The test files a whole job runs: a first run starts it only when one of them is changed or directly covers a change.
      covers: job.covers === undefined ? null : list(job.covers, `jobs.${id}.covers`),
      // Accepted so existing configurations parse, but no plan adds smoke files: such checks belong in an `always` job,
      // and a full run includes every test anyway.
      smoke: list(job.smoke, `jobs.${id}.smoke`),
      light: job.light === true,
      always: job.always === true,
      nightlyOnly: job.nightly_only === true,
      retryStep: job.retry_step,
      retryWhole: job.retry_whole === true,
      durationSeconds: job.duration_seconds,
    };
    if (job.duration_seconds !== undefined && (typeof job.duration_seconds !== "number" || !Number.isFinite(job.duration_seconds) || job.duration_seconds <= 0 || !normalized.jobs[id].covers)) {
      throw new Error(`jobs.${id}.duration_seconds must be a positive number on a whole job with covers`);
    }
    if (job.retry_step !== undefined && (typeof job.retry_step !== "string" || !job.retry_step.trim() || !normalized.jobs[id].tests?.length || normalized.jobs[id].nightlyOnly)) {
      throw new Error(`jobs.${id}.retry_step must name the ci-record step of a PR test matrix job`);
    }
    if (job.retry_whole !== undefined && (typeof job.retry_whole !== "boolean" || normalized.jobs[id].tests || normalized.jobs[id].nightlyOnly)) {
      throw new Error(`jobs.${id}.retry_whole must be true or false on a whole job that pull requests run`);
    }
    // A misspelt value would silently put a long lane back on every pull request, so only a boolean is accepted.
    if (job.nightly_only !== undefined && typeof job.nightly_only !== "boolean") throw new Error(`jobs.${id}.nightly_only must be true or false`);
    if (job.always !== undefined && typeof job.always !== "boolean") throw new Error(`jobs.${id}.always must be true or false`);
    // ci-record reads it from the test job's checkout and ends the tests there; checked here so a plan fails first.
    if (job.test_minutes !== undefined && !(typeof job.test_minutes === "number" && job.test_minutes > 0)) {
      throw new Error(`jobs.${id}.test_minutes must be a positive number`);
    }
    if (normalized.jobs[id].light && normalized.jobs[id].tests) throw new Error(`jobs.${id} cannot be light and have tests`);
    if (normalized.jobs[id].light && normalized.jobs[id].nightlyOnly) throw new Error(`jobs.${id} cannot be light and nightly_only`);
    if (normalized.jobs[id].always && normalized.jobs[id].tests) throw new Error(`jobs.${id} cannot be always and have tests: an always job runs whole`);
    if (normalized.jobs[id].always && normalized.jobs[id].nightlyOnly) throw new Error(`jobs.${id} cannot be always and nightly_only`);
    if (normalized.jobs[id].covers && (normalized.jobs[id].tests || normalized.jobs[id].light || normalized.jobs[id].always)) {
      throw new Error(`jobs.${id}.covers belongs to a whole job that is neither light nor always; a test job's tests already say what it covers`);
    }
  }
  const first = raw.first_run ?? {};
  if (!first || typeof first !== "object" || Array.isArray(first)) throw new Error("first_run must be an object");
  // Every test job a pull request can run needs a runner of its own, so the default job limit is never below their count.
  const prTestJobs = Object.values(normalized.jobs).filter((j) => j.tests && !j.nightlyOnly).length;
  const maxJobs = first.max_jobs ?? Math.max(FIRST_RUN.max_jobs, prTestJobs);
  const maxMinutes = first.max_minutes ?? FIRST_RUN.max_minutes;
  const shared = first.shared ?? FIRST_RUN.shared;
  if (!Number.isInteger(maxJobs) || maxJobs < 1) throw new Error("first_run.max_jobs must be a positive integer");
  if (maxJobs < prTestJobs) throw new Error(`first_run.max_jobs is ${maxJobs} but ${prTestJobs} test jobs can run on a pull request: raise it or merge the jobs`);
  if (typeof maxMinutes !== "number" || !(maxMinutes > 0)) throw new Error("first_run.max_minutes must be a positive number");
  if (!Number.isInteger(shared) || shared < 0) throw new Error("first_run.shared must be a non-negative integer");
  normalized.firstRun = { maxJobs, maxMinutes, shared };
  return normalized;
}

// `reads` names what a test reads without importing it: folders it walks, files it opens by path and the page it
// drives. Keys are test files or globs of test files; values are globs of repository paths.
function normalizeReads(raw) {
  if (raw === undefined) return [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("reads must map a test file or glob to a list of path globs");
  return Object.entries(raw).map(([tests, paths]) => {
    if (!Array.isArray(paths) || paths.some((p) => typeof p !== "string")) throw new Error(`reads.${tests} must be a list of strings`);
    return { tests, paths };
  });
}

/**
 * The jobs a failed-file retry can rerun: test jobs with `retry_step` and whole jobs with `retry_whole`. A first attempt
 * in which one of them failed keeps its plan as retry evidence.
 */
export function retryJobs(config) {
  return Object.entries(config.jobs).filter(([, job]) => !job.nightlyOnly && (job.tests ? job.retryStep : job.retryWhole)).map(([id]) => id);
}

/** Change folders under `dir` that the pull request's own diff adds or edits and that still exist at head. */
export function unarchivedChanges(changed, dir, exists) {
  const names = new Set();
  const prefix = `${dir.replace(/\/+$/, "")}/`;
  for (const f of changed) {
    if (!f.startsWith(prefix)) continue;
    const rest = f.slice(prefix.length);
    // A loose file directly under the changes folder is not a change.
    const name = rest.includes("/") ? rest.split("/")[0] : "";
    if (name && name !== "archive" && exists(`${prefix}${name}`)) names.add(name);
  }
  return [...names];
}

// Plan modes of a merged pull request's green run that make its merge redundant. A reached run tested what the merge
// reaches, which is all main_push "reached" promises; "full" promises every test, so only a full run satisfies it. Fix,
// light and hold runs tested less.
export function testedModes(mainPush) {
  return mainPush === "full" ? ["full"] : ["reached", "full"];
}

// Plan modes of a merged pull request's green run that tested its change: its first run, a fix round after it, a
// conflict merge's full run or a failed-file retry. The merge's push then repeats none of those tests.
const GREEN_MODES = ["reached", "fix", "full", "retry"];

export function chooseMode(config, ctx) {
  const { eventName } = ctx;
  if (eventName === "schedule") return { mode: "full", reason: "scheduled run tests everything" };
  if (eventName === "workflow_dispatch") return { mode: "full", reason: "manual dispatch tests everything" };
  if (eventName === "push") {
    if (ctx.push?.testedMode && testedModes(config.mainPush).includes(ctx.push.testedMode)) {
      return { mode: "skip", reason: `the merged pull request's green ${ctx.push.testedMode} run tested this tree` };
    }
    if (config.mainPush === "full") return { mode: "full", reason: "main_push is full" };
    if (ctx.push?.greenMode && GREEN_MODES.includes(ctx.push.greenMode)) {
      return { mode: "checks", reason: `the merged pull request's green ${ctx.push.greenMode} run tested its change; the merge runs the always jobs and the nightly runs everything` };
    }
    if (!ctx.changed) return { mode: "full", reason: "the merge diff is unknown" };
    return { mode: "reached", reason: "push to the default branch runs its changed tests and the tests that directly cover its changed files" };
  }
  if (eventName !== "pull_request") throw new Error(`unsupported event ${eventName}`);
  if (ctx.draft) return { mode: "light", reason: "draft pull request runs the light jobs" };
  if (ctx.openspecUnarchived) return { mode: "hold", reason: "ready head has an unarchived OpenSpec change; finalization pushes a new head that gets the run" };
  if (ctx.conflictMerge) return { mode: "full", reason: `commit ${ctx.conflictMerge.slice(0, 12)} merged the default branch with conflicts` };
  if (ctx.previous?.failed) return { mode: "fix", reason: `previous run ${ctx.previous.runId} failed` };
  return { mode: "reached", reason: "pull request runs its changed tests and the tests that directly cover its changed files" };
}

function touchesGlobal(config, files) {
  return files.some((f) => matchesAny(f, config.globalInputs));
}

function jobTests(job, repoFiles) {
  if (!job.tests) return [];
  return repoFiles.filter((f) => matchesAny(f, job.tests) && !matchesAny(f, job.ignore));
}

// A whole job without `covers` is relevant when a changed file is among its inputs.
function inputsReached(job, changed) {
  return changed.some((f) => matchesAny(f, job.inputs) && !matchesAny(f, job.ignore));
}

/** A file's name up to its first dot: `update-admission.test.ts` and `update-admission.ts` both give `update-admission`. */
export function testStem(path) {
  return path.slice(path.lastIndexOf("/") + 1).split(".")[0];
}

const SPECIFIERS = [
  /\bfrom\s*["']([^"'\n]+)["']/g,
  /\bimport\s*\(\s*["']([^"'\n]+)["']\s*\)/g,
  /\bimport\s+["']([^"'\n]+)["']/g,
  /\brequire\s*\(\s*["']([^"'\n]+)["']\s*\)/g,
  /\bnew\s+URL\s*\(\s*["']([^"'\n]+)["']\s*,\s*import\.meta\.url/g,
];
const EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs", ".jsx", ".json"];

/**
 * The repository files a test file names by a relative import, dynamic import, require or `new URL(..., import.meta.url)`.
 * `has(path)` says whether the repository tracks a path. TypeScript's `./x.js` for `x.ts` and extensionless or folder
 * imports resolve the way Node and TypeScript look them up. Package names are not followed.
 */
export function importTargets(file, text, has) {
  const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "";
  const out = new Set();
  for (const pattern of SPECIFIERS) {
    for (const [, raw] of text.matchAll(pattern)) {
      const spec = raw.split(/[?#]/)[0];
      if (!spec.startsWith("./") && !spec.startsWith("../")) continue;
      const parts = [];
      let escaped = false;
      for (const part of `${dir}/${spec}`.split("/")) {
        if (!part || part === ".") continue;
        if (part === "..") { if (!parts.length) { escaped = true; break; } parts.pop(); } else parts.push(part);
      }
      if (escaped || !parts.length) continue;
      const path = parts.join("/");
      const stem = path.replace(/\.(?:js|mjs|cjs|jsx)$/, "");
      const candidates = [path, ...EXTENSIONS.map((e) => `${stem}${e}`), ...EXTENSIONS.map((e) => `${path}${e}`), ...EXTENSIONS.map((e) => `${path}/index${e}`)];
      const found = candidates.find((c) => c !== file && has(c));
      if (found) out.add(found);
    }
  }
  return [...out].sort();
}

const push = (map, key, value) => { if (!map.has(key)) map.set(key, []); map.get(key).push(value); };

// Who covers a file across the repository: the tests that import it, the tests that loaded it in the last full run and
// the test files by name. Counted over every test a pull request can run, so a file many jobs' tests use is shared even
// when only a few of them belong to one job.
function coverIndex(allTests, ctx) {
  const importers = new Map();
  for (const [t, sources] of Object.entries(ctx.imports ?? {})) for (const s of sources) push(importers, s, t);
  const owners = new Map();
  for (const [t, sources] of Object.entries(ctx.footprints?.tests ?? {})) for (const s of new Set(sources)) push(owners, s, t);
  const stems = new Map();
  for (const t of allTests) push(stems, testStem(t), t);
  // The path globs each test names in `reads`; a changed file one of them matches is read by that test.
  const readGlobs = new Map();
  for (const t of allTests) {
    const globs = (ctx.reads ?? []).filter((r) => matchesAny(t, [r.tests])).flatMap((r) => r.paths);
    if (globs.length) readGlobs.set(t, globs);
  }
  const readers = (f) => [...readGlobs].filter(([, globs]) => matchesAny(f, globs)).map(([t]) => t);
  return { importers, owners, stems, readers };
}

// Tests named after a source file, the ones whose folder is closest to it. A namesake in another top-level folder only
// counts for a source near the top (`src/x.ts` and `test/x.test.ts`) and only when it is the one test of that name. An
// `index` file names its folder, not a feature, so it has no namesake.
function namesakes(file, index) {
  const stem = testStem(file);
  if (!stem || stem === "index") return [];
  const found = (index.stems.get(stem) ?? []).filter((t) => t !== file);
  const depth = (t) => {
    const a = file.split("/"); const b = t.split("/");
    let n = 0;
    while (n < a.length - 1 && n < b.length - 1 && a[n] === b[n]) n++;
    return n;
  };
  const best = Math.max(0, ...found.map(depth));
  if (best === 0 && (file.split("/").length > 2 || found.length !== 1)) return [];
  return found.filter((t) => depth(t) === best);
}

// Tiers rank what a first run keeps when the minute limit bites: a failed test always reruns (0), then the tests the pull
// request edits or adds (1), the tests that import or are named after a changed file (2) and the few tests that loaded
// a changed file (3).
const TIER = { failed: 0, changed: 1, direct: 2, loaded: 3 };

/**
 * One test job's first-run selection for a diff: { tiers: Map(test -> tier), shared, uncovered, covered, relevant }.
 * A changed file that more than `limit` tests load or import is shared (a server, a panel, a package index): only the
 * tests named after it run, and the rest are left for the nightly. A changed file no test imports, is named after or
 * loaded is uncovered: the nightly tests it.
 */
function firstRunSelection(job, tests, index, changed, limit) {
  const testSet = new Set(tests);
  const mine = (list) => list.filter((t) => testSet.has(t));
  const tiers = new Map();
  const add = (t, tier) => { if (!tiers.has(t) || tiers.get(t) > tier) tiers.set(t, tier); };
  const shared = [];
  const uncovered = [];
  const covered = [];
  let relevant = false;
  for (const f of changed) {
    if (testSet.has(f)) { add(f, TIER.changed); relevant = true; }
    const allLoaded = index.owners.get(f) ?? [];
    const allImporters = index.importers.get(f) ?? [];
    const loaded = mine(allLoaded);
    const importers = mine(allImporters);
    // A test that names the changed file in `reads` covers it directly, however many tests load it.
    const readers = mine(index.readers(f));
    const inputs = (matchesAny(f, job.inputs) || matchesAny(f, job.tests)) && !matchesAny(f, job.ignore);
    if (!loaded.length && !importers.length && !readers.length && !inputs) continue;
    relevant = true;
    // A deleted or ignored test file of this job runs nothing here.
    if (matchesAny(f, job.tests)) { readers.forEach((t) => add(t, TIER.direct)); continue; }
    const isShared = allLoaded.length > limit || allImporters.length > limit;
    const direct = new Set([...(allImporters.length <= limit ? importers : []), ...mine(namesakes(f, index)), ...readers]);
    direct.forEach((t) => add(t, TIER.direct));
    const few = !isShared && loaded.length > 0;
    if (few) loaded.forEach((t) => add(t, TIER.loaded));
    if (isShared) shared.push({ file: f, owners: [...new Set([...loaded, ...importers])] });
    (direct.size || few ? covered : uncovered).push(f);
  }
  return { tiers, shared, uncovered, covered, relevant };
}

// How the previous run treated a job. Only a success counts as passed: a job that was skipped, cancelled or never
// reported (a failed plan or needs job) is `unrun` and is planned from the whole pull request.
// A failed matrix group's files come from the report it wrote; a failed group with none ran something unknown, so `full`.
function previousOutcome(job, id, previous, tests) {
  // A calling workflow prefixes job names with "<caller> / ".
  const mine = previous.jobs
    .map((j) => ({ ...j, leaf: j.name.split(" / ").at(-1) }))
    .filter((j) => j.leaf === job.name || j.leaf.startsWith(`${job.name} `));
  // A job the previous run's own reached or fix plan skipped passed earlier or was never reached: that is not "unrun".
  // A missing plan artifact proves nothing about it. (gather passes over hold and light runs before they get here.)
  const plannedSkip = ["reached", "fix"].includes(previous.plan?.mode) && previous.plan.jobs?.[id]?.state === "skip";
  const outcome = { failed: false, unrun: !mine.length && !plannedSkip, full: false, files: new Set() };
  for (const j of mine) {
    if (j.conclusion === "success" || (j.conclusion === "skipped" && plannedSkip)) continue;
    if (j.conclusion !== "failure") { outcome.unrun = true; continue; }
    outcome.failed = true;
    const group = /(\d+)\/\d+$/.exec(j.leaf)?.[1];
    const report = previous.reports.find((r) => r.job === id && (group === undefined || String(r.group) === group));
    if (!report || !report.files.length) outcome.full = true;
    else report.files.filter((f) => tests.includes(f)).forEach((f) => outcome.files.add(f));
  }
  return outcome;
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 30;
};
const costOf = (durations) => {
  const fallback = median(Object.values(durations));
  return (f) => durations[f] ?? fallback;
};

// Longest-processing-time-first: each file goes to the lightest group, so group durations stay within the longest
// file of each other.
export function balance(files, count, durations) {
  const cost = costOf(durations);
  const groups = Array.from({ length: count }, () => ({ files: [], seconds: 0 }));
  for (const f of [...files].sort((a, b) => cost(b) - cost(a) || a.localeCompare(b))) {
    const lightest = groups.reduce((m, g) => (g.seconds < m.seconds ? g : m));
    lightest.files.push(f);
    lightest.seconds += cost(f);
  }
  return groups.filter((g) => g.files.length).map((g) => ({ files: g.files.sort(), seconds: g.seconds }));
}

// `split(load)` says whether a job whose groups each carry `load` seconds is worth another group.
function allocateGroups(selected, budget, durations, split) {
  const cost = costOf(durations);
  const total = (files) => files.reduce((s, f) => s + cost(f), 0);
  const ids = Object.keys(selected);
  if (ids.length > budget) {
    throw new Error(`${ids.length} test jobs are planned but max_test_jobs allows ${budget}: raise the cap or narrow the jobs`);
  }
  const counts = Object.fromEntries(ids.map((id) => [id, 1]));
  for (let used = ids.length; used < budget; used++) {
    let best = null;
    for (const id of ids) {
      if (counts[id] >= selected[id].length) continue;
      const load = total(selected[id]) / counts[id];
      if (!best || load > best.load) best = { id, load };
    }
    if (!best || !split(best.load)) break;
    counts[best.id]++;
  }
  return counts;
}

// Keeps the first run within its minute limit: failed tests always rerun, then each tier from the cheapest file up while
// it fits. What does not fit is left for the nightly.
function withinMinutes(candidates, seconds, cost) {
  const kept = new Map();
  const over = [];
  let used = 0;
  const best = new Map();
  for (const c of candidates) {
    const key = `${c.id}\n${c.file}`;
    if (!best.has(key) || best.get(key).tier > c.tier) best.set(key, c);
  }
  const price = (c) => c.seconds ?? cost(c.file);
  const ordered = [...best.values()].sort((a, b) => a.tier - b.tier || price(a) - price(b) || a.file.localeCompare(b.file));
  for (const c of ordered) {
    if (c.tier === TIER.failed || used + price(c) <= seconds) {
      used += price(c);
      if (!kept.has(c.id)) kept.set(c.id, []);
      kept.get(c.id).push(c.file);
    } else over.push(...(c.wholeFiles ?? [c.file]));
  }
  return { kept, over, used };
}

/**
 * ctx: { eventName, draft, openspecUnarchived, conflictMerge (sha of a pull request commit that merged the default branch
 *        with conflicts, or null), changed (files since the base, or null), repoFiles (tracked at head),
 *        imports ({ testFile: [repository files it imports] } or null), footprints ({ tests: { file: [sources] } } or null),
 *        previous ({ failed, runId, jobs: [{ name, conclusion }], reports: [{ job, group, files }],
 *        plan ({ mode, jobs: { id: { state, full, files } } } or null), changedSince } or null),
 *        push ({ testedMode: plan mode of the merged pull request's green run on the same tree, or null;
 *                greenMode: plan mode of its green run on its head, or null }) }
 * Returns { mode, reason, jobs: { id: { state, reason, full, files } }, matrix: { id: { include: [...] } }, nightly }.
 */
export function planCi(rawConfig, ctx) {
  const config = normalizeConfig(rawConfig);
  let { mode, reason } = chooseMode(config, ctx);
  // Only these events plan a nightly_only job; a full plan from a conflict merge or main_push does not.
  const nightly = ctx.eventName === "schedule" || ctx.eventName === "workflow_dispatch";
  const jobs = {};
  const candidates = [];
  const full = {};
  const left = { shared: new Map(), uncovered: new Set(), covered: new Set(), global: [] };

  const diff = mode === "fix" ? (ctx.previous.changedSince ?? ctx.changed ?? []) : (ctx.changed ?? []);
  // A pull request never runs everything because a global input changed: the nightly does. Only a push to the default
  // branch that plans what the merge reaches treats one as reaching everything.
  if (ctx.eventName === "push" && mode === "reached" && touchesGlobal(config, diff)) { mode = "full"; reason = "a global input changed"; }
  if (["reached", "fix"].includes(mode)) left.global = diff.filter((f) => matchesAny(f, config.globalInputs));
  const prJobs = Object.values(config.jobs).filter((j) => !j.nightlyOnly && (j.tests || j.covers));
  const index = coverIndex(prJobs.flatMap((j) => jobTests({ ...j, tests: j.tests ?? j.covers }, ctx.repoFiles)), { ...ctx, reads: config.reads });

  // A whole job with `covers` runs in a first run only when a test it runs is changed or directly covers a changed file.
  const wholeReached = (job, files) => {
    if (!job.covers) return { run: inputsReached(job, files), why: "a changed file is among its inputs", skip: "no changed file is among its inputs" };
    const covering = { ...job, tests: job.covers };
    const s = firstRunSelection(covering, jobTests(covering, ctx.repoFiles), index, files, config.firstRun.shared);
    s.uncovered.forEach((f) => left.uncovered.add(f));
    s.covered.forEach((f) => left.covered.add(f));
    return { run: s.tiers.size > 0, why: "a test it runs is changed or directly covers a changed file", skip: "no test it runs is changed or directly covers a changed file: left for the nightly" };
  };

  const select = (id, job, tests, files) => {
    const s = firstRunSelection(job, tests, index, files, config.firstRun.shared);
    for (const [file, tier] of s.tiers) candidates.push({ id, file, tier });
    for (const { file, owners } of s.shared) {
      const entry = left.shared.get(file) ?? { file, owners: new Set() };
      owners.forEach((t) => entry.owners.add(t));
      left.shared.set(file, entry);
    }
    s.uncovered.forEach((f) => left.uncovered.add(f));
    // A file one job covers directly is covered, even when another job has no test for it.
    s.covered.forEach((f) => left.covered.add(f));
    return s;
  };

  for (const [id, job] of Object.entries(config.jobs)) {
    const tests = jobTests(job, ctx.repoFiles);
    const skip = (why) => { jobs[id] = { state: "skip", reason: why, full: false, files: [] }; };
    const run = (why) => { jobs[id] = { state: "run", reason: why, full: false, files: [] }; };
    const runAll = (why) => {
      jobs[id] = { state: "run", reason: why, full: true, files: [...tests].sort() };
      if (job.tests) full[id] = jobs[id].files;
    };

    if (mode === "skip" || mode === "hold") { skip(reason); continue; }
    if (job.nightlyOnly && !nightly) { skip("nightly_only: runs only in scheduled and dispatched runs"); continue; }
    if (mode === "light") { job.light ? run("light job") : skip("draft runs light jobs only"); continue; }
    if (job.always) { run("always: runs in every plan that tests anything"); continue; }
    if (mode === "checks") { skip("the merged pull request's run tested this job; the nightly runs it"); continue; }
    if (mode === "full") { runAll(reason); continue; }

    if (mode === "reached") {
      if (!job.tests) { const w = wholeReached(job, diff); w.run ? run(w.why) : skip(w.skip); continue; }
      const s = select(id, job, tests, diff);
      if (!s.tiers.size) { skip(s.relevant ? "no changed test and no test that directly covers a changed file: left for the nightly" : "no changed file reaches this job"); continue; }
      jobs[id] = { state: "run", reason: "changed tests and the tests that directly cover changed files", full: false, files: [] };
      continue;
    }

    // fix
    const o = previousOutcome(job, id, ctx.previous, tests);
    const sinceDiff = ctx.previous.changedSince ?? ctx.changed ?? [];
    const wholeDiff = ctx.changed ?? [];
    if (!job.tests) {
      const bySince = wholeReached(job, sinceDiff).run;
      const byWhole = o.unrun && wholeReached(job, wholeDiff).run;
      if (o.failed) run("failed in the previous run");
      else if (byWhole) run("did not finish in the previous run and the change reaches it");
      else if (bySince) run("reached by the fix");
      else skip(o.unrun ? "did not finish in the previous run and the change does not reach it" : "passed before and the fix does not reach it");
      continue;
    }
    const failed = new Set(o.files);
    let why = "failed tests";
    let fromWhole = o.unrun;
    if (o.full) {
      // A failed group that wrote no report reruns the job's previous selection, never the whole suite; without one the
      // job falls back to the first-run selection of the whole pull request.
      const prior = ctx.previous.plan?.jobs?.[id];
      if (prior && !prior.full && Array.isArray(prior.files) && prior.files.length) {
        prior.files.filter((f) => tests.includes(f)).forEach((f) => failed.add(f));
        why = "failed without recorded test files: reruns its previous selection";
      } else {
        fromWhole = true;
        why = "failed without recorded test files: runs the first-run selection";
      }
    }
    failed.forEach((f) => candidates.push({ id, file: f, tier: TIER.failed }));
    let s = { tiers: new Map() };
    if (fromWhole) s = select(id, job, tests, wholeDiff);
    else if (config.fixScope === "failed-plus-reach") s = select(id, job, tests, sinceDiff);
    if (o.unrun && !o.failed && s.tiers.size) why = "did not finish in the previous run and the change reaches it";
    else if (!o.failed && s.tiers.size) why = "reached by the fix";
    if (failed.size || s.tiers.size) jobs[id] = { state: "run", reason: why, full: false, files: [] };
    else skip(o.unrun ? "did not finish in the previous run and the change does not reach it" : "passed before and nothing reaches it");
  }

  const cost = costOf(config.durations);
  const limit = config.firstRun.maxMinutes * 60;
  const budgetedWhole = new Set();
  if (config.reads !== null && ["reached", "fix"].includes(mode)) {
    for (const [id, job] of Object.entries(config.jobs)) {
      if (!job.covers || jobs[id].state !== "run") continue;
      const covering = { ...job, tests: job.covers };
      const files = jobTests(covering, ctx.repoFiles);
      const withoutReads = { ...index, readers: () => [] };
      const previous = mode === "fix" ? previousOutcome(job, id, ctx.previous, []) : null;
      const diffs = mode === "fix" && previous.unrun ? [diff, ctx.changed ?? []] : [diff];
      if (previous?.failed || diffs.some((d) => firstRunSelection(covering, files, withoutReads, d, config.firstRun.shared).tiers.size)) continue;
      budgetedWhole.add(id);
      candidates.push({ id, file: `whole:${id}`, tier: TIER.direct,
        seconds: job.durationSeconds ?? files.reduce((sum, file) => sum + cost(file), 0), wholeFiles: files });
    }
  }
  const { kept, over, used } = withinMinutes(candidates.filter((c) => jobs[c.id]?.state === "run"), limit, cost);
  const selected = { ...full };
  for (const [id, files] of kept) {
    if (!config.jobs[id].tests) continue;
    jobs[id].files = [...new Set(files)].sort();
    selected[id] = jobs[id].files;
  }
  for (const [id, job] of Object.entries(jobs)) {
    if (job.state === "run" && budgetedWhole.has(id) && !kept.has(id)) {
      jobs[id] = { ...job, state: "skip", reason: `whole job is over the ${config.firstRun.maxMinutes}-minute first-run limit: left for the nightly` };
    }
    if (job.state === "run" && config.jobs[id].tests && !selected[id]) {
      jobs[id] = { ...job, state: "skip", reason: `every selected test is over the ${config.firstRun.maxMinutes}-minute first-run limit: left for the nightly` };
    }
  }

  const firstRun = mode === "reached" || mode === "fix";
  let matrix;
  if (firstRun) {
    // Few runners first: a job gets another group only while its groups would each run longer than an even share of the
    // limit. Failed tests are never dropped, so a fix round over the limit may use the pull-request cap.
    const target = limit / config.firstRun.maxJobs;
    const cap = mode === "fix" ? Math.max(config.firstRun.maxJobs, config.maxTestJobs.pull_request) : config.firstRun.maxJobs;
    matrix = buildMatrix(config, jobs, selected, cap, (load) => load > target);
  } else {
    const budget = config.maxTestJobs[ctx.eventName === "pull_request" ? "pull_request" : "night"];
    matrix = buildMatrix(config, jobs, selected, budget, (load) => load >= 2 * config.minGroupSeconds);
  }

  const tested = new Set(Object.values(selected).flat());
  const sharedLeft = [...left.shared.values()]
    .map(({ file, owners }) => ({ file, owners: owners.size, left: [...owners].filter((t) => !tested.has(t)).length }))
    .sort((a, b) => b.owners - a.owners || a.file.localeCompare(b.file));
  const nightlyLeft = firstRun ? {
    limits: { jobs: config.firstRun.maxJobs, minutes: config.firstRun.maxMinutes, shared: config.firstRun.shared },
    selectedSeconds: Math.round(used),
    shared: sharedLeft,
    sharedTests: new Set([...left.shared.values()].flatMap(({ owners }) => [...owners]).filter((t) => !tested.has(t))).size,
    uncovered: [...left.uncovered].filter((f) => !left.covered.has(f)).sort(),
    overLimit: [...new Set(over)].sort(),
    global: left.global,
  } : null;
  return { mode, reason, jobs, matrix, nightly: nightlyLeft };
}

export function buildMatrix(config, jobs, selected, budget, split = (load) => load >= 2 * config.minGroupSeconds) {
  const matrix = {};
  const counts = Object.keys(selected).length ? allocateGroups(selected, budget, config.durations, split) : {};
  for (const [id, files] of Object.entries(selected)) {
    if (!files.length) { jobs[id] = { ...jobs[id], state: "skip", reason: "no test files selected" }; continue; }
    const groups = balance(files, counts[id], config.durations);
    matrix[id] = { include: groups.map((g, i) => ({ job: id, group: i + 1, groups: groups.length, name: `${config.jobs[id].name} ${i + 1}/${groups.length}`, files: g.files, seconds: g.seconds })) };
  }
  return matrix;
}

const sample = (files, n = 5) => `${files.slice(0, n).join(", ")}${files.length > n ? `, and ${files.length - n} more` : ""}`;

export function planSummary(plan) {
  const lines = [`CI plan: ${plan.mode} (${plan.reason})`, "", "| Job | State | Tests | Why |", "| --- | --- | --- | --- |"];
  for (const [id, j] of Object.entries(plan.jobs)) {
    const n = plan.matrix[id] ? plan.matrix[id].include.reduce((s, g) => s + g.files.length, 0) : 0;
    lines.push(`| ${id} | ${j.state} | ${n ? `${n}${j.full ? " (all)" : ""} in ${plan.matrix[id].include.length} groups` : "-"} | ${j.reason} |`);
  }
  const left = plan.nightly;
  if (left) {
    const groups = Object.values(plan.matrix).reduce((s, m) => s + m.include.length, 0);
    lines.push("", `First-run limit: ${left.limits.jobs} test jobs and ${left.limits.minutes} test minutes; this plan selects ${(left.selectedSeconds / 60).toFixed(1)} minutes in ${groups} test jobs.`);
    const items = [];
    if (left.sharedTests) {
      items.push(`tests that load or import a changed shared file and are not named after it (${left.sharedTests}): ${left.shared.slice(0, 3).map((s) => `${s.file}, used by ${s.owners}`).join("; ")}`);
    }
    if (left.uncovered.length) items.push(`changed files no first-run test directly covers (${left.uncovered.length}): ${sample(left.uncovered)}`);
    if (left.overLimit.length) items.push(`tests over the ${left.limits.minutes}-minute limit (${left.overLimit.length}): ${sample(left.overLimit)}`);
    if (left.global.length) items.push(`changed global inputs, which a first run does not widen to every test: ${sample(left.global, 3)}`);
    lines.push("", items.length ? "Left for the nightly full run:" : "Left for the nightly full run: nothing this change touches.");
    items.forEach((item) => lines.push(`- ${item}`));
  }
  return lines.join("\n");
}
