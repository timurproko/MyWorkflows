import { describe, expect, it, vi } from "vitest";
import { createArchiveReader } from "../scripts/openspec-archive-github.mjs";
import { reportFailure } from "../scripts/publish-openspec-finalization.mjs";
import { reportCheckResult } from "../scripts/delivery-check.mjs";

describe("Delivery refused GitHub reads", () => {
  it.each([
    ["ordinary", { "x-ratelimit-remaining": "100", "x-accepted-github-permissions": "contents=read" }],
    ["rate-limited", { "x-ratelimit-remaining": "0", "retry-after": "60" }],
  ])("reports a safe %s 403 in both jobs without retrying", async (_kind, headers) => {
    const token = "ghp_secret_token", body = "private response body";
    const fetchImpl = vi.fn(async () => new Response(body, { status: 403, headers: { ...headers,
      "x-github-request-id": "AB12:CD34", "set-cookie": token } }));
    const reader = createArchiveReader({ repository: "owner/repo", token, fetchImpl });
    let failure: any;
    try { await reader.get(`/repos/owner/repo/pulls/293/files?private=${token}`); } catch (error) { failure = error; }
    expect(failure).toMatchObject({ archiveCode: "github-request" });
    const promote = vi.fn(), check = vi.fn();
    expect(await reportFailure(failure, {}, promote)).toBe(1);
    await reportCheckResult({ outcome: "fail", reason: failure.archiveCode, detail: failure.archiveDetail }, {}, check);
    for (const log of [promote, check]) {
      const output = log.mock.calls.flat().join(" ");
      expect(output).toContain("403 GET /repos/:id/:id/pulls/:id/files");
      expect(output).toContain("x-github-request-id=AB12:CD34");
      expect(output).toContain(`x-ratelimit-remaining=${headers["x-ratelimit-remaining"]}`);
      if ("retry-after" in headers) expect(output).toContain("retry-after=60");
      else expect(output).toContain("x-accepted-github-permissions=contents=read");
      expect(output).not.toContain(token); expect(output).not.toContain(body); expect(output).not.toContain("private=");
    }
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  // Intent: a check stopped by its own deadline must name the deadline, not GitHub.
  it.each(["headers", "body"])("names a read stalled in its %s at the deadline", async stall => {
    const stalled = (signal: AbortSignal) => new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    // Real fetch rejects with the signal's reason, and errors a body still streaming when the signal aborts.
    const fetchImpl = async (_url: string, { signal }: RequestInit) => stall === "headers" ? await stalled(signal!)
      : new Response(new ReadableStream({ start: controller => { stalled(signal!).catch(reason => controller.error(reason)); } }), { status: 200 });
    const reader = createArchiveReader({ repository: "owner/repo", fetchImpl: fetchImpl as typeof fetch, deadline: Date.now() + 200 });
    await expect(reader.get("/repos/owner/repo/git/trees/" + "e".repeat(40))).rejects.toMatchObject({ archiveCode: "archive-deadline" });
  });

  // Intent: after the deadline stopped a read, the check sends GitHub nothing more, so its read count is final.
  it("sends no read after one stopped at the deadline, even while the wall clock still shows time left", async () => {
    // The abort timer can fire a millisecond before Date.now() reaches the deadline; this read stops that way.
    const fetchImpl = vi.fn(async () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); });
    const reader = createArchiveReader({ repository: "owner/repo", fetchImpl, deadline: Date.now() + 5_000 });
    await expect(reader.get("/repos/owner/repo/git/trees/" + "e".repeat(40))).rejects.toMatchObject({ archiveCode: "archive-deadline" });
    await expect(reader.get("/repos/owner/repo/pulls/439")).rejects.toMatchObject({ archiveCode: "archive-deadline" });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("still names a GitHub outage near the deadline as unavailable", async () => {
    const reader = createArchiveReader({ repository: "owner/repo", deadline: Date.now() + 5_000,
      fetchImpl: async () => { throw new TypeError("fetch failed"); } });
    await expect(reader.get("/repos/owner/repo/pulls/439")).rejects.toMatchObject({ archiveCode: "github-unavailable" });
  });

  it("drops unsafe headers and dynamic route content", async () => {
    const secret = "ghp_secret_token";
    const reader = createArchiveReader({ repository: "owner/repo", token: secret, fetchImpl: async () => new Response(secret, {
      status: 403, headers: { "x-github-request-id": secret, "x-accepted-github-permissions": secret, "retry-after": secret },
    }) });
    await expect(reader.get(`/repos/owner/repo/contents/${secret}?token=${secret}`)).rejects.toMatchObject({
      archiveCode: "github-request", archiveDetail: "403 GET /repos/:id/:id/contents/:id",
    });
  });
});
