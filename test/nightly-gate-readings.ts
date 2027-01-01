// GitHub's job listings of nightly gate tries, built from the gate job GitHub listed for a caller's run
// (test/fixtures/nightly-gate/readings.json), for the tests of the gate and of the readers that pass over its tries.
import { readFileSync } from "node:fs";
import { CLAIM_STEP, DECIDE_STEP } from "../scripts/nightly-gate.mjs";

export type Job = {
  id: number; run_id: number; run_attempt: number; name: string; status: string; conclusion: string | null;
  steps?: { name: string; status?: string; conclusion: string | null; number?: number }[];
};

export const readings = JSON.parse(readFileSync("test/fixtures/nightly-gate/readings.json", "utf8"));

// The gate job that claimed and the caller's work job it let run.
export const [gateJob, workJob]: Job[] = readings.gateJobs.jobs;

export const claimed = (runId: number, attempt = 1): Job[] => [
  { ...gateJob, run_id: runId, run_attempt: attempt },
  { ...workJob, run_id: runId, run_attempt: attempt },
];

// A try the gate held back, as GitHub lists it: the claim step skipped by its condition, and the caller's work skipped.
export const held = (runId: number): Job[] => [
  { ...gateJob, run_id: runId, steps: gateJob.steps!.map((s) => (s.name === CLAIM_STEP ? { ...s, conclusion: "skipped" } : s)) },
  { ...workJob, run_id: runId, conclusion: "skipped", steps: [] },
];

// A gate still waiting for its turn lists no steps; the one deciding has run up to its decision step.
export const waiting = (runId: number, attempt = 1): Job[] => [
  { ...gateJob, run_id: runId, run_attempt: attempt, status: "queued", conclusion: null, steps: [] },
];
export const deciding = (runId: number, attempt = 1): Job[] => {
  const upTo = gateJob.steps!.findIndex((s) => s.name === DECIDE_STEP);
  return [{
    ...gateJob, run_id: runId, run_attempt: attempt, status: "in_progress", conclusion: null,
    steps: gateJob.steps!.slice(0, upTo + 1).map((s, i) => (i === upTo ? { ...s, status: "in_progress", conclusion: null } : s)),
  }];
};
