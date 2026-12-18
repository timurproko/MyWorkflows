import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { checkDelivery, deliveryCheckExitCode, describeResult, main, reportCheckResult, settleDelivery } from "../scripts/delivery-check.mjs";

const head = "b".repeat(40);
const archive = "openspec/changes/archive/2026-01-02-example-change/";
const fence = (value: unknown) => `## Proposal\n\nDeliver the example behavior.\n\n## Automation\n\n\`\`\`openspec-implementation\n${JSON.stringify(value)}\n\`\`\`\n`;
const finalized = { version: 3, change: "example-change", archive, acceptanceManifest: `${archive}acceptance.md`, finalizedHead: head };

function run(pull: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
  const reader = { prefix: "/repos/owner/repo", repository: "owner/repo",
    get: async () => ({ number: 5, state: "open", draft: false, body: "", head: { sha: head }, ...pull }) };
  return checkDelivery({ reader, number: 5, expectedHead: head,
    inspectMarkers: async () => null,
    inspectUnassociated: async () => ({ blocked: false }), validateFinalized: async () => ({}), inspectAttribution: async () => null, inspectInstructions: async () => null, ...overrides });
}

describe("delivery check", () => {
  it("passes an ordinary pull request that links and adds no change", async () => {
    await expect(run({})).resolves.toEqual({ outcome: "pass", reason: "unlinked" });
    await expect(run({ state: "closed" })).resolves.toEqual({ outcome: "pass", reason: "closed" });
  });

  it("blocks an active change that is not linked", async () => {
    const inspectUnassociated = async () => ({ blocked: true, reason: "missing-implementation-association", changes: ["example-change"] });
    await expect(run({}, { inspectUnassociated }))
      .resolves.toEqual({ outcome: "fail", reason: "missing-implementation-association", detail: "example-change" });
  });

  it("reads the change a story description links instead of refusing the carried change as unlinked", async () => {
    const story = readFileSync("test/fixtures/story-description/published.md", "utf8");
    const inspectUnassociated = async () => ({ blocked: true, reason: "missing-implementation-association", changes: ["count-each-pinch-once"] });
    await expect(run({ body: story }, { inspectUnassociated })).resolves.toEqual({ outcome: "wait", reason: "awaiting-finalization" });
  });

  it("waits while a draft or an unfinalized head is not deliverable", async () => {
    await expect(run({ draft: true })).resolves.toEqual({ outcome: "wait", reason: "draft" });
    await expect(run({ body: fence({ version: 3, change: "example-change" }) })).resolves.toEqual({ outcome: "wait", reason: "awaiting-finalization" });
    await expect(run({ body: fence({ ...finalized, finalizedHead: "c".repeat(40) }) })).resolves.toEqual({ outcome: "wait", reason: "awaiting-finalization" });
  });

  it("passes only a finalized record that validates at the exact head", async () => {
    await expect(run({ body: fence(finalized) })).resolves.toEqual({ outcome: "pass", reason: "finalized" });
    const refusal = Object.assign(new Error("refused"), { archiveCode: "delivery-target-stale" });
    await expect(run({ body: fence(finalized) }, { validateFinalized: async () => { throw refusal; } }))
      .resolves.toEqual({ outcome: "fail", reason: "delivery-target-stale" });
    await expect(run({ body: fence(finalized) }, { validateFinalized: async () => { throw new Error("network"); } })).rejects.toThrow("network");
  });

  it("refuses a ready pull request that carries agent attribution, before any pass", async () => {
    const inspectAttribution = async () => "abc1234 co-authored by Copilot";
    await expect(run({ body: fence(finalized) }, { inspectAttribution }))
      .resolves.toEqual({ outcome: "fail", reason: "agent-attribution", detail: "abc1234 co-authored by Copilot" });
    await expect(run({ draft: true }, { inspectAttribution })).resolves.toEqual({ outcome: "wait", reason: "draft" });
  });

  it("fails malformed metadata and event drift", async () => {
    await expect(run({ body: "```openspec-implementation\nnot json\n```\n" })).resolves.toMatchObject({ outcome: "fail", reason: "malformed-implementation-metadata" });
    await expect(run({ head: { sha: "d".repeat(40) } })).resolves.toEqual({ outcome: "fail", reason: "event-drift" });
    await expect(checkDelivery({ reader: {}, number: 0, expectedHead: head })).resolves.toEqual({ outcome: "fail", reason: "event-identity" });
  });

  it("re-reads while the bot is still recording the finalized head, and only then reports wait", async () => {
    const waiting = { outcome: "wait", reason: "awaiting-finalization" };
    const answers = [waiting, waiting, { outcome: "pass", reason: "finalized" }];
    let sleeps = 0;
    const sleep = async () => { sleeps += 1; };
    expect(await settleDelivery(async () => answers.shift()!, { sleep })).toEqual({ outcome: "pass", reason: "finalized" });
    expect(sleeps).toBe(2);
    expect(await settleDelivery(async () => waiting, { attempts: 3, sleep })).toEqual(waiting);
    expect(sleeps).toBe(4);
    expect(await settleDelivery(async () => ({ outcome: "wait", reason: "draft" }), { sleep })).toEqual({ outcome: "wait", reason: "draft" });
    expect(sleeps).toBe(4);
  });

  it.each([[false, false], [true, false], [true, true]])("retires an obsolete event (during=%s, refused=%s) without passing its replacement", async (during, refused) => {
    const replacement = "d".repeat(40);
    const current = { number: 5, state: "open", draft: false, body: fence(finalized), head: { sha: head, repo: { full_name: "owner/repo" } },
      base: { sha: "a".repeat(40), repo: { full_name: "owner/repo" } } };
    let reads = 0;
    const reader = { repository: "owner/repo", prefix: "/repos/owner/repo", get: async () => ({ ...current,
      head: { ...current.head, sha: !during || ++reads > 1 ? replacement : head } }) };
    const result = await run({}, { reader, validateFinalized: async () => {
      if (refused) throw Object.assign(new Error("missing"), { archiveCode: "delivery-artifact-missing" });
    } });
    expect(result).toEqual({ outcome: "superseded", reason: "head-replaced", expectedHead: head, replacementHead: replacement });
    expect(deliveryCheckExitCode(result)).toBe(0);
    expect(result.outcome).not.toBe("pass");
    // The replacement's own event still refuses a missing archive; old-event retirement cannot certify it.
    current.head.sha = replacement;
    current.body = fence({ ...finalized, finalizedHead: replacement });
    const newest = await run({}, { reader, expectedHead: replacement,
      validateFinalized: async () => { throw Object.assign(new Error("missing"), { archiveCode: "delivery-artifact-missing", archiveDetail: archive + ".openspec.yaml" }); } });
    expect(newest).toMatchObject({ outcome: "fail", reason: "delivery-artifact-missing" });
    expect(deliveryCheckExitCode(newest)).toBe(1);
  });

  it("pins the validator's independent PR reads and retries changed body/target snapshots", async () => {
    const original = { number: 5, state: "open", draft: false, body: fence(finalized), head: { sha: head }, base: { sha: "a".repeat(40) } };
    let changed = false;
    const reader = { repository: "owner/repo", prefix: "/repos/owner/repo", get: async () => changed ? { ...original, body: fence({ ...finalized, change: "changed" }) } : original };
    const result = await run({}, { reader, validateFinalized: async (pinned: any) => {
      changed = true;
      expect(await pinned.get("/repos/owner/repo/pulls/5")).toBe(original);
    } });
    expect(result).toEqual({ outcome: "wait", reason: "snapshot-changed" });
    expect(deliveryCheckExitCode(result)).toBe(1);
    let calls = 0;
    const settled = await settleDelivery(async () => ++calls < 2 ? result : { outcome: "pass", reason: "finalized" }, { sleep: async () => {} });
    expect(settled).toEqual({ outcome: "pass", reason: "finalized" });
    expect(await settleDelivery(async () => result, { attempts: 2, sleep: async () => {} })).toEqual(result);
  });

  it("does not authorize an old success after head movement or unknown replacement identity", async () => {
    let reads = 0;
    const reader = { repository: "owner/repo", prefix: "/repos/owner/repo", get: async () => ({ number: 5, state: "open", draft: false,
      body: fence(finalized), head: { sha: ++reads > 1 ? "d".repeat(40) : head } }) };
    await expect(run({}, { reader })).resolves.toEqual({ outcome: "fail", reason: "event-drift" });
    expect(deliveryCheckExitCode({ outcome: "superseded", reason: "unknown" })).toBe(1);
  });

  it("keeps stable missing files and unfinished ready heads red after bounded settling", async () => {
    const error = Object.assign(new Error("missing"), { archiveCode: "delivery-artifact-missing" });
    const result = await settleDelivery(() => run({ body: fence(finalized) }, { validateFinalized: async () => { throw error; } }), { attempts: 2, sleep: async () => {} });
    expect(result).toEqual({ outcome: "fail", reason: "delivery-artifact-missing" });
    expect(deliveryCheckExitCode(result)).toBe(1);
    const waiting = await settleDelivery(() => run({ body: fence({ version: 3, change: "example-change" }) }), { attempts: 2, sleep: async () => {} });
    expect(waiting.outcome).toBe("wait");
    expect(deliveryCheckExitCode(waiting)).toBe(1);
  });

  it("writes a non-certifying superseded notice to the command summary", async () => {
    const root = await mkdtemp(join(tmpdir(), "delivery-check-status-"));
    try {
      const summary = join(root, "summary.md"), lines: string[] = [];
      const replacement = "d".repeat(40);
      const result = await main({ GITHUB_REPOSITORY: "owner/repo", DELIVERY_PR_NUMBER: "5", DELIVERY_EXPECTED_HEAD: head, GITHUB_STEP_SUMMARY: summary }, {
        reader: { repository: "owner/repo", prefix: "/repos/owner/repo", get: async () => ({ number: 5, state: "open", draft: false,
          head: { sha: replacement, repo: { full_name: "owner/repo" } }, base: { repo: { full_name: "owner/repo" } } }) }, log: line => lines.push(line),
      });
      expect(result.outcome).toBe("superseded");
      expect(lines.join("\n")).toContain("::notice title=Delivery superseded::");
      expect(lines.join("\n")).not.toContain("::error");
      expect(await readFile(summary, "utf8")).toContain("certifies neither head");
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it.each(["body", "target", "draft"])("does not certify a same-head %s mutation", async kind => {
    const pull = { number: 5, state: "open", draft: false, body: fence(finalized), head: { sha: head }, base: { sha: "a".repeat(40) } };
    const changed = { ...pull, ...(kind === "body" ? { body: "changed" } : kind === "target" ? { base: { sha: "c".repeat(40) } } : { draft: true }) };
    let reads = 0;
    const reader = { prefix: "/repos/owner/repo", get: async () => ++reads === 1 ? pull : changed };
    await expect(run({}, { reader })).resolves.toEqual({ outcome: "wait", reason: "snapshot-changed" });
  });

  it.each(["delivery-artifact-missing", "delivery-unexpected-openspec-path", "openspec-operation", "finalization-merge-conflict",
    "missing-implementation-association", "implementation-progress-incomplete", "tasks-incomplete", "new-refusal"])("keeps stable %s red with a safe repair", async reason => {
    const result = await run({ body: fence(finalized) }, { validateFinalized: async () => {
      throw Object.assign(new Error(reason), { archiveCode: reason, archiveDetail: "diagnostic\n::error:: <script> %0A" });
    } });
    expect(deliveryCheckExitCode(result)).toBe(1);
    const lines: string[] = [];
    await reportCheckResult(result, {}, line => lines.push(line));
    expect(lines.at(-1)).toMatch(/^::error title=Delivery::/);
    expect(lines.at(-1)).toContain(reason + ": ");
    expect(lines.at(-1)).not.toContain("<script>");
    expect(lines.at(-1)).toContain("%250A");
    expect(describeResult(result)).toContain("Repair: ");
  });

  it("retries only proven transient target evidence, never a missing immutable artifact", async () => {
    let reads = 0;
    const result = await settleDelivery(async () => ++reads === 1 ? { outcome: "fail", reason: "delivery-target-stale" } : { outcome: "pass", reason: "finalized" }, { sleep: async () => {} });
    expect(result.outcome).toBe("pass");
    expect(reads).toBe(2);
  });

  it("actual required-check CLI fails invalid events with a summary and one-line repair", async () => {
    const root = await mkdtemp(join(tmpdir(), "delivery-check-cli-"));
    try {
      const summary = join(root, "summary.md");
      const result = await promisify(execFile)(process.execPath, [resolve("scripts/delivery-check.mjs")], {
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GITHUB_REPOSITORY: "owner/repo",
          DELIVERY_PR_NUMBER: "0", DELIVERY_EXPECTED_HEAD: head, GITHUB_STEP_SUMMARY: summary }, timeout: 10_000,
      }).then(() => { throw new Error("CLI incorrectly succeeded"); }, error => error);
      expect(result.code).toBe(1);
      expect(result.stdout).toContain("::error title=Delivery::event-identity: Restore trustworthy event");
      expect(await readFile(summary, "utf8")).toContain("Repair: Restore trustworthy event");
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("explains each result for the job summary", () => {
    expect(describeResult({ outcome: "wait", reason: "awaiting-finalization" })).toContain("delivery bot finalizes");
    expect(describeResult({ outcome: "fail", reason: "delivery-target-stale", detail: "x" })).toContain("`delivery-target-stale` (x)");
  });
});
