import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { loadBaseLabels } from "../scripts/repository-labels.mjs";
import { reconcileReadyLabel, readinessProtection, deliverable } from "../scripts/ready-label.mjs";
import { coveredApproval, selectApproval, READY_RECORD } from "../scripts/ready-label-policy.mjs";
import replay from "./fixtures/ready-label/xrbuild-34-unprotected.json";
import private403 from "./fixtures/ready-label/private-readiness-403.json";
import { automationMain, runLabelAutomation } from "../scripts/run-label-automation.mjs";
import { captureReadyEvidence, PUSH_RECORD } from "../scripts/ready-label-capture.mjs";
import { createLabelApi } from "../scripts/label-api.mjs";

const repository = "owner/repo", head = "a".repeat(40), next = "b".repeat(40), botLogin = "delivery[bot]", at = "2026-12-03T09:00:00Z";
async function fixture(repository = "owner/repo") {
  const manifest = await loadBaseLabels();
  const pull: any = { number: 1, node_id: "PR_ID", state: "open", draft: false, merged: false, mergeable: true,
    updated_at: at, head: { sha: head, ref: "feature/work", repo: { full_name: repository } },
    base: { sha: next, ref: "main", repo: { full_name: repository } }, body: "complete body" };
  let serial = 10;
  const labels = [manifest.labels["review-approved"].name, "unrelated"];
  const events: any[] = [{ id: 1, event: "labeled", created_at: at, actor: { login: "owner" }, label: { name: manifest.labels["review-approved"].name } }];
  const reviews: any[] = [], comments: any[] = [];
  const runs: any[] = [{ id: 1, name: "CI required", head_sha: head, started_at: at, status: "completed", conclusion: "success", app: { id: 42 } }];
  const statuses: any[] = [];
  const merge = { value: null as string | null };
  const event: any = { action: "labeled", repository: { full_name: repository }, sender: { login: "owner" }, label: { name: manifest.labels["review-approved"].name }, pull_request: structuredClone(pull) };
  const api = vi.fn(async (method: string, route: string, body?: any): Promise<any> => {
    const path = route.replace(`repos/${repository}`, "");
    if (method === "POST" && path === "graphql") return { data: { repository: { nameWithOwner: repository, pullRequest: {
      number: 1, state: pull.state === "open" ? "OPEN" : "CLOSED", isDraft: pull.draft, headRefOid: pull.head.sha, baseRefName: pull.base.ref,
      mergeable: pull.mergeable === false ? "CONFLICTING" : "MERGEABLE",
      // Generated GitHub evidence for ordinary lifecycle tests. The #124 fixture
      // separately fixes CLEAN independently of a later red dispatch attempt.
      mergeStateStatus: merge.value ?? (runs[0]?.status === "completed" && runs[0]?.conclusion === "success" ? "CLEAN" : "BLOCKED"),
    } } } };
    if (method === "GET") {
      if (path === "/pulls/1") return structuredClone(pull);
      if (path.startsWith("/labels/")) return Object.values(manifest.labels).find((label: any) => label.name === decodeURIComponent(path.slice("/labels/".length)));
      if (path.includes("/labels?")) return labels.map(name => ({ name }));
      if (path.includes("/events?")) return structuredClone(events);
      if (path.includes("/reviews?")) return structuredClone(reviews);
      if (path.includes("/comments?")) return structuredClone(comments);
      if (path.includes("/permission")) return { permission: "write" };
      if (path.includes("/check-runs?")) return { check_runs: structuredClone(runs) };
      if (path.includes("/statuses?")) return structuredClone(statuses);
      if (path.startsWith("/commits/")) return { sha: pull.head.sha, author: { login: "owner" }, committer: { login: "owner" }, parents: [{ sha: head }] };
    }
    if (method === "POST" && path.endsWith("/comments")) { comments.push({ id: ++serial, user: { type: "Bot", login: botLogin }, ...body }); return comments.at(-1); }
    if (method === "DELETE" && path.includes("/labels/")) {
      const name = decodeURIComponent(path.split("/labels/")[1]); labels.splice(labels.indexOf(name), 1);
      events.push({ id: ++serial, event: "unlabeled", actor: { login: botLogin }, created_at: "2026-12-03T10:00:00Z", label: { name } }); return {};
    }
    if (method === "POST" && path.endsWith("/labels")) {
      for (const name of body.labels) if (!labels.includes(name)) { labels.push(name); events.push({ id: ++serial, event: "labeled", actor: { login: botLogin }, created_at: "2026-12-03T10:00:00Z", label: { name } }); } return {};
    }
    throw new Error(`unexpected ${method} ${path}`);
  });
  const protection = vi.fn(async () => ({ status: "aligned", branch: "main", unknown: [], expectedChecks: ["CI required"], requiredChecks: [{ context: "CI required", integration_id: 42 }] }));
  const options = { repository, number: 1, api, manifest, event, botLogin, appSlug: "delivery", validateDelivery: vi.fn(async () => true), protection };
  const reconcile = (extra = {}) => reconcileReadyLabel({ ...options, ...extra });
  const name = (key: string) => manifest.labels[key].name;
  return { pull, labels, events, reviews, comments, runs, statuses, event, api, protection, options, reconcile, name, merge };
}

async function unprotectedReplay() {
  const f = await fixture(replay.repository);
  f.labels.splice(0); f.events.splice(0);
  f.pull.number = 1; // Generated open/deliverable state, not PR 34's historical review state.
  f.pull.head.sha = replay.head;
  f.runs.splice(0, f.runs.length, ...structuredClone(replay.checks));
  f.protection.mockResolvedValue({ status: "aligned", branch: "main", unknown: [], expectedChecks: [], requiredChecks: [] });
  const original = f.api.getMockImplementation()!;
  f.api.mockImplementation(async (method, route, body) => {
    const path = route.replace(`repos/${replay.repository}`, "");
    if (method === "GET" && path === `/actions/runs/${replay.ciRun.id}`) return structuredClone(replay.ciRun);
    if (method === "GET" && path === `/actions/runs/${replay.ciRun.id}/attempts/1/jobs?per_page=100&page=1`) return structuredClone(replay.ciJobs);
    return original(method, route, body);
  });
  return f;
}

describe("open-PR stage continuity", () => {
  async function observe(f: Awaited<ReturnType<typeof fixture>>, extra: any = {}) {
    const original = f.api.getMockImplementation()!;
    const history: string[][] = [];
    f.api.mockClear();
    f.api.mockImplementation(async (method, path, body) => {
      const value = await original(method, path, body);
      if (["POST", "DELETE"].includes(method) && path.includes("/issues/1/labels")) {
        history.push([...f.labels]);
        if (f.pull.state === "open") expect(f.labels.some(label => Object.values(f.options.manifest.labels)
          .some((role: any) => [role.name, ...role.previousNames].includes(label)))).toBe(true);
      }
      return value;
    });
    const result = await f.reconcile({ event: undefined, ...extra });
    return { result, history };
  }
  it("adds Ready before removing Approved and preserves unrelated labels", async () => {
    const f = await fixture();
    const { history } = await observe(f);
    expect(history[0]).toEqual([f.name("review-approved"), "unrelated", f.name("merge-ready")]);
    expect(history.at(-1)).toEqual(["unrelated", f.name("merge-ready")]);
  });
  it.each(["review-approved", "under-review", "review-changes-needed"])("adds %s before withdrawing sole Ready", async stage => {
    const f = await fixture(); await f.reconcile();
    if (stage === "review-approved") f.runs[0].status = "queued";
    if (stage === "review-changes-needed") { f.pull.head.sha = next; f.runs[0].status = "queued"; }
    if (stage === "under-review") {
      f.labels.push(f.name(stage));
      f.events.push({ id: 100, event: "labeled", actor: { login: "owner" }, created_at: "2026-12-03T11:00:00Z", label: { name: f.name(stage) } });
    }
    await observe(f);
    expect(f.labels).toEqual(["unrelated", f.name(stage)]);
  });
  it.each(["synchronize", "converted_to_draft", "dismissed"])("keeps a stage during early %s withdrawal", async action => {
    const f = await fixture(); await f.reconcile();
    await observe(f, { event: { action } });
    const calls = f.api.mock.calls.filter(([method, path]) => method !== "GET" && path.includes("/issues/1/labels"));
    const deletion = calls.findIndex(([method]) => method === "DELETE");
    expect(calls.slice(0, deletion).some(([method, , body]) => method === "POST" && body.labels?.includes(f.name("review-changes-needed")))).toBe(true);
  });
  it("keeps Approved if the replacement Ready addition fails", async () => {
    const f = await fixture(), original = f.api.getMockImplementation()!;
    f.api.mockImplementation(async (method, path, body) => {
      if (method === "POST" && body?.labels) throw new Error("addition refused");
      return original(method, path, body);
    });
    await expect(f.reconcile({ event: undefined })).rejects.toThrow("addition refused");
    expect(f.labels).toEqual([f.name("review-approved"), "unrelated"]);
    expect(f.api.mock.calls.some(([method]) => method === "DELETE")).toBe(false);
  });
  it("retains the replacement when old-stage removal fails", async () => {
    const f = await fixture(), original = f.api.getMockImplementation()!;
    f.api.mockImplementation(async (method, path, body) => {
      if (method === "DELETE") throw new Error("removal refused");
      return original(method, path, body);
    });
    await expect(f.reconcile({ event: undefined })).rejects.toThrow("removal refused");
    expect(f.labels).toContain(f.name("review-approved"));
  });
  it("compensates a changed head after Ready addition without an empty stage", async () => {
    const f = await fixture(), original = f.api.getMockImplementation()!;
    f.api.mockImplementation(async (method, path, body) => {
      const value = await original(method, path, body);
      if (method === "POST" && body?.labels?.includes(f.name("merge-ready"))) f.pull.head.sha = next;
      return value;
    });
    const { result } = await observe(f);
    expect(result).toMatchObject({ disposition: "changed-after-label" });
    expect(f.labels).toEqual([f.name("review-approved"), "unrelated"]);
  });
  it("restores Build before compensating Ready when the head changes after old-stage removal", async () => {
    const f = await fixture(), original = f.api.getMockImplementation()!;
    f.api.mockImplementation(async (method, path, body) => {
      const value = await original(method, path, body);
      if (method === "DELETE" && path.endsWith(encodeURIComponent(f.name("review-approved")))) f.pull.head.sha = next;
      return value;
    });
    const { result, history } = await observe(f);
    expect(result).toMatchObject({ disposition: "changed-after-label" });
    expect(history).toContainEqual(["unrelated", f.name("merge-ready"), f.name("review-changes-needed")]);
    expect(f.labels).toEqual(["unrelated", f.name("review-changes-needed")]);
  });
  it("keeps a conservative stage after a denied evidence read when Ready was sole stage", async () => {
    const f = await fixture(); f.labels.splice(0, 1, f.name("merge-ready"));
    const readApi = async () => { throw Object.assign(new Error("denied"), { status: 403 }); };
    const { result } = await observe(f, { readApi });
    expect(result.disposition).toBe("readiness-unavailable");
    expect(f.labels).toEqual(["unrelated", f.name("review-changes-needed")]);
  });
  it("moves a historic alias to the current stage without dropping all roles", async () => {
    const f = await fixture();
    f.labels.splice(0, 1, f.options.manifest.labels["review-approved"].previousNames[0]);
    await observe(f);
    expect(f.labels).toEqual(["unrelated", f.name("merge-ready")]);
  });
  it("closed PR cleanup intentionally leaves no stage", async () => {
    const f = await fixture(); f.pull.state = "closed";
    await observe(f);
    expect(f.labels).toEqual(["unrelated"]);
  });
});

describe("capture before queued live-state evaluation", () => {
  it("captures immutable approval once before a later head/pending/closure wake-up", async () => {
    const f = await fixture();
    const options = { ...f.options, sourceId: 10 };
    await captureReadyEvidence(options); await captureReadyEvidence(options);
    expect(f.comments).toHaveLength(1); expect(f.comments[0].body).toContain(head);
    f.pull.head.sha = next; f.runs[0].head_sha = next; f.runs[0].status = "queued";
    expect(await f.reconcile({ event: { action: "completed" }, liveState: true, captureEvidence: false })).toMatchObject({ disposition: "review-changes-needed" });
    expect(f.comments).toHaveLength(1); expect(f.comments[0].body).not.toContain(next);
    f.pull.state = "closed";
    await f.reconcile({ event: { action: "completed" }, liveState: true, captureEvidence: false });
    expect(f.labels).toEqual(["unrelated"]);
  });
  it("a captured push cannot finish an active Review when completion arrives after synchronize", async () => {
    const f = await fixture(); f.labels.splice(0, f.labels.length, f.name("under-review"));
    f.events[0].label.name = f.name("under-review"); f.runs[0].status = "queued";
    const event = { ...f.event, action: "synchronize", pull_request: { ...structuredClone(f.pull), updated_at: "2026-12-03T11:00:00Z" } };
    await captureReadyEvidence({ ...f.options, event, sourceId: 10 });
    expect(f.comments[0].body).toContain(PUSH_RECORD);
    expect(await f.reconcile({ event: undefined, liveState: true, captureEvidence: false })).toMatchObject({ disposition: "under-review" });
    f.runs[0].status = "completed";
    expect(await f.reconcile({ event: undefined, liveState: true, captureEvidence: false })).toMatchObject({ disposition: "under-review" });
    expect(f.labels).toContain(f.name("under-review"));
    f.reviews.push({ id: 200, state: "APPROVED", submitted_at: "2026-12-03T12:00:00Z", commit_id: head, user: { login: "owner" } });
    expect(await f.reconcile({ event: undefined, liveState: true, captureEvidence: false })).toMatchObject({ disposition: "merge-ready" });
  });
  it("retries a changed final snapshot with no subsequent event", async () => {
    const f = await fixture(); f.events.splice(0); f.labels.splice(0);
    const original = f.api.getMockImplementation()!; let pulls = 0;
    f.api.mockImplementation(async (method, path, body) => {
      if (path.endsWith("/pulls/1") && ++pulls === 3) f.pull.body = "new complete body";
      return original(method, path, body);
    });
    const sleep = vi.fn(async () => {});
    expect(await f.reconcile({ event: undefined, liveState: true, retryChanged: true, sleep })).toMatchObject({ disposition: "merge-ready" });
    expect(sleep).toHaveBeenCalledOnce(); expect(f.labels).toEqual([f.name("merge-ready")]);
  });
  it("persistent churn exhausts bounded retries visibly without Ready", async () => {
    const f = await fixture(); f.events.splice(0); f.labels.splice(0);
    const original = f.api.getMockImplementation()!; let pulls = 0;
    f.api.mockImplementation(async (method, path, body) => {
      if (path.endsWith("/pulls/1")) f.pull.body = `changed ${++pulls}`;
      return original(method, path, body);
    });
    const sleep = vi.fn(async () => {});
    await expect(f.reconcile({ event: undefined, retryChanged: true, sleep })).rejects.toThrow("retry budget exhausted");
    expect(sleep).toHaveBeenCalledTimes(2); expect(f.labels).not.toContain(f.name("merge-ready"));
  });
  it("refused evidence retains credential/rate metadata and cleanup never certifies with the App", async () => {
    const f = await fixture(); f.labels.push(f.name("merge-ready"));
    const report = vi.fn();
    const reader = createLabelApi({ credentialRole: "readiness-evidence", token: "never-log-me", report,
      request: async () => ({ status: 403, headers: { "x-ratelimit-remaining": "17", "x-ratelimit-resource": "core", "x-github-request-id": "ABC:123" }, body: '{"message":"not logged"}' }) });
    const result = await f.reconcile({ event: undefined, readApi: reader });
    expect(result).toMatchObject({ disposition: "readiness-unavailable", reason: expect.stringContaining("credential=readiness-evidence") });
    expect(result.reason).toContain("x-ratelimit-remaining=17"); expect(result.reason).toContain("x-github-request-id=ABC:123");
    expect(result.reason).not.toContain("never-log-me"); expect(f.labels).not.toContain(f.name("merge-ready"));
    expect(f.api.mock.calls.every(([, path]) => path.includes("/labels") || path.endsWith("/pulls/1"))).toBe(true);
  });
  it("a secondary-limit pause cannot replay a Ready addition after fresh state becomes draft", async () => {
    const f = await fixture(); f.events.splice(0); f.labels.splice(0); let additions = 0;
    const writer = createLabelApi({ credentialRole: "delivery-app", report: vi.fn(), random: () => 0,
      sleep: async () => { f.pull.draft = true; },
      request: async ({ method, path, body }) => {
        if (method === "POST" && path.endsWith("/labels")) { additions++; return { status: 403, body: '{"message":"secondary rate limit"}' }; }
        return { status: 200, body: await f.api(method, path, body) };
      },
    });
    await expect(f.reconcile({ event: undefined, api: writer, readApi: f.api })).rejects.toMatchObject({ status: 403 });
    expect(additions).toBe(1); expect(f.labels).not.toContain(f.name("merge-ready"));
  });
  it("UNKNOWN retries shortly, then qualifies without another event", async () => {
    const f = await fixture(); f.events.splice(0); f.labels.splice(0);
    const original = f.api.getMockImplementation()!; let states = 0;
    f.api.mockImplementation(async (method, path, body) => {
      const value = await original(method, path, body);
      if (path === "graphql" && ++states <= 4) value.data.repository.pullRequest.mergeStateStatus = "UNKNOWN";
      return value;
    });
    const sleep = vi.fn(async () => {});
    expect(await f.reconcile({ event: undefined, retryChanged: true, sleep })).toMatchObject({ disposition: "merge-ready" });
    expect(sleep).toHaveBeenCalledWith(1000);
  });
  it("persistent UNKNOWN exhausts short retries without certifying Ready", async () => {
    const f = await fixture(); f.events.splice(0); f.labels.splice(0); f.merge.value = "UNKNOWN";
    const sleep = vi.fn(async () => {});
    expect(await f.reconcile({ event: undefined, sleep })).toMatchObject({ disposition: "review-changes-needed", mergeStateUnknown: true });
    expect(sleep).toHaveBeenCalledTimes(2); expect(f.labels).not.toContain(f.name("merge-ready"));
  });
  it("a late old-head completion still evaluates the current head without repeating settled label writes", async () => {
    const f = await fixture(); f.events.splice(0); f.labels.splice(0); f.pull.head.sha = next; f.runs[0].head_sha = next;
    const original = f.api.getMockImplementation()!;
    f.api.mockImplementation(async (method, path, body) => path.endsWith("/actions/runs/99") ? { head_sha: head, status: "completed" } : original(method, path, body));
    const writerOptions = { liveState: true, captureEvidence: false };
    expect(await f.reconcile({ ...writerOptions, event: { action: "edited", pull_request: structuredClone(f.pull) } })).toMatchObject({ disposition: "merge-ready", head: next });
    expect(f.labels).toEqual([f.name("merge-ready")]);
    f.api.mockClear();
    expect(await f.reconcile({ ...writerOptions, event: { action: "completed", workflow_run: { id: 99 } } })).toMatchObject({ disposition: "merge-ready", head: next });
    expect(f.labels).toEqual([f.name("merge-ready")]);
    expect(f.api.mock.calls.some(([method, path]) => method !== "GET" && path !== "graphql")).toBe(false);
  });
});

describe("head-bound readiness", () => {
  it("distinguishes unknown protection, non-default targets and named pending contexts", async () => {
    const f = await fixture(); await f.reconcile();
    const aligned = await f.protection();
    f.protection.mockResolvedValue({ status: "unknown", branch: "main", unknown: ["effective protection: HTTP 403"], requiredChecks: [], expectedChecks: [] });
    expect(await f.reconcile({ event: undefined })).toMatchObject({ reason: "protection unknown: effective protection: HTTP 403" });
    f.protection.mockResolvedValue(aligned); f.pull.base.ref = "release";
    expect(await f.reconcile({ event: undefined })).toMatchObject({ reason: 'non-default target "release"; default is "main"' });
    f.pull.base.ref = "main"; f.runs[0].status = "queued";
    expect(await f.reconcile({ event: undefined })).toMatchObject({ reason: 'GitHub merge state BLOCKED' });
  });
  it.each(["edited", "synchronize"])("re-approval after an uncovered push defers an older queued %s despite a prior record", async action => {
    const f = await fixture();
    await f.reconcile(); // Review round 1 persists approval for A.
    expect(f.comments).toHaveLength(1);
    f.pull.head.sha = next; f.runs[0].head_sha = next; f.runs[0].status = "queued";
    const pushed = { action: "synchronize", pull_request: { ...structuredClone(f.pull), updated_at: "2026-12-03T11:00:00Z" } };
    expect(await f.reconcile({ event: pushed })).toMatchObject({ disposition: "review-changes-needed" });
    // Review round 2 approves B; its labeled webhook has not reached the queue.
    f.events.push({ id: 100, event: "labeled", actor: { login: "owner" }, created_at: "2026-12-03T12:00:00Z", label: { name: f.name("review-approved") } });
    f.labels.splice(0, f.labels.length, f.name("review-approved"));
    f.api.mockClear();
    const queued = action === "synchronize" ? pushed : { action };
    expect(await f.reconcile({ event: queued })).toMatchObject({ disposition: "awaiting-approval-capture" });
    expect(f.labels).toEqual([f.name("review-approved")]);
    expect(f.comments).toHaveLength(1); expect(f.comments[0].body).toContain(head);
    expect(f.api.mock.calls.every(([method, route]) => method === "GET" || route === "graphql")).toBe(true);
    const fresh = { ...f.event, pull_request: { ...structuredClone(f.pull), updated_at: "2026-12-03T12:00:00Z" } };
    expect(await f.reconcile({ event: fresh })).toMatchObject({ disposition: "review-approved" });
    expect(f.comments).toHaveLength(2); expect(f.comments[1].body).toContain(next);
    expect(await f.reconcile({ event: fresh })).toMatchObject({ disposition: "review-approved" });
    expect(f.comments).toHaveLength(2);
    // Once the latest source is captured, another human head cannot defer on it.
    f.pull.head.sha = "c".repeat(40); f.runs[0].head_sha = f.pull.head.sha;
    expect(await f.reconcile({ event: { action: "edited" } })).toMatchObject({ disposition: "review-changes-needed" });
    expect(f.labels).toEqual([f.name("review-changes-needed")]);
  });
  it("an uncaptured re-assertion does not defer a still-covering older approval", async () => {
    const f = await fixture(); await f.reconcile();
    f.runs[0].status = "queued";
    f.events.push({ id: 100, event: "labeled", actor: { login: "owner" }, created_at: "2026-12-03T12:00:00Z", label: { name: f.name("review-approved") } });
    f.labels.splice(0, f.labels.length, f.name("review-approved")); f.api.mockClear();
    expect(await f.reconcile({ event: { action: "edited" } })).toMatchObject({ disposition: "review-approved" });
    expect(f.comments).toHaveLength(1);
    expect(f.api.mock.calls.every(([method, route]) => method === "GET" || route === "graphql")).toBe(true);
  });
  it("zero required contexts still need successful nonempty current-head evidence", async () => {
    const f = await unprotectedReplay();
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "merge-ready", reason: expect.stringContaining("satisfied") });
    f.runs[0].status = "queued";
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-changes-needed", reason: expect.stringContaining("pending") });
    f.runs.splice(0);
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-changes-needed", reason: expect.stringContaining("no head check/status evidence") });
    f.protection.mockResolvedValue({ status: "unknown", branch: "main", unknown: ["effective protection: HTTP 403"], expectedChecks: [], requiredChecks: [] });
    expect(await f.reconcile({ event: undefined })).toMatchObject({ reason: expect.stringContaining("protection unknown") });
  });
  it("proves private protection absence, then reports the exact forbidden head check read without a red advisory result", async () => {
    const f = await unprotectedReplay(); f.pull.head.sha = private403.head;
    f.labels.push(f.name("merge-ready"), "unrelated");
    const reader = vi.fn(async (method, route) => {
      const prefix = `repos/${private403.repository}`;
      if (route === prefix) return { default_branch: "main" };
      if (route.includes("/rules/branches/") || route.endsWith("/protection") || route === private403.reconstructedXrbuildUncaughtRequest) {
        throw Object.assign(new Error("forbidden evidence"), { status: 403 });
      }
      if (route === `${prefix}/branches/main`) return private403.branch;
      if (method === "POST" && route === "graphql") return private403.graphql;
      return f.api(method, route);
    });
    const result = await f.reconcile({ event: undefined, readApi: reader, protection: readinessProtection });
    expect(result).toEqual({ disposition: "readiness-unavailable", reason: `readiness evidence unavailable: GET ${private403.reconstructedXrbuildUncaughtRequest} (HTTP 403); no Ready certification` });
    expect(reader.mock.calls.some(([, route]) => route === "graphql")).toBe(true);
    expect(f.labels).toEqual(["unrelated", f.name("review-changes-needed")]);
    expect(f.api.mock.calls.some(([, route]) => route.includes("/check-runs"))).toBe(false); // No writer certification fallback.
    const report = vi.fn();
    expect(await automationMain({ api: reader, manifest: f.options.manifest, report,
      environment: { GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: private403.repository, GITHUB_EVENT_NAME: "pull_request_target",
        LABELS_OPERATION: "ready", LABELS_APP_SLUG: "delivery", LABELS_APP_TOKEN: "token", GH_TOKEN: "token", READINESS_PR_NUMBER: "1" },
      event: { repository: { full_name: private403.repository }, action: "edited", pull_request: structuredClone(f.pull) },
    })).toBe(0);
    expect(report).toHaveBeenCalledWith(expect.stringContaining(`::notice::Readiness could not be decided`));
    expect(report).toHaveBeenCalledWith(expect.stringContaining(private403.reconstructedXrbuildUncaughtRequest));
  });
  it("older Contents-only evidence can clear stale Ready without retrying its forbidden PR read with the writer", async () => {
    const f = await fixture(); f.labels.push(f.name("merge-ready"));
    const reader = async () => { throw Object.assign(new Error("missing PR read"), { status: 403 }); };
    const result = await f.reconcile({ event: undefined, readApi: reader });
    expect(result).toMatchObject({ disposition: "readiness-unavailable", reason: expect.stringContaining("GET repos/owner/repo/pulls/1 (HTTP 403)") });
    expect(f.labels).not.toContain(f.name("merge-ready"));
    expect(f.api.mock.calls.every(([, route]) => route.includes("/labels") || route.endsWith("/pulls/1"))).toBe(true);
  });
  it("does not hide a cleanup write refusal behind evidence unavailability", async () => {
    const f = await fixture(); f.labels.push(f.name("merge-ready"));
    const original = f.api.getMockImplementation()!;
    f.api.mockImplementation(async (method, route, body) => {
      if (method === "DELETE") throw Object.assign(new Error("App label write denied"), { status: 403 });
      return original(method, route, body);
    });
    const reader = async () => { throw Object.assign(new Error("evidence denied"), { status: 403 }); };
    await expect(f.reconcile({ event: undefined, readApi: reader })).rejects.toThrow("App label write denied");
  });
  it("does not classify malformed unprotected check evidence as an unavailable permission read", async () => {
    const f = await fixture();
    f.protection.mockResolvedValue({ status: "aligned", branch: "main", unknown: [], expectedChecks: [], requiredChecks: [] });
    const reader = async (method, route) => route.includes("/check-runs?") ? { check_runs: null } : f.api(method, route);
    await expect(f.reconcile({ event: undefined, readApi: reader })).rejects.toThrow("invalid readiness pagination");
  });
  it.each([401, 404, 429, 500])("does not hide an unexpected evidence HTTP %s", async status => {
    const f = await fixture();
    const reader = async (method, route) => {
      if (route.endsWith("/pulls/1")) throw Object.assign(new Error("real error"), { status });
      return f.api(method, route);
    };
    await expect(f.reconcile({ event: undefined, readApi: reader })).rejects.toThrow("real error");
  });
  it("does not read producer evidence or relax skipped checks when actual required contexts exist", async () => {
    const f = await fixture();
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "merge-ready" });
    f.runs[0].conclusion = "skipped";
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-changes-needed", reason: expect.stringContaining("GitHub merge state BLOCKED") });
    expect(f.api.mock.calls.some(([, path]) => path.includes("/actions/"))).toBe(false);
  });
  it("cannot certify evaluator-only success and reports a denied CI producer", async () => {
    // A denied evidence read cannot fall back to the writer credential.
    const g = await unprotectedReplay();
    const reader = async (method, route) => {
      if (route.includes("/actions/")) throw Object.assign(new Error("forbidden producer"), { status: 403 });
      return g.api(method, route);
    };
    expect(await g.reconcile({ event: undefined, readApi: reader })).toMatchObject({ disposition: "readiness-unavailable",
      reason: `readiness evidence unavailable: GET repos/${replay.repository}/actions/runs/${replay.ciRun.id} (HTTP 403); no Ready certification` });
    const h = await unprotectedReplay();
    h.runs.splice(0, h.runs.length, ...h.runs.filter(run => run.name.startsWith("delivery /")));
    expect(await h.reconcile({ event: undefined })).toMatchObject({ disposition: "review-changes-needed", reason: expect.stringContaining("no verified successful") });
  });
  it("drops readiness if producer provenance changes before label assignment", async () => {
    const f = await unprotectedReplay();
    let producerReads = 0;
    const reader = async (method, route) => {
      const value = await f.api(method, route);
      if (route.endsWith(`/actions/runs/${replay.ciRun.id}`) && ++producerReads > 1) value.path = ".github/workflows/delivery.yml";
      return value;
    };
    expect(await f.reconcile({ event: undefined, readApi: reader })).toMatchObject({ disposition: "changed-before-label" });
    expect(f.labels).not.toContain(f.name("merge-ready"));
  });
  it("the replay still needs finished delivery and never labels the actual closed PR Ready", async () => {
    const f = await unprotectedReplay();
    f.options.validateDelivery.mockResolvedValue(false);
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-changes-needed", reason: "incomplete delivery" });
    f.options.validateDelivery.mockResolvedValue(true); f.pull.draft = true;
    expect(await f.reconcile({ event: undefined })).toMatchObject({ reason: "draft pull request" });
    f.pull.draft = false;
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "merge-ready" });
    f.pull.state = "closed"; f.pull.merged = true;
    await f.reconcile({ event: undefined });
    expect(f.labels).not.toContain(f.name("merge-ready"));
  });
  it("captures Crew's exact event head, replaces Approved with Ready and retries idempotently", async () => {
    const f = await fixture();
    expect(await f.reconcile()).toMatchObject({ disposition: "merge-ready", head });
    expect(f.labels).toEqual(["unrelated", f.name("merge-ready")]);
    expect(f.comments).toHaveLength(1);
    expect(f.comments[0].body).toContain(head);
    expect(await f.reconcile()).toMatchObject({ disposition: "merge-ready" });
    expect(f.comments).toHaveLength(1);
  });
  it("review before CI is Approved, then check completion promotes without a new review", async () => {
    const f = await fixture(); f.runs[0].status = "in_progress";
    expect(await f.reconcile()).toMatchObject({ disposition: "review-approved" });
    f.runs[0].status = "completed";
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "merge-ready" });
  });
  it.each(["queued", "in_progress", "waiting"])("drops Ready when required checks become %s", async status => {
    const f = await fixture(); await f.reconcile(); f.runs[0].status = status;
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-approved" });
    expect(f.labels).not.toContain(f.name("merge-ready"));
  });
  it.each(["failure", "cancelled", "skipped", "neutral"])("drops Ready on a required %s result", async conclusion => {
    const f = await fixture(); await f.reconcile(); f.runs[0].conclusion = conclusion;
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-approved" });
  });
  it("can grant unreviewed Ready but never backfills approval from legacy assignments", async () => {
    const f = await fixture();
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "merge-ready" });
    expect(f.comments).toHaveLength(0);
    f.runs[0].status = "queued";
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-changes-needed" });
    expect(f.labels).not.toContain(f.name("merge-ready"));
    expect(f.labels).not.toContain(f.name("review-approved"));
  });
  it.each(["queued", "failure", "skipped", "neutral", "cancelled", "missing"])("unreviewed finished delivery is Build, never Approved, with required %s", async state => {
    const f = await fixture(); f.labels.splice(0); f.events.splice(0);
    if (state === "missing") f.runs.splice(0);
    else if (state === "queued") f.runs[0].status = state;
    else f.runs[0].conclusion = state;
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-changes-needed" });
    expect(f.comments).toHaveLength(0);
    if (state === "missing") f.runs.push({ id: 2, name: "CI required", head_sha: head, started_at: at, status: "completed", conclusion: "success", app: { id: 42 } });
    else { f.runs[0].status = "completed"; f.runs[0].conclusion = "success"; }
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "merge-ready" });
    expect(f.comments).toHaveLength(0);
  });
  it.each(["draft", "outcomes"])("unreviewed Ready returns to Build when %s reopens, then regains Ready", async kind => {
    const f = await fixture(); f.labels.splice(0); f.events.splice(0);
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "merge-ready" });
    if (kind === "draft") f.pull.draft = true;
    else f.options.validateDelivery.mockResolvedValue(false);
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-changes-needed" });
    f.pull.draft = false; f.options.validateDelivery.mockResolvedValue(true);
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "merge-ready" });
  });
  it("a story description without an Implementation checklist is incomplete delivery, not a crash", async () => {
    const f = await unprotectedReplay();
    f.pull.body = "## Why\nStop the crash.\n\n## What changed\n- Readiness reports incomplete delivery.\n\n## After\nChecked locally.";
    expect(await deliverable(f.api, f.pull)).toBe(false);
    expect(await f.reconcile({ event: undefined, validateDelivery: deliverable })).toMatchObject({ disposition: "review-changes-needed", reason: "incomplete delivery" });
  });
  it("incomplete delivery retains covered Approved, without treating CI-generated Build as revocation", async () => {
    const f = await fixture(); f.options.validateDelivery.mockResolvedValue(false);
    expect(await f.reconcile()).toMatchObject({ disposition: "review-approved" });
    f.options.validateDelivery.mockResolvedValue(true);
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "merge-ready" });
    f.runs[0].status = "queued";
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-approved" });
    expect(f.comments).toHaveLength(1);
  });
  it("never implicitly creates a missing or wrongly coloured managed definition", async () => {
    const f = await fixture();
    const api = async (method, path, body?) => method === "GET" && path.includes("/labels/") ? { name: f.name("merge-ready"), color: "000000" } : f.api(method, path, body);
    await expect(f.reconcile({ api })).rejects.toThrow("base-label synchronization");
    expect(f.api.mock.calls.some(([method, , body]) => method === "POST" && body.labels?.includes(f.name("merge-ready")))).toBe(false);
    expect(f.labels).toContain(f.name("review-approved"));
  });
  it("old Review history cannot trap an unreviewed completed delivery, or mint evidence", async () => {
    const f = await fixture();
    f.events.unshift({ id: 2, event: "labeled", actor: { login: "owner" }, created_at: "2026-12-03T08:00:00Z", label: { name: f.name("under-review") } });
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "merge-ready" });
    expect(f.comments).toHaveLength(0);
    expect(f.labels).not.toContain(f.name("review-approved"));
  });
  it("delayed approval keeps its old SHA; a human fixture push becomes Ready, not approved", async () => {
    const f = await fixture(); f.pull.head.sha = next; f.runs[0].head_sha = next; f.runs[0].status = "queued";
    expect(await f.reconcile()).toMatchObject({ disposition: "review-changes-needed" });
    expect(f.comments[0].body).toContain(head);
    f.runs[0].status = "completed";
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "merge-ready" });
    expect(f.labels).not.toContain(f.name("review-approved"));
    expect(f.comments).toHaveLength(1);
  });
  it("push removes Ready before evidence/check reads", async () => {
    const f = await fixture(); await f.reconcile(); f.api.mockClear(); f.pull.head.sha = next;
    await f.reconcile({ event: { action: "synchronize" } });
    const calls = f.api.mock.calls;
    expect(calls.findIndex(([method]) => method === "DELETE")).toBeLessThan(calls.findIndex(([, path]) => path.includes("/events?")));
  });
  it.each(["draft", "conflict", "body", "unknown", "access"])("never keeps Ready after %s changes", async kind => {
    const f = await fixture(); await f.reconcile();
    if (kind === "draft") f.pull.draft = true;
    if (kind === "conflict") f.pull.mergeable = false;
    if (kind === "body") f.options.validateDelivery.mockResolvedValue(false);
    if (kind === "unknown") f.protection.mockResolvedValue({ ...await f.protection(), status: "unknown" });
    if (kind === "access") f.protection.mockRejectedValue(new Error("denied"));
    if (kind === "access") await expect(f.reconcile({ event: undefined })).rejects.toThrow("denied");
    else await f.reconcile({ event: undefined });
    expect(f.labels).not.toContain(f.name("merge-ready"));
  });
  it("a current Review supersedes approval and remains active across pushes", async () => {
    const f = await fixture(); await f.reconcile();
    f.events.push({ id: 100, event: "labeled", actor: { login: "owner" }, created_at: "2026-12-03T11:00:00Z", label: { name: f.name("under-review") } });
    f.labels.push(f.name("under-review"));
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "under-review" });
    const push = { action: "synchronize", pull_request: { head: { sha: head }, updated_at: "2026-12-03T12:00:00Z" } };
    expect(await f.reconcile({ event: push })).toMatchObject({ disposition: "under-review" });
    f.pull.head.sha = next; f.runs[0].head_sha = next;
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "under-review" });
    f.reviews.push({ id: 200, state: "APPROVED", submitted_at: "2026-12-03T13:00:00Z", commit_id: next, user: { login: "owner" } });
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "merge-ready" });
  });
  it.each(["under-review", "review-changes-needed"])("initial %s cannot be confused with approval-free readiness", async role => {
    const f = await fixture(); f.labels.splice(0, f.labels.length, f.name(role));
    f.events.splice(0, f.events.length, { id: 100, event: "labeled", actor: { login: "owner" }, created_at: at, label: { name: f.name(role) } });
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: role === "under-review" ? "under-review" : "merge-ready" });
    expect(f.comments).toHaveLength(0);
  });
  it("an assigned Review with delayed history cannot silently become Ready", async () => {
    const f = await fixture(); f.events.splice(0); f.labels.splice(0, f.labels.length, f.name("under-review"));
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "awaiting-label-history" });
    expect(f.labels).toEqual([f.name("under-review")]);
  });
  it.each(["under-review", "review-changes-needed"])("nonempty older history cannot erase a delayed %s assignment", async role => {
    const f = await fixture();
    // The current add is missing, NOT the entire history. Old Approved/native
    // approval must not date today's Review; old Ready must not date rework.
    f.labels.splice(0, f.labels.length, f.name(role), "unrelated");
    f.events[0].label.name = f.name(role === "under-review" ? "review-approved" : "merge-ready");
    if (role === "review-changes-needed") f.events[0].actor.login = botLogin;
    f.reviews.push({ id: 200, state: "APPROVED", submitted_at: "2026-12-03T10:00:00Z", commit_id: head, user: { login: "owner" } });
    const queued = { event: undefined, captureEvidence: false, liveState: true };
    f.api.mockClear();
    expect(await f.reconcile(queued)).toMatchObject({ disposition: "awaiting-label-history" });
    expect(f.labels).toEqual([f.name(role), "unrelated"]);
    expect(f.api.mock.calls.every(([method]) => method === "GET")).toBe(true);
    expect(f.protection).not.toHaveBeenCalled();
    // Once the NEW source is available its obligation can be evaluated, but
    // neither the old native approval nor successful CI resolves it.
    f.events.push({ id: 100, event: "labeled", actor: { login: "owner" }, created_at: "2026-12-03T11:00:00Z", label: { name: f.name(role) } });
    expect(await f.reconcile(queued)).toMatchObject({ disposition: role });
    f.reviews.push({ id: 201, state: "APPROVED", submitted_at: "2026-12-03T12:00:00Z", commit_id: head, user: { login: "owner" } });
    expect(await f.reconcile(queued)).toMatchObject({ disposition: "merge-ready" });
  });
  it.each(["under-review", "review-changes-needed"])("a delayed %s re-add cannot borrow the removed old assignment's date", async role => {
    const f = await fixture(); f.labels.splice(0, f.labels.length, f.name(role));
    f.events.splice(0, f.events.length,
      { id: 1, event: "labeled", actor: { login: "owner" }, created_at: at, label: { name: f.name(role) } },
      { id: 2, event: "unlabeled", actor: { login: botLogin }, created_at: "2026-12-03T10:00:00Z", label: { name: f.name(role) } });
    f.reviews.push({ id: 200, state: "APPROVED", submitted_at: "2026-12-03T11:00:00Z", commit_id: head, user: { login: "owner" } });
    expect(await f.reconcile({ event: undefined, captureEvidence: false, liveState: true })).toMatchObject({ disposition: "awaiting-label-history" });
    expect(f.labels).toEqual([f.name(role)]);
  });
  it("an initial Build with delayed history can become review-free Ready after its source appears", async () => {
    const f = await fixture(); f.labels.splice(0, f.labels.length, f.name("review-changes-needed"));
    f.events.splice(0, f.events.length, { id: 1, event: "commented", created_at: at });
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "awaiting-label-history" });
    f.events.push({ id: 2, event: "labeled", actor: { login: "owner" }, created_at: at, label: { name: f.name("review-changes-needed") } });
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "merge-ready" });
    expect(f.comments).toHaveLength(0);
  });
  it("the real ready runner cannot erase a delayed veto in its preliminary exclusivity pass", async () => {
    const f = await fixture();
    f.labels.splice(0, f.labels.length, f.name("under-review"), f.name("merge-ready"), "unrelated");
    f.events[0].label.name = f.name("merge-ready"); f.events[0].actor.login = botLogin;
    const result = await runLabelAutomation({ api: f.api, manifest: f.options.manifest, report: vi.fn(),
      event: { ...f.event, number: 1, label: { name: f.name("under-review") } },
      environment: { GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: repository, GITHUB_EVENT_NAME: "pull_request_target",
        LABELS_OPERATION: "ready", LABELS_APP_SLUG: "delivery", LABELS_APP_TOKEN: "test-only", GH_TOKEN: "test-only",
        READINESS_PR_NUMBER: "1", READINESS_LIVE_STATE: "true" } });
    expect(result).toMatchObject({ disposition: "awaiting-label-history" });
    expect(f.labels).toEqual([f.name("under-review"), "unrelated"]);
    expect(f.api.mock.calls.filter(([method]) => method === "DELETE").map(([, route]) => decodeURIComponent(route.split("/labels/")[1]))).toEqual([f.name("merge-ready")]);
    expect(f.api.mock.calls.some(([, route]) => route === "graphql")).toBe(false);
  });
  it("abandoning an active review does not invent an approval requirement", async () => {
    const f = await fixture(); f.labels.splice(0, f.labels.length, f.name("under-review")); f.events[0].label.name = f.name("under-review");
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "under-review" });
    f.labels.splice(0);
    f.events.push({ id: 100, event: "unlabeled", actor: { login: "owner" }, created_at: "2026-12-03T11:00:00Z", label: { name: f.name("under-review") } });
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "merge-ready" });
    expect(f.comments).toHaveLength(0);
  });
  it.each([false, true])("rework after unreviewed Ready needs a new approval, alias=%s", async alias => {
    const f = await fixture(); f.labels.splice(0); f.events.splice(0);
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "merge-ready" });
    expect(f.comments).toHaveLength(0);
    const build = alias ? f.options.manifest.labels["review-changes-needed"].previousNames[0] : f.name("review-changes-needed");
    f.events.push({ id: 100, event: "labeled", actor: { login: "owner" }, created_at: "2026-12-03T11:00:00Z", label: { name: build } });
    f.labels.push(build);
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-changes-needed" });
    f.pull.head.sha = next; f.runs[0].head_sha = next;
    expect(await f.reconcile({ event: { action: "synchronize" } })).toMatchObject({ disposition: "review-changes-needed" });
    f.reviews.push({ id: 200, state: "COMMENTED", submitted_at: "2026-12-03T12:00:00Z", commit_id: next, user: { login: "owner" } });
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-changes-needed" });
    f.reviews.push({ id: 201, state: "APPROVED", submitted_at: "2026-12-03T13:00:00Z", commit_id: next, user: { login: "owner" } });
    f.runs[0].status = "queued";
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-approved" });
    f.runs[0].status = "completed";
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "merge-ready" });
  });
  it.each([1, 200])("a first native approval and same-second Build cannot become Ready with issue-event id %s", async id => {
    const f = await fixture(); f.labels.splice(0, f.labels.length, f.name("review-changes-needed"));
    f.events.splice(0, f.events.length, { id, event: "labeled", actor: { login: "owner" }, created_at: at, label: { name: f.name("review-changes-needed") } });
    f.reviews.push({ id: 100, state: "APPROVED", submitted_at: at, commit_id: head, user: { login: "owner" } });
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-changes-needed" });
    expect(f.labels).not.toContain(f.name("merge-ready"));
    f.reviews.push({ id: 101, state: "APPROVED", submitted_at: "2026-12-03T11:00:00Z", commit_id: head, user: { login: "owner" } });
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "merge-ready" });
  });
  it("a concurrent undated Review cannot be erased during add-before-remove Ready promotion", async () => {
    const f = await fixture(), original = f.api.getMockImplementation()!;
    f.api.mockImplementation(async (method, path, body) => {
      const value = await original(method, path, body);
      if (method === "POST" && body?.labels?.includes(f.name("merge-ready"))) {
        f.labels.push(f.name("under-review")); // Its event endpoint is still behind.
        f.labels.splice(f.labels.indexOf(f.name("review-approved")), 1);
      }
      return value;
    });
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "changed-after-label" });
    expect(f.labels).toEqual(["unrelated", f.name("under-review")]);
    expect(f.api.mock.calls.filter(([method]) => method === "DELETE").map(([, route]) => decodeURIComponent(route.split("/labels/")[1]))).toEqual([f.name("merge-ready")]);
  });
  it("a native approval at the same second cannot finish a just-started review", async () => {
    const f = await fixture(); f.labels.splice(0, f.labels.length, f.name("under-review"));
    f.events[0].label.name = f.name("under-review"); f.events[0].id = 1;
    f.reviews.push({ id: 9999, state: "APPROVED", submitted_at: at, commit_id: head, user: { login: "owner" } });
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "under-review" });
  });
  it("a later native changes-needed verdict ends the active Review display but keeps its veto", async () => {
    const f = await fixture(); f.labels.splice(0, f.labels.length, f.name("under-review")); f.events[0].label.name = f.name("under-review");
    f.reviews.push({ id: 200, state: "CHANGES_REQUESTED", submitted_at: "2026-12-03T11:00:00Z", commit_id: head, user: { login: "owner" } });
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-changes-needed" });
    expect(f.labels).toEqual([f.name("review-changes-needed")]);
  });
  it("approval ends an active Review even while another reviewer's older request still vetoes Ready", async () => {
    const f = await fixture(); f.labels.splice(0, f.labels.length, f.name("under-review")); f.events[0].label.name = f.name("under-review");
    f.reviews.push({ id: 200, state: "CHANGES_REQUESTED", submitted_at: "2026-12-03T08:00:00Z", commit_id: head, user: { login: "another" } });
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "under-review" });
    f.reviews.push({ id: 201, state: "APPROVED", submitted_at: "2026-12-03T11:00:00Z", commit_id: head, user: { login: "owner" } });
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-changes-needed" });
  });
  it("a delayed synchronize cannot erase a later active review", async () => {
    const f = await fixture(); f.events.splice(0); f.labels.splice(0, 1, f.name("under-review"));
    f.events.push({ id: 100, event: "labeled", actor: { login: "owner" }, created_at: "2026-12-03T12:00:00Z", label: { name: f.name("under-review") } });
    const push = { action: "synchronize", pull_request: { head: { sha: head }, updated_at: "2026-12-03T11:00:00Z" } };
    expect(await f.reconcile({ event: push })).toMatchObject({ disposition: "under-review" });
    expect(await f.reconcile({ event: { ...push, pull_request: { head: { sha: next }, updated_at: "2026-12-03T13:00:00Z" } } })).toMatchObject({ disposition: "under-review" });
  });
  it("explicit rework Build after approval vetoes green Ready until a new approval", async () => {
    const f = await fixture(); await f.reconcile();
    f.events.push({ id: 100, event: "labeled", actor: { login: "owner" }, created_at: "2026-12-03T11:00:00Z", label: { name: f.name("review-changes-needed") } });
    f.runs[0].status = "queued";
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-changes-needed" });
    f.runs[0].status = "completed";
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-changes-needed", reason: "outstanding changes requested" });
    f.reviews.push({ id: 200, state: "APPROVED", submitted_at: "2026-12-03T12:00:00Z", commit_id: head, user: { login: "owner" } });
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "merge-ready" });
  });
  it("Crew review-to-Build is blocking across pushes, while later native approval resolves it", async () => {
    const f = await fixture(); f.events.splice(0); f.labels.splice(0);
    for (const [i, key] of ["under-review", "review-changes-needed"].entries()) {
      f.events.push({ id: 100 + i, event: "labeled", actor: { login: "owner" }, created_at: `2026-12-03T1${i}:00:00Z`, label: { name: f.name(key) } });
    }
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-changes-needed" });
    f.pull.head.sha = next; f.runs[0].head_sha = next;
    expect(await f.reconcile({ event: { action: "synchronize" } })).toMatchObject({ disposition: "review-changes-needed" });
    // Starting (or abandoning) another review does not resolve blocking findings.
    f.events.push({ id: 150, event: "labeled", actor: { login: "owner" }, created_at: "2026-12-03T11:30:00Z", label: { name: f.name("under-review") } });
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-changes-needed" });
    f.reviews.push({ id: 200, state: "APPROVED", submitted_at: "2026-12-03T12:00:00Z", commit_id: next, user: { login: "owner" } });
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "merge-ready" });
  });
  it.each(["native", "crew"])("%s resolution does not resolve a later explicit rework obligation", async source => {
    const f = await fixture(); f.events.splice(0); f.labels.splice(0);
    const label = (id, name, hour, actor = "owner") => f.events.push({ id, event: "labeled", actor: { login: actor }, created_at: `2026-12-03T${hour}:00:00Z`, label: { name: f.name(name) } });
    if (source === "native") {
      label(100, "under-review", "10"); label(101, "review-changes-needed", "11");
    } else {
      f.reviews.push({ id: 200, state: "CHANGES_REQUESTED", submitted_at: "2026-12-03T11:00:00Z", commit_id: head, user: { login: "owner" } });
    }
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-changes-needed", reason: "outstanding changes requested" });
    if (source === "native") {
      f.reviews.push({ id: 201, state: "APPROVED", submitted_at: "2026-12-03T12:00:00Z", commit_id: head, user: { login: "owner" } });
    } else {
      label(102, "review-approved", "12");
      f.event.pull_request.updated_at = "2026-12-03T12:00:00Z";
    }
    expect(await f.reconcile({ event: source === "crew" ? f.event : undefined })).toMatchObject({ disposition: "merge-ready" });
    const recordCount = f.comments.length;
    label(103, "review-changes-needed", "13");
    f.options.validateDelivery.mockResolvedValue(false);
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-changes-needed", reason: "outstanding changes requested" });
    f.options.validateDelivery.mockResolvedValue(true);
    // Same head, green CI: only a NEW approval resolves the new rework.
    f.events.reverse(); f.reviews.reverse();
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-changes-needed", reason: "outstanding changes requested" });
    f.runs[0].status = "queued";
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-changes-needed" });
    f.pull.head.sha = next; f.runs[0].head_sha = next; f.runs[0].status = "completed";
    expect(await f.reconcile({ event: { action: "synchronize" } })).toMatchObject({ disposition: "review-changes-needed" });
    expect(f.comments).toHaveLength(recordCount); // Never invent a new approval for the rework.
    f.reviews.push({ id: 210, state: "APPROVED", submitted_at: "2026-12-03T13:30:00Z", commit_id: next, user: { login: "owner" } });
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "merge-ready" });
    // A genuinely new request is not hidden by the historical resolution.
    f.reviews.push({ id: 202, state: "CHANGES_REQUESTED", submitted_at: "2026-12-03T14:00:00Z", commit_id: next, user: { login: "owner" } });
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-changes-needed", reason: "outstanding changes requested" });
  });
  it("a native change request survives pushes, comment-only reviews and another author's approval", async () => {
    const f = await fixture();
    f.reviews.push({ id: 200, state: "CHANGES_REQUESTED", submitted_at: at, commit_id: head, user: { login: "reviewer" } });
    expect(await f.reconcile()).toMatchObject({ disposition: "review-changes-needed" });
    f.pull.head.sha = next; f.runs[0].head_sha = next;
    f.reviews.push({ id: 201, state: "COMMENTED", submitted_at: "2026-12-03T11:00:00Z", commit_id: next, user: { login: "reviewer" } },
      { id: 202, state: "APPROVED", submitted_at: "2026-12-03T12:00:00Z", commit_id: next, user: { login: "another" } });
    expect(await f.reconcile({ event: { action: "synchronize" } })).toMatchObject({ disposition: "review-changes-needed" });
    f.events.push({ id: 240, event: "labeled", created_at: "2026-12-03T12:15:00Z", actor: { login: "another" }, label: { name: f.name("review-approved") } });
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-changes-needed" });
    f.events.push({ id: 250, event: "reopened", created_at: "2026-12-03T12:30:00Z" });
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-changes-needed" });
    f.reviews.push({ id: 203, state: "APPROVED", submitted_at: "2026-12-03T13:00:00Z", commit_id: next, user: { login: "reviewer" } });
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "merge-ready" });
  });
  it("a proven allowed delivery descendant is Approved while pending and Ready once green", async () => {
    const f = await fixture(); await f.reconcile();
    f.pull.head.sha = next; f.runs[0].head_sha = next; f.runs[0].status = "queued";
    const api = async (method, path, body?) => method === "GET" && path.endsWith(`/commits/${next}`)
      ? { sha: next, author: { login: botLogin }, committer: { login: botLogin }, parents: [{ sha: head }, { sha: "c".repeat(40) }] }
      : method === "GET" && path.includes("/compare/") ? { status: "ahead", merge_base_commit: { sha: "c".repeat(40) } } : f.api(method, path, body);
    expect(await f.reconcile({ api, event: { action: "synchronize" }, cleanMerge: async () => true })).toMatchObject({ disposition: "review-approved" });
    f.runs[0].status = "completed";
    expect(await f.reconcile({ api, event: undefined, cleanMerge: async () => true })).toMatchObject({ disposition: "merge-ready" });
    expect(f.comments).toHaveLength(1);
  });
  it("external approval removal revokes; bot cleanup does not", async () => {
    const f = await fixture(); await f.reconcile();
    f.events.push({ id: 100, event: "unlabeled", actor: { login: "owner" }, created_at: "2026-12-03T11:00:00Z", label: { name: f.name("review-approved") } });
    f.runs[0].status = "queued";
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-changes-needed" });
    f.runs[0].status = "completed";
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "merge-ready" });
  });
  it("requires exact source matching and write authority before recording approval", async () => {
    const f = await fixture(); f.event.pull_request.updated_at = "2026-12-03T09:00:01Z";
    f.labels.push(f.name("merge-ready"));
    expect(await f.reconcile()).toMatchObject({ disposition: "readiness-unavailable", reason: expect.stringContaining("no unique actor/label event") });
    expect(f.comments).toHaveLength(0); expect(f.labels).not.toContain(f.name("merge-ready"));
    f.event.pull_request.updated_at = at;
    const api = async (method, path, body?) => path.includes("/permission") ? { permission: "read" } : f.api(method, path, body);
    expect(await f.reconcile({ api })).toMatchObject({ disposition: "readiness-unavailable", reason: expect.stringContaining("actor lacks write permission") });
    expect(f.comments).toHaveLength(0);
  });
  it("an unavailable approval still fails when actual stale-Ready cleanup fails", async () => {
    const f = await fixture(); f.event.pull_request.updated_at = "2026-12-03T09:00:01Z";
    f.labels.push(f.name("merge-ready"));
    const api = async (method, path, body?) => {
      if (method === "DELETE") throw Object.assign(new Error("App cleanup refused"), { status: 403 });
      return f.api(method, path, body);
    };
    await expect(f.reconcile({ api })).rejects.toMatchObject({ status: 403 });
    expect(f.comments).toHaveLength(0);
  });
  it("rejects copied user records and never captures its own synthetic Approved additions", async () => {
    const f = await fixture();
    f.comments.push({ user: { type: "User", login: "owner" }, body: `${READY_RECORD}${JSON.stringify({ version: 1, repository, number: 1, kind: "label", id: 1, at, head, actor: "owner" })}\n-->` });
    expect(await f.reconcile({ event: { ...f.event, sender: { login: botLogin } } })).toMatchObject({ disposition: "merge-ready" });
    expect(f.comments).toHaveLength(1); // The only record is the untrusted copy, never an App approval.
  });
  it("uses native approvals and responds to dismissal", async () => {
    const f = await fixture(); f.reviews.push({ id: 100, state: "APPROVED", submitted_at: at, commit_id: head, user: { login: "owner" } });
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "merge-ready" });
    f.reviews[0].state = "DISMISSED";
    f.runs[0].status = "queued";
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-changes-needed" });
    f.runs[0].status = "completed";
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "merge-ready" });
  });
  it.each([false, true])("native approval survives a later comment-only review, reversed listing=%s", async reversed => {
    const f = await fixture();
    const approved = { id: 100, state: "APPROVED", submitted_at: at, commit_id: head, user: { login: "owner" } };
    f.reviews.push(approved);
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "merge-ready" });
    const commented = { ...approved, id: 101, state: "COMMENTED", submitted_at: "2026-12-03T11:00:00Z" };
    if (reversed) f.reviews.unshift(commented); else f.reviews.push(commented);
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "merge-ready" });
    expect(f.labels).toContain(f.name("merge-ready"));
    expect(f.comments).toHaveLength(0); // Native review, not a fabricated Crew record.
    // A comment on another commit cannot advance the approved head either.
    const selected = selectApproval({ records: [], events: [], reviews: [approved, { ...commented, commit_id: next }], manifest: f.options.manifest, botLogin });
    expect(selected).toMatchObject({ kind: "review", id: approved.id, head });
  });
  it("a comment-only submission cannot clear native changes requested over Crew approval",  async () => {
    const state = "CHANGES_REQUESTED";
    const f = await fixture(); await f.reconcile(); // Capture Crew approval before either native submission.
    const decisive = { id: 100, state, submitted_at: "2026-12-03T10:01:00Z", commit_id: head, user: { login: "reviewer" } };
    const commented = { ...decisive, id: 101, state: "COMMENTED", submitted_at: "2026-12-03T10:02:00Z" };
    f.reviews.push(decisive, commented);
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-changes-needed" });
    expect(f.labels).not.toContain(f.name("merge-ready"));
    // A new decisive approval, unlike a comment, can resolve the review.
    f.reviews.push({ ...decisive, id: 102, state: "APPROVED", submitted_at: "2026-12-03T11:00:00Z" });
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "merge-ready" });
  });
  it("closed/late additions clear all four roles and reopening cannot restore old approval", async () => {
    const f = await fixture(); await f.reconcile(); f.pull.state = "closed";
    f.options.manifest.labels["merge-ready"].previousNames.push("Historical ready");
    f.labels.push(f.name("under-review"), f.name("review-approved"), f.name("review-changes-needed"), "Historical ready");
    await f.reconcile({ event: undefined }); expect(f.labels).toEqual(["unrelated"]);
    f.pull.state = "open"; f.events.push({ id: 100, event: "reopened", created_at: "2026-12-03T11:00:00Z" });
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "merge-ready" });
    expect(f.comments).toHaveLength(1); // Old lifecycle approval remains historical, not recreated.
    f.runs[0].status = "queued";
    expect(await f.reconcile({ event: undefined })).toMatchObject({ disposition: "review-changes-needed" });
  });
  it("GitHub's computed state, not a stale pending workflow payload, owns protected readiness", async () => {
    const f = await fixture(); await f.reconcile();
    expect(await f.reconcile({ event: { workflow_run: { id: 99 }, action: "in_progress" } })).toMatchObject({ disposition: "merge-ready" });
    f.merge.value = "BLOCKED";
    expect(await f.reconcile({ event: { workflow_run: { id: 99 }, action: "completed" } })).toMatchObject({ disposition: "review-approved" });
    f.merge.value = "CLEAN";
    expect(await f.reconcile({ event: { workflow_run: { id: 99 }, action: "completed" } })).toMatchObject({ disposition: "merge-ready" });
    expect(f.api.mock.calls.some(([, path]) => path.includes("/actions/runs/99"))).toBe(false);
  });
  it("outstanding native changes and dismissal events revoke Crew approval too", async () => {
    const f = await fixture(); await f.reconcile();
    f.reviews.push({ id: 100, state: "CHANGES_REQUESTED", submitted_at: "2026-12-03T08:00:00Z", commit_id: head, user: { login: "another" } });
    expect(await f.reconcile({ event: undefined })).not.toMatchObject({ disposition: "merge-ready" });
    const g = await fixture(); await g.reconcile();
    g.events.push({ id: 200, event: "review_dismissed", created_at: "2026-12-03T11:00:00Z" });
    g.runs[0].status = "queued";
    expect(await g.reconcile({ event: undefined })).toMatchObject({ disposition: "review-changes-needed" });
    g.runs[0].status = "completed";
    expect(await g.reconcile({ event: undefined })).toMatchObject({ disposition: "merge-ready" });
  });
  it("API errors never masquerade as absent Ready; confirmed delete-404 absence is accepted", async () => {
    const f = await fixture(); await f.reconcile();
    const api = async (method, path, body?) => {
      if (method === "DELETE" && path.endsWith(encodeURIComponent(f.name("merge-ready")))) {
        await f.api(method, path, body); throw Object.assign(new Error("renamed"), { status: 404 });
      }
      return f.api(method, path, body);
    };
    f.pull.draft = true;
    expect(await f.reconcile({ api, event: undefined })).toMatchObject({ disposition: "review-approved" });
    const denied = async (method, path, body?) => path.includes("/events?") ? Promise.reject(new Error("denied")) : f.api(method, path, body);
    await expect(f.reconcile({ api: denied, event: undefined })).rejects.toThrow("denied");
  });
  it("opt-out precedes all reads and does not change Ready", async () => {
    const f = await fixture(); expect(await f.reconcile({ enabled: "FALSE" })).toMatchObject({ disposition: "disabled" }); expect(f.api).not.toHaveBeenCalled();
  });
  it("compensates a head change during Ready addition", async () => {
    const f = await fixture();
    const api = async (method, path, body?) => {
      const result = await f.api(method, path, body);
      if (method === "POST" && body.labels?.includes(f.name("merge-ready"))) f.pull.head.sha = next;
      return result;
    };
    expect(await f.reconcile({ api })).toMatchObject({ disposition: "changed-after-label" });
    expect(f.labels).not.toContain(f.name("merge-ready"));
  });
});

describe("permitted approval descendants", () => {
  const body = '```openspec-implementation\n{"version":3,"change":"example","archive":"openspec/changes/archive/2026-12-03-example/"}\n```';
  const pull = { head: { sha: next }, base: { sha: "c".repeat(40) }, body };
  const commit = (extra = {}) => ({ sha: next, author: { login: botLogin }, committer: { login: botLogin }, parents: [{ sha: head }], commit: { message: "docs(openspec): finalize example" }, ...extra });
  const get = vi.fn(async path => path.includes("/trees/") ? { truncated: false, tree: [{ path: "openspec/changes/archive/2026-12-03-example/specs/api/spec.md" }] } : commit());
  it("allows only exact scoped App finalization, not human or unrelated fixture changes", async () => {
    const options = { pull, approvedHead: head, appSlug: "delivery", get, pages: async () => [{ filename: "openspec/specs/api/spec.md" }] };
    expect(await coveredApproval(options)).toBe(true);
    expect(await coveredApproval({ ...options, pages: async () => [{ filename: "tests/sidebar-footer.test.mjs" }] })).toBe(false);
    expect(await coveredApproval({ ...options, get: async path => path.includes("/trees/") ? { truncated: false, tree: [] } : commit({ author: { login: "owner" } }) })).toBe(false);
    expect(await coveredApproval({ ...options, appSlug: undefined })).toBe(false);
    expect(await coveredApproval({ ...options, get: async () => ({ truncated: true, tree: [] }) })).toBe(false);
  });
  it("allows the App's finalization of the change a story description links", async () => {
    const story = readFileSync("test/fixtures/story-description/published.md", "utf8");
    const finalize = commit({ commit: { message: "docs(openspec): finalize count-each-pinch-once" } });
    const options = { pull: { ...pull, body: story }, approvedHead: head, appSlug: "delivery", pages: async () => [{ filename: "openspec/specs/hand-input/spec.md" }],
      get: async path => path.includes("/trees/") ? { truncated: false, tree: [{ path: "openspec/changes/archive/2026-12-18-count-each-pinch-once/specs/hand-input/spec.md" }] } : finalize };
    expect(await coveredApproval(options)).toBe(true);
  });
  it("requires App identity, base ancestry and exact clean merge-tree proof", async () => {
    const options = { pull: { ...pull, body: "" }, approvedHead: head, appSlug: "delivery", pages: async () => [],
      get: async path => path.includes("/compare/") ? { status: "ahead", merge_base_commit: { sha: "d".repeat(40) } } : commit({ parents: [{ sha: head }, { sha: "d".repeat(40) }] }), proveCleanMerge: async () => true };
    expect(await coveredApproval(options)).toBe(true);
    expect(await coveredApproval({ ...options, proveCleanMerge: async () => false })).toBe(false);
    expect(await coveredApproval({ ...options, get: async () => commit({ author: { login: "owner" }, parents: [{ sha: head }, { sha: "d".repeat(40) }] }) })).toBe(false);
  });
});
