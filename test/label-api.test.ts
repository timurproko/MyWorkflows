import { describe, expect, it, vi } from "vitest";
import { createLabelApi, formatApiError, parseIncludedResponse } from "../scripts/label-api.mjs";
import { captureReadyEvidence } from "../scripts/ready-label-capture.mjs";
import { loadBaseLabels } from "../scripts/repository-labels.mjs";

const route = "repos/owner/repo/pulls/1", now = Date.parse("2026-12-04T12:00:00Z");
const secondary = (headers = {}, status = 403) => ({ status, headers, body: JSON.stringify({ message: "You have exceeded a secondary rate limit" }) });
function fixture(responses: any[], extra: any = {}) {
  const request = vi.fn(async () => responses.length > 1 ? responses.shift() : responses[0]);
  const sleep = vi.fn(async (_ms: number) => {}), report = vi.fn();
  const api = createLabelApi({ request, sleep, report, now: () => now, random: () => 0, ...extra });
  return { request, sleep, report, api };
}

 describe("label API structured refusals", () => {
  it("parses gh --include headers on failure and success, including interim HTTP responses", () => {
    const response = parseIncludedResponse('HTTP/2.0 403 Forbidden\r\nX-RateLimit-Remaining: 17\r\nRetry-After: 60\r\n\r\n{"message":"not logged"}');
    expect(response).toEqual({ status: 403, headers: { "x-ratelimit-remaining": "17", "retry-after": "60" }, body: '{"message":"not logged"}' });
    expect(parseIncludedResponse("HTTP/1.1 100 Continue\n\nHTTP/2.0 204 No Content\nX-GitHub-Request-Id: ABC:123\n\n")).toMatchObject({ status: 204, body: "" });
    expect(parseIncludedResponse("", 403).status).toBe(403);
  });
  it.each(["readiness-evidence", "delivery-app", "signed-in-cli"])("keeps sanitized request/headers and explicit %s role, never credentials or bodies", async credentialRole => {
    const token = "ghp_super_secret", headers = { "X-RateLimit-Limit": "5000", "X-RateLimit-Remaining": "3", "X-RateLimit-Used": "4997", "X-RateLimit-Reset": "1796385660", "X-RateLimit-Resource": "core", "Retry-After": "900", "X-GitHub-Request-Id": "ABC:DEF:123", "Set-Cookie": token, Authorization: token };
    const f = fixture([secondary(headers)], { token, credentialRole });
    let error: any;
    try { await f.api("GET", `repos/owner/repo/issues/1/labels/${token}?token=${token}&page=2`); } catch (value) { error = value; }
    const text = JSON.stringify(error) + f.report.mock.calls.flat().join(" ") + formatApiError(error);
    expect(text).toContain(credentialRole); expect(text).toContain("GET repos/owner/repo/issues/1/labels/REDACTED");
    for (const key of ["x-ratelimit-limit", "x-ratelimit-remaining", "x-ratelimit-used", "x-ratelimit-reset", "x-ratelimit-resource", "retry-after", "x-github-request-id"]) expect(text).toContain(key);
    expect(text).not.toContain(token); expect(text).not.toContain("Authorization"); expect(text).not.toContain("Set-Cookie"); expect(text).not.toContain("exceeded");
    expect(f.sleep).not.toHaveBeenCalled(); // Server's 900s delay exceeds the budget; never retry early.
  });
  it("does not retry ordinary permission refusals or primary exhaustion", async () => {
    for (const response of [
      { status: 403, headers: { "x-ratelimit-remaining": "100" }, body: '{"message":"Resource not accessible by integration"}' },
      secondary({ "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1796385660", "retry-after": "60" }),
    ]) {
      const f = fixture([response]);
      await expect(f.api("GET", route)).rejects.toMatchObject({ status: 403, secondaryRateLimit: false });
      expect(f.request).toHaveBeenCalledOnce(); expect(f.sleep).not.toHaveBeenCalled();
    }
  });
  it("redacts injected/oversized headers and arbitrary query values without annotation commands", async () => {
    const f = fixture([{ status: 403, headers: { "retry-after": "1\n::error::secret", "x-ratelimit-resource": "secret\r\n", "x-github-request-id": "x".repeat(5000) }, body: '{"message":"<script>secret</script>"}' }]);
    await expect(f.api("GET", `${route}?access_token=secret&ref=secret&page=1&filter=all`)).rejects.toMatchObject({ status: 403 });
    const notices = f.report.mock.calls.flat().join(" ");
    expect(notices).toContain("REDACTED"); expect(notices).toContain("page=1");
    expect(notices).not.toMatch(/secret|::error::|<script>|\n|\r/); expect(notices.length).toBeLessThan(2000);
  });
  it("drops credential-bearing transport exceptions and rejects malformed success JSON", async () => {
    const f = fixture([], { request: async () => { throw new Error("ghp_secret\n::error::bad"); } });
    await expect(f.api("GET", route)).rejects.toThrow("GitHub label API request failed");
    expect(f.report).not.toHaveBeenCalled();
    await expect(fixture([{ status: 200, body: "bad JSON" }]).api("GET", route)).rejects.toThrow("invalid JSON");
    await expect(f.api("GET", "https://secret@evil.example/path")).rejects.toThrow("invalid label API request");
  });
});

describe("bounded same-credential secondary-limit backoff", () => {
  it.each([403, 429])("retries secondary HTTP %s, then returns success", async status => {
    const f = fixture([secondary({ "retry-after": "60" }, status), { status: 200, body: '{"ok":true}' }], { token: "same-token", credentialRole: "readiness-evidence" });
    expect(await f.api("GET", route)).toEqual({ ok: true });
    expect(f.sleep).toHaveBeenCalledWith(60_000); expect(f.request).toHaveBeenCalledTimes(2);
    expect(f.request.mock.calls.every(([request]) => request.token === "same-token")).toBe(true);
    expect(f.report.mock.calls.flat().join(" ")).toContain("attempt 2");
  });
  it("honors Retry-After HTTP dates and otherwise backs off at least a minute exponentially", async () => {
    const dated = fixture([secondary({ "retry-after": "Fri, 04 Dec 2026 12:01:30 GMT" }), { status: 200, body: "null" }]);
    await dated.api("GET", route); expect(dated.sleep).toHaveBeenCalledWith(90_000);
    const f = fixture([secondary(), secondary(), { status: 200, body: "[]" }]);
    expect(await f.api("GET", route)).toEqual([]);
    expect(f.sleep.mock.calls.map(([ms]) => ms)).toEqual([60_000, 120_000]);
  });
  it("bounds attempts, elapsed/wait budgets and jitter without retrying before the server allows", async () => {
    const f = fixture([secondary()], { random: () => 1 });
    await expect(f.api("GET", route)).rejects.toMatchObject({ request: { attempts: 3 } });
    expect(f.request).toHaveBeenCalledTimes(3); expect(f.sleep.mock.calls.map(([ms]) => ms)).toEqual([66_000, 126_000]);
    const short = fixture([secondary({ "retry-after": "120" })], { maxWaitMs: 60_000 });
    await expect(short.api("GET", route)).rejects.toMatchObject({ status: 403 }); expect(short.sleep).not.toHaveBeenCalled();
  });
  it("retries read-only GraphQL but not mutations or unguarded non-idempotent POSTs", async () => {
    const read = fixture([secondary(), { status: 200, body: '{"data":{}}' }]);
    expect(await read.api("POST", "graphql", { query: "query X{viewer{login}}" })).toEqual({ data: {} });
    for (const [path, body] of [["graphql", { query: "mutation X{bad}" }], ["repos/owner/repo/issues/1/comments", { body: "immutable record" }], ["repos/owner/repo/labels", { name: "label" }]]) {
      const f = fixture([secondary()]);
      await expect(f.api("POST", path, body)).rejects.toMatchObject({ status: 403 }); expect(f.request).toHaveBeenCalledOnce(); expect(f.sleep).not.toHaveBeenCalled();
    }
  });
  it("revalidates assignment writes after backoff; stale state is never blindly replayed", async () => {
    for (const method of ["POST", "DELETE"]) {
      const path = `repos/owner/repo/issues/1/labels${method === "DELETE" ? "/private-label" : ""}`;
      const body = method === "POST" ? { labels: ["private-label"] } : undefined;
      const f = fixture([secondary(), { status: 200, body: "[]" }], { credentialRole: "delivery-app" });
      const beforeRetry = vi.fn(async () => true);
      await f.api(method, path, body, { beforeRetry }); expect(beforeRetry).toHaveBeenCalledOnce(); expect(f.request).toHaveBeenCalledTimes(2);
      const stale = fixture([secondary()]);
      await expect(stale.api(method, path, body, { beforeRetry: async () => false })).rejects.toMatchObject({ status: 403 });
      expect(stale.request).toHaveBeenCalledOnce();
    }
  });
  it("rereads the durable capture key after backoff rather than duplicating an already-created approval comment", async () => {
    const manifest = await loadBaseLabels(), comments: any[] = [], at = "2026-12-04T12:00:00Z", head = "a".repeat(40);
    const reader = vi.fn(async (_method, path) => path.includes("/events?") ? [{ id: 1, event: "labeled", actor: { login: "owner" }, label: { name: manifest.labels["review-approved"].name }, created_at: at }]
      : path.includes("/permission") ? { permission: "write" } : structuredClone(comments));
    const f = fixture([], { request: async ({ body }) => { comments.push({ user: { type: "Bot", login: "delivery[bot]" }, ...body }); return secondary(); } });
    const options = { repository: "owner/repo", number: 1, manifest, api: f.api, readApi: reader, botLogin: "delivery[bot]",
      event: { repository: { full_name: "owner/repo" }, action: "labeled", sender: { login: "owner" }, label: { name: manifest.labels["review-approved"].name }, pull_request: { number: 1, updated_at: at, head: { sha: head }, base: { repo: { full_name: "owner/repo" } } } } };
    expect(await captureReadyEvidence(options)).toMatchObject({ disposition: "captured" });
    expect(await captureReadyEvidence(options)).toMatchObject({ disposition: "captured" });
    expect(comments).toHaveLength(1); expect(f.sleep).toHaveBeenCalledWith(60_000);
  });
});
