// Shared CI test selection. Pure functions: the caller gathers git and GitHub facts (scripts/ci-plan.mjs) and this
// module decides, per job, run or skip and which test files each matrix group runs. See docs/ci-planner.md.

export const MODES = Object.freeze(["full", "light", "hold", "fix", "reached", "skip"]);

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
  const mainPush = raw.main_push ?? "reached";
  const fixScope = raw.fix_scope ?? "failed-plus-reach";
  if (!MODE_VALUES.main_push.includes(mainPush)) throw new Error(`main_push must be ${MODE_VALUES.main_push.join(" or ")}`);
  if (!MODE_VALUES.fix_scope.includes(fixScope)) throw new Error(`fix_scope must be ${MODE_VALUES.fix_scope.join(" or ")}`);
  const normalized = {
    jobs: {},
    globalInputs: list(raw.global_inputs, "global_inputs"),
    durations: raw.durations ?? {},
    maxTestJobs: { pull_request: max.pull_request, night: max.night },
    mainPush,
    fixScope,
    openspecDir: raw.openspec_changes_dir ?? "openspec/changes",
  };
  for (const [id, job] of Object.entries(jobs)) {
    normalized.jobs[id] = {
      name: job.name ?? id,
      inputs: list(job.inputs, `jobs.${id}.inputs`),
      ignore: list(job.ignore, `jobs.${id}.ignore`),
      tests: job.tests === undefined ? null : list(job.tests, `jobs.${id}.tests`),
      smoke: list(job.smoke, `jobs.${id}.smoke`),
      light: job.light === true,
    };
    if (normalized.jobs[id].light && normalized.jobs[id].tests) throw new Error(`jobs.${id} cannot be light and have tests`);
  }
  return normalized;
}

export function chooseMode(config, ctx) {
  const { eventName } = ctx;
  if (eventName === "schedule") return { mode: "full", reason: "scheduled run tests everything" };
  if (eventName === "workflow_dispatch") return { mode: "full", reason: "manual dispatch tests everything" };
  if (eventName === "push") {
    if (ctx.push?.testedTree) return { mode: "skip", reason: "the merged pull request's green full run tested this tree" };
    if (config.mainPush === "full") return { mode: "full", reason: "main_push is full" };
    if (!ctx.changed) return { mode: "full", reason: "the merge diff is unknown" };
    return { mode: "reached", reason: "push to the default branch runs what the merge reaches" };
  }
  if (eventName !== "pull_request") throw new Error(`unsupported event ${eventName}`);
  if (ctx.draft) return { mode: "light", reason: "draft pull request runs the light jobs" };
  if (ctx.openspecUnarchived) return { mode: "hold", reason: "ready head has an unarchived OpenSpec change; finalization pushes a new head that gets the run" };
  if (ctx.previous?.failed) return { mode: "fix", reason: `previous run ${ctx.previous.runId} failed` };
  return { mode: "reached", reason: "pull request runs what its change reaches" };
}

function touchesGlobal(config, files) {
  return files.some((f) => matchesAny(f, config.globalInputs));
}

function jobTests(job, repoFiles) {
  if (!job.tests) return [];
  return repoFiles.filter((f) => matchesAny(f, job.tests) && !matchesAny(f, job.ignore));
}

// What the changed files reach in one job: { relevant, full, files }. `relevant` means some changed file belongs to
// the job; `full` means a changed source file has no recorded footprint owner, so only the whole set is safe.
function reach(job, tests, changed, footprints) {
  const inScope = changed.filter((f) => (matchesAny(f, job.inputs) || matchesAny(f, job.tests ?? [])) && !matchesAny(f, job.ignore));
  if (!inScope.length) return { relevant: false, full: false, files: new Set() };
  if (!job.tests) return { relevant: true, full: false, files: new Set() };
  if (!footprints) return { relevant: true, full: true, files: new Set(tests) };
  const testSet = new Set(tests);
  const owners = new Map();
  for (const [test, sources] of Object.entries(footprints.tests)) {
    if (!testSet.has(test)) continue;
    for (const source of sources) {
      if (!owners.has(source)) owners.set(source, []);
      owners.get(source).push(test);
    }
  }
  const files = new Set();
  let full = false;
  for (const f of inScope) {
    if (testSet.has(f)) files.add(f);
    else if (matchesAny(f, job.tests ?? [])) continue; // a deleted test file runs nothing
    else if (owners.has(f)) owners.get(f).forEach((t) => files.add(t));
    else full = true;
  }
  // A test the nightly map has never seen has no footprint to compare, so it runs.
  for (const t of tests) if (!(t in footprints.tests)) files.add(t);
  return { relevant: true, full, files };
}

function failedJobNames(job, previous) {
  return previous.failedJobs.some((n) => n === job.name || n.startsWith(`${job.name} `));
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 30;
};

// Longest-processing-time-first: each file goes to the lightest group, so group durations stay within the longest
// file of each other.
export function balance(files, count, durations) {
  const fallback = median(Object.values(durations));
  const cost = (f) => durations[f] ?? fallback;
  const groups = Array.from({ length: count }, () => ({ files: [], seconds: 0 }));
  for (const f of [...files].sort((a, b) => cost(b) - cost(a) || a.localeCompare(b))) {
    const lightest = groups.reduce((m, g) => (g.seconds < m.seconds ? g : m));
    lightest.files.push(f);
    lightest.seconds += cost(f);
  }
  return groups.filter((g) => g.files.length).map((g) => ({ files: g.files.sort(), seconds: g.seconds }));
}

function allocateGroups(selected, budget, durations) {
  const fallback = median(Object.values(durations));
  const total = (files) => files.reduce((s, f) => s + (durations[f] ?? fallback), 0);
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
    if (!best) break;
    counts[best.id]++;
  }
  return counts;
}

/**
 * ctx: { eventName, draft, openspecUnarchived, changed (files since the base, or null), repoFiles (tracked at head),
 *        footprints ({ tests: { file: [sources] } } or null), previous ({ failed, runId, failedJobs, failedFiles,
 *        changedSince } or null), push ({ testedTree }) }
 * Returns { mode, reason, jobs: { id: { state, reason, full, files } }, matrix: { id: { include: [...] } } }.
 */
export function planCi(rawConfig, ctx) {
  const config = normalizeConfig(rawConfig);
  let { mode, reason } = chooseMode(config, ctx);
  const budgetKey = ctx.eventName === "pull_request" ? "pull_request" : "night";
  const budget = config.maxTestJobs[budgetKey];
  const jobs = {};
  const selected = {};

  const diff = mode === "fix" ? (ctx.previous.changedSince ?? ctx.changed ?? []) : (ctx.changed ?? []);
  // A global input changing makes the run a full one, which is also what lets the default-branch push skip its tree.
  if ((mode === "reached" || mode === "fix") && touchesGlobal(config, diff)) { mode = "full"; reason = "a global input changed"; }

  for (const [id, job] of Object.entries(config.jobs)) {
    const tests = jobTests(job, ctx.repoFiles);
    const smoke = job.smoke.filter((f) => tests.includes(f));
    const skip = (why) => { jobs[id] = { state: "skip", reason: why, full: false, files: [] }; };
    const run = (why, files, full = false) => {
      jobs[id] = { state: "run", reason: why, full, files: [...files].sort() };
      if (job.tests) selected[id] = jobs[id].files;
    };

    if (mode === "skip" || mode === "hold") { skip(reason); continue; }
    if (mode === "light") { job.light ? run("light job", []) : skip("draft runs light jobs only"); continue; }
    if (mode === "full") { run(reason, tests, true); continue; }

    if (mode === "reached") {
      const r = reach(job, tests, diff, ctx.footprints);
      if (!r.relevant) { skip("no changed file reaches this job"); continue; }
      if (r.full) { run(ctx.footprints ? "a changed source file has no recorded footprint" : "no footprint map: running the full set", tests, true); continue; }
      run("reached by the change", [...r.files, ...smoke]);
      continue;
    }

    // fix
    const failedBefore = failedJobNames(job, ctx.previous);
    if (!job.tests) {
      const r = reach(job, tests, diff, ctx.footprints);
      failedBefore || r.relevant ? run(failedBefore ? "failed in the previous run" : "reached by the fix", []) : skip("passed before and the fix does not reach it");
      continue;
    }
    const files = new Set(smoke);
    let full = false;
    let why = "smoke";
    if (failedBefore) {
      const failed = ctx.previous.failedFiles.filter((f) => tests.includes(f));
      if (failed.length) { failed.forEach((f) => files.add(f)); why = "failed tests"; } else { full = true; why = "failed without recorded test files"; }
    }
    if (config.fixScope === "failed-plus-reach") {
      const r = reach(job, tests, diff, ctx.footprints);
      if (r.full) { full = true; why = "a changed source file has no recorded footprint"; }
      r.files.forEach((f) => files.add(f));
      if (r.files.size && !failedBefore) why = "reached by the fix";
    }
    if (full) run(why, tests, true);
    else if (files.size) run(why, files);
    else skip("nothing failed here and nothing to smoke-test");
  }

  const matrix = {};
  const counts = Object.keys(selected).length ? allocateGroups(selected, budget, config.durations) : {};
  for (const [id, files] of Object.entries(selected)) {
    if (!files.length) { jobs[id] = { ...jobs[id], state: "skip", reason: "no test files selected" }; continue; }
    const groups = balance(files, counts[id], config.durations);
    matrix[id] = { include: groups.map((g, i) => ({ job: id, group: i + 1, groups: groups.length, name: `${config.jobs[id].name} ${i + 1}/${groups.length}`, files: g.files, seconds: g.seconds })) };
  }
  return { mode, reason, jobs, matrix };
}

export function planSummary(plan) {
  const lines = [`CI plan: ${plan.mode} (${plan.reason})`, "", "| Job | State | Tests | Why |", "| --- | --- | --- | --- |"];
  for (const [id, j] of Object.entries(plan.jobs)) {
    const n = plan.matrix[id] ? plan.matrix[id].include.reduce((s, g) => s + g.files.length, 0) : 0;
    lines.push(`| ${id} | ${j.state} | ${n ? `${n}${j.full ? " (all)" : ""} in ${plan.matrix[id].include.length} groups` : "-"} | ${j.reason} |`);
  }
  return lines.join("\n");
}
