import { describe, expect, it } from "vitest";
import { loadBaseLabels } from "../scripts/repository-labels.mjs";
import { reviewBlockers, hasUnreconciledReviewAssignment } from "../scripts/ready-label-policy.mjs";

const botLogin = "delivery[bot]", head = "a".repeat(40);
async function fixture() {
  const manifest = await loadBaseLabels();
  const label = (id: number, role: string, hour: number, actor = "owner") => ({ id, event: "labeled", actor: { login: actor },
    created_at: `2026-12-03T${String(hour).padStart(2, "0")}:00:00Z`, label: { name: manifest.labels[role].name } });
  const review = (id: number, state: string, hour: number, actor = "owner") => ({ id, state, user: { login: actor }, commit_id: head,
    submitted_at: `2026-12-03T${String(hour).padStart(2, "0")}:00:00Z` });
  const blocked = (events: any[], reviews: any[] = []) => reviewBlockers({ events, reviews, manifest, botLogin }).changesRequested;
  return { manifest, label, review, blocked };
}

describe("review and rework obligations, independent of check success", () => {
  it.each(["under-review", "review-approved", "merge-ready"])("external Build after %s starts a sticky rework obligation", async role => {
    const f = await fixture();
    const events = [f.label(1, role, 10, role === "merge-ready" ? botLogin : "owner"), f.label(2, "review-changes-needed", 11)];
    expect(f.blocked(events)).toBe(true);
    expect(f.blocked([...events].reverse(), [f.review(3, "COMMENTED", 12)])).toBe(true);
    expect(f.blocked(events, [f.review(4, "APPROVED", 12)])).toBe(false);
    expect(f.blocked([...events, f.label(5, "review-approved", 12)])).toBe(false);
  });
  it("initial Build and generated stage churn never request review", async () => {
    const f = await fixture();
    expect(f.blocked([f.label(1, "review-changes-needed", 10)])).toBe(false);
    expect(f.blocked([f.label(1, "merge-ready", 10, botLogin), f.label(2, "review-changes-needed", 11, botLogin)])).toBe(false);
    expect(f.blocked([f.label(1, "review-approved", 10), f.label(2, "review-changes-needed", 11, botLogin)])).toBe(false);
  });
  it("native approval also establishes a reviewed lifecycle for later external rework", async () => {
    const f = await fixture();
    const events = [f.label(2, "review-changes-needed", 11)];
    expect(f.blocked(events, [f.review(1, "APPROVED", 10)])).toBe(true);
    expect(f.blocked(events, [f.review(1, "APPROVED", 10), f.review(3, "APPROVED", 12)])).toBe(false);
  });
  it.each([1, 9999])("equal-second native approval cannot resolve rework regardless of endpoint id %s", async id => {
    const f = await fixture();
    expect(f.blocked([f.label(10, "review-approved", 10), f.label(20, "review-changes-needed", 11)], [f.review(id, "APPROVED", 11)])).toBe(true);
  });
  it.each([1, 200])("the FIRST native approval plus same-second Build is rework regardless of issue-event id %s", async id => {
    const f = await fixture();
    const events = [f.label(id, "review-changes-needed", 11)];
    const reviews = [f.review(100, "APPROVED", 11)];
    expect(f.blocked(events, reviews)).toBe(true);
    expect(f.blocked(events, [...reviews, f.review(101, "COMMENTED", 12)])).toBe(true);
    expect(f.blocked(events, [...reviews, f.review(102, "APPROVED", 12)])).toBe(false);
  });
  it.each(["under-review", "review-changes-needed"])("does not reconcile %s using a different alias's addition", async role => {
    const f = await fixture(), assigned = [f.manifest.labels[role].name];
    const event = f.label(1, role, 10); event.label.name = f.manifest.labels[role].previousNames[0];
    expect(hasUnreconciledReviewAssignment({ assigned, events: [event], manifest: f.manifest })).toBe(true);
    event.label.name = assigned[0];
    expect(hasUnreconciledReviewAssignment({ assigned, events: [event], manifest: f.manifest })).toBe(false);
  });
  it("own Approved/Ready writes and a new Review cannot resolve an outstanding rework", async () => {
    const f = await fixture();
    const events = [f.label(1, "review-approved", 9), f.label(2, "review-changes-needed", 10),
      f.label(3, "review-approved", 11, botLogin), f.label(4, "merge-ready", 12, botLogin), f.label(5, "under-review", 13)];
    expect(f.blocked(events)).toBe(true);
  });
  it("reopening retires prior-lifecycle label rework, not unresolved native requests", async () => {
    const f = await fixture();
    const events = [f.label(1, "under-review", 9), f.label(2, "review-changes-needed", 10),
      { id: 3, event: "reopened", created_at: "2026-12-03T11:00:00Z" }, f.label(4, "review-changes-needed", 12)];
    expect(f.blocked(events)).toBe(false);
    expect(f.blocked(events, [f.review(5, "CHANGES_REQUESTED", 10)])).toBe(true);
  });
  it("native request needs its reviewer's resolution; dismissal remains supported", async () => {
    const f = await fixture();
    const requested = f.review(1, "CHANGES_REQUESTED", 9, "reviewer");
    expect(f.blocked([], [requested, f.review(2, "COMMENTED", 10, "reviewer"), f.review(3, "APPROVED", 11, "another")])).toBe(true);
    expect(f.blocked([], [requested, f.review(4, "DISMISSED", 12, "reviewer")])).toBe(false);
  });
});
