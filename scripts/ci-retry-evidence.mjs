import { notRunFiles } from "./ci-failed-reporter.mjs";

const planModes = ["reached", "full", "fix"];
const marker = "CI_RETRY_EVIDENCE_V1 ";
const chunkSize = 2048;
const maxChunks = 1024;
const id = (v) => Number.isSafeInteger(v) && v > 0;
const entries = (value) => value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value) : [];

// The failed tests a report names, or none for a report written before reports named them.
export const namedTests = (report) => (Array.isArray(report?.tests) ? report.tests : [])
  .filter((t) => typeof t?.file === "string" && typeof t.name === "string").map(({ file, name }) => ({ file, name }));

// null means the artifact is unavailable; undefined means GitHub showed contradictory provenance. `before` gives the
// time an eligible artifact predates; it is asked only once GitHub lists one.
export function readRetryArtifact({ read, loadArtifact }, runId, name, file, before = () => Infinity) {
  const path = `actions/runs/${runId}/artifacts?name=${encodeURIComponent(name)}&per_page=2`;
  const find = () => {
    const listed = read(path);
    if (listed.total_count === 0 && listed.artifacts?.length === 0) return null;
    const artifact = listed.artifacts?.[0];
    if (listed.total_count === 1 && listed.artifacts?.length === 1 && artifact?.name === name && id(artifact.id)
      && Date.parse(artifact.created_at) < before()) return artifact;
  };
  const first = find();
  if (!first) return first;
  if (first.expired === true) return null;
  if (first.expired !== false) return undefined;
  const document = loadArtifact(runId, name, file);
  const last = find();
  // The download is by name; never use a document that could have come from a replacement.
  if (last === null) return null;
  if (last?.id !== first.id) return undefined;
  return last.expired === false ? document ?? null : last.expired === true ? null : undefined;
}

export function captureRetryEvidence(client, plan, needs, ignore) {
  const { env, read } = client;
  if (env.GITHUB_EVENT_NAME !== "pull_request" || env.GITHUB_RUN_ATTEMPT !== "1"
    || !id(Number(env.GITHUB_RUN_ID))) return null;
  plan = JSON.parse(plan);
  needs = JSON.parse(needs);
  if (!planModes.includes(plan?.mode) || !Array.isArray(plan.retryJobs)
    || ignore.some((key) => needs?.[key]?.result !== "success")) return null;
  // A job GitHub never gave a hosted runner is cancelled and leaves no report; its retry needs only the plan.
  const failed = new Set(plan.retryJobs.filter((key) => plan.jobs?.[key]?.state === "run"
    && ["failure", "cancelled"].includes(needs?.[key]?.result)));
  if (!failed.size) return null;

  const runId = Number(env.GITHUB_RUN_ID);
  const artifact = (name, file) => readRetryArtifact(client, runId, name, file);
  const original = artifact("ci-plan", "ci-plan.json");
  const jobs = entries(original?.jobs);
  if (original?.version !== 1 || original.mode !== plan.mode || jobs.length !== Object.keys(plan.jobs).length
    || jobs.some(([key, job]) => !Object.hasOwn(plan.jobs, key) || job?.state !== plan.jobs[key]?.state
      || !Array.isArray(job.files) || job.files.some((file) => typeof file !== "string"))) return null;

  const reports = [];
  const seen = new Set();
  for (let page = 1; ; page++) {
    const { artifacts, total_count } = read(`actions/runs/${runId}/artifacts?per_page=100&page=${page}`);
    if (!Array.isArray(artifacts) || artifacts.length !== Math.max(0, Math.min(100, total_count - (page - 1) * 100))) return null;
    for (const { name } of artifacts) {
      const match = /^failed-tests-([\w-]+)-([1-9]\d*)$/.exec(name);
      if (!match || !failed.has(match[1])) continue;
      if (seen.has(name)) return null;
      seen.add(name);
      const report = artifact(name, "failed-tests.json");
      if (report?.version !== 1 || report.job !== match[1] || String(report.group) !== match[2]
        || !Array.isArray(report.files) || report.files.some((file) => typeof file !== "string") || !report.files.length) continue;
      const { version, job, group, files } = report;
      const notRun = [...notRunFiles(report)];
      reports.push([name, { version, job, group, files, tests: namedTests(report), ...(notRun.length ? { stopped: { not_run: notRun } } : {}) }]);
    }
    if (page * 100 >= total_count) break;
  }
  return { runId, attempt: 1, plan: { version: 1, mode: original.mode,
    jobs: Object.fromEntries(jobs.map(([key, { state, files }]) => [key, { state, files }])) }, reports: Object.fromEntries(reports) };
}

export function retryEvidenceLines(evidence) {
  const data = Buffer.from(JSON.stringify(evidence)).toString("base64");
  const count = Math.ceil(data.length / chunkSize);
  if (count > maxChunks) throw new Error("first-attempt retry evidence exceeds the log limit");
  // Keep each numbered line below the runner's line limit and the payload out of workflow-command syntax.
  return Array.from({ length: count }, (_, i) => `${marker}${i + 1}/${count} ${data.slice(i * chunkSize, (i + 1) * chunkSize)}`);
}

// null means the log holds no evidence record; undefined means its records are incomplete, malformed or for another run.
export function readRetryEvidence(log, runId) {
  const parts = [];
  let count;
  for (const line of log.split(/\r?\n/)) {
    const text = line.replace(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z /, "");
    if (!text.startsWith(marker)) continue;
    const match = /^([1-9]\d*)\/([1-9]\d*) ([A-Za-z0-9+/]+={0,2})$/.exec(text.slice(marker.length));
    if (!match) return undefined;
    const [, index, total, data] = match;
    count ??= Number(total);
    if (count > maxChunks || Number(total) !== count || Number(index) !== parts.length + 1
      || Number(index) > count || data.length > chunkSize) return undefined;
    parts.push(data);
  }
  if (!parts.length) return null;
  if (parts.length !== count) return undefined;
  const encoded = parts.join("");
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.toString("base64") !== encoded) return undefined;
  try {
    const evidence = JSON.parse(bytes.toString("utf8"));
    return evidence?.runId === runId && evidence.attempt === 1 ? evidence : undefined;
  } catch {
    return undefined;
  }
}
