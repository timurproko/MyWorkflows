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
  };
  for (const [id, job] of Object.entries(jobs)) {
    normalized.jobs[id] = {
      name: job.name ?? id,
      inputs: list(job.inputs, `jobs.${id}.inputs`),
      ignore: list(job.ignore, `jobs.${id}.ignore`),
      tests: job.tests === undefined ? null : list(job.tests, `jobs.${id}.tests`),
      smoke: list(job.smoke, `jobs.${id}.smoke`),
      light: job.light === true,
      nightlyOnly: job.nightly_only === true,
      retryStep: job.retry_step,
    };
    if (job.retry_step !== undefined && (typeof job.retry_step !== "string" || !job.retry_step.trim() || !normalized.jobs[id].tests?.length || normalized.jobs[id].nightlyOnly)) {
      throw new Error(`jobs.${id}.retry_step must name the ci-record step of a PR test matrix job`);
    }
    // A misspelt value would silently put a long lane back on every pull request, so only a boolean is accepted.
    if (job.nightly_only !== undefined && typeof job.nightly_only !== "boolean") throw new Error(`jobs.${id}.nightly_only must be true or false`);
    if (normalized.jobs[id].light && normalized.jobs[id].tests) throw new Error(`jobs.${id} cannot be light and have tests`);
    if (normalized.jobs[id].light && normalized.jobs[id].nightlyOnly) throw new Error(`jobs.${id} cannot be light and nightly_only`);
  }
  return normalized;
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

export function chooseMode(config, ctx) {
  const { eventName } = ctx;
  if (eventName === "schedule") return { mode: "full", reason: "scheduled run tests everything" };
  if (eventName === "workflow_dispatch") return { mode: "full", reason: "manual dispatch tests everything" };
  if (eventName === "push") {
    if (ctx.push?.testedMode && testedModes(config.mainPush).includes(ctx.push.testedMode)) {
      return { mode: "skip", reason: `the merged pull request's green ${ctx.push.testedMode} run tested this tree` };
    }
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
  const testSet = new Set(tests);
  const owners = new Map();
  if (footprints) {
    for (const [test, sources] of Object.entries(footprints.tests)) {
      if (!testSet.has(test)) continue;
      for (const source of sources) {
        if (!owners.has(source)) owners.set(source, []);
        owners.get(source).push(test);
      }
    }
  }
  // A file a test is recorded loading belongs to the job even outside its input globs (a shared package, a helper elsewhere).
  const inScope = changed.filter((f) => owners.has(f) || ((matchesAny(f, job.inputs) || matchesAny(f, job.tests ?? [])) && !matchesAny(f, job.ignore)));
  if (!inScope.length) return { relevant: false, full: false, files: new Set() };
  if (!job.tests) return { relevant: true, full: false, files: new Set() };
  if (!footprints) return { relevant: true, full: true, files: new Set(tests) };
  const files = new Set();
  let full = false;
  for (const f of inScope) {
    if (testSet.has(f)) files.add(f);
    else if (owners.has(f)) owners.get(f).forEach((t) => files.add(t));
    else if (matchesAny(f, job.tests ?? [])) continue; // a deleted test file runs nothing
    else full = true;
  }
  // A test the footprint map has never seen has no footprint to compare, so it runs.
  for (const t of tests) if (!(t in footprints.tests)) files.add(t);
  return { relevant: true, full, files };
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

function allocateGroups(selected, budget, durations, minGroupSeconds) {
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
    // Splitting a job halves its load; stop when the halves would be shorter than a group is worth starting a runner for.
    if (!best || best.load < 2 * minGroupSeconds) break;
    counts[best.id]++;
  }
  return counts;
}

/**
 * ctx: { eventName, draft, openspecUnarchived, changed (files since the base, or null), repoFiles (tracked at head),
 *        footprints ({ tests: { file: [sources] } } or null), previous ({ failed, runId, jobs: [{ name, conclusion }],
 *        reports: [{ job, group, files }], plan ({ mode, jobs: { id: { state } } } or null), changedSince } or null),
 *        push ({ testedMode: plan mode of the merged pull request's green run, or null }) }
 * Returns { mode, reason, jobs: { id: { state, reason, full, files } }, matrix: { id: { include: [...] } } }.
 */
export function planCi(rawConfig, ctx) {
  const config = normalizeConfig(rawConfig);
  let { mode, reason } = chooseMode(config, ctx);
  const budgetKey = ctx.eventName === "pull_request" ? "pull_request" : "night";
  const budget = config.maxTestJobs[budgetKey];
  // Only these events plan a nightly_only job; a full plan from a global input or main_push does not.
  const nightly = ctx.eventName === "schedule" || ctx.eventName === "workflow_dispatch";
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
      jobs[id] = { state: "run", reason: why, full, files: [...new Set(files)].sort() };
      if (job.tests) selected[id] = jobs[id].files;
    };

    if (mode === "skip" || mode === "hold") { skip(reason); continue; }
    if (job.nightlyOnly && !nightly) { skip("nightly_only: runs only in scheduled and dispatched runs"); continue; }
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
    const o = previousOutcome(job, id, ctx.previous, tests);
    const sinceDiff = ctx.previous.changedSince ?? ctx.changed ?? [];
    const wholeDiff = ctx.changed ?? [];
    if (!job.tests) {
      const bySince = reach(job, tests, sinceDiff, ctx.footprints).relevant;
      const byWhole = o.unrun && reach(job, tests, wholeDiff, ctx.footprints).relevant;
      if (o.failed) run("failed in the previous run", []);
      else if (byWhole) run("did not finish in the previous run and the change reaches it", []);
      else if (bySince) run("reached by the fix", []);
      else skip(o.unrun ? "did not finish in the previous run and the change does not reach it" : "passed before and the fix does not reach it");
      continue;
    }
    const files = new Set(o.files);
    let full = o.full;
    let why = o.full ? "failed without recorded test files" : "failed tests";
    if (o.unrun) {
      const r = reach(job, tests, wholeDiff, ctx.footprints);
      if (r.full || (r.relevant && touchesGlobal(config, wholeDiff))) full = true;
      r.files.forEach((f) => files.add(f));
      if (r.relevant && !o.failed) why = "did not finish in the previous run and the change reaches it";
    } else if (config.fixScope === "failed-plus-reach") {
      const r = reach(job, tests, sinceDiff, ctx.footprints);
      if (r.full) { full = true; why = "a changed source file has no recorded footprint"; }
      r.files.forEach((f) => files.add(f));
      if (r.files.size && !o.failed) why = "reached by the fix";
    }
    // Smoke rides along only with a job that runs anyway: a job that passed and is not reached stays skipped.
    if (full) run(why, tests, true);
    else if (files.size) run(why, [...files, ...smoke]);
    else skip(o.unrun ? "did not finish in the previous run and the change does not reach it" : "passed before and nothing reaches it");
  }

  const matrix = buildMatrix(config, jobs, selected, budget);
  return { mode, reason, jobs, matrix };
}

export function buildMatrix(config, jobs, selected, budget) {
  const matrix = {};
  const counts = Object.keys(selected).length ? allocateGroups(selected, budget, config.durations, config.minGroupSeconds) : {};
  for (const [id, files] of Object.entries(selected)) {
    if (!files.length) { jobs[id] = { ...jobs[id], state: "skip", reason: "no test files selected" }; continue; }
    const groups = balance(files, counts[id], config.durations);
    matrix[id] = { include: groups.map((g, i) => ({ job: id, group: i + 1, groups: groups.length, name: `${config.jobs[id].name} ${i + 1}/${groups.length}`, files: g.files, seconds: g.seconds })) };
  }
  return matrix;
}

export function planSummary(plan) {
  const lines = [`CI plan: ${plan.mode} (${plan.reason})`, "", "| Job | State | Tests | Why |", "| --- | --- | --- | --- |"];
  for (const [id, j] of Object.entries(plan.jobs)) {
    const n = plan.matrix[id] ? plan.matrix[id].include.reduce((s, g) => s + g.files.length, 0) : 0;
    lines.push(`| ${id} | ${j.state} | ${n ? `${n}${j.full ? " (all)" : ""} in ${plan.matrix[id].include.length} groups` : "-"} | ${j.reason} |`);
  }
  return lines.join("\n");
}
