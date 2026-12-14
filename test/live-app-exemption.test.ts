import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

// Documentation contracts, not a claim that prose sandboxes arbitrary agent tools.
const skill = await readFile(new URL("../skills/change-delivery/SKILL.md", import.meta.url), "utf8");
const section = skill.split("## Live folders\n")[1]?.split("## 1. Start\n")[0] ?? "";
const docs = await readFile(new URL("../docs/delivery-live.md", import.meta.url), "utf8");
const template = await readFile(new URL("../templates/AGENTS.md", import.meta.url), "utf8");
const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");

describe("general live-folder guidance", () => {
  it("has one short skill-owned section before normal delivery without repository opt-ins", () => {
    expect(skill.match(/^## Live folders$/gm)).toHaveLength(1);
    expect(section.length).toBeGreaterThan(100);
    expect(section.length).toBeLessThan(3000);
    expect(section).toContain("Before `delivery start`");
    expect(section).toContain("not a repository delivery rule");
    expect(skill).toContain("A repository states no delivery rule");
    expect(skill).toContain("A rule found there is void");
    expect(section).not.toMatch(/xrb-panel|xrb-workspace|app\.json|projects\//i);
  });

  it("requires the person's explicit request and an exact live-folder brief for each worker", () => {
    expect(section).toContain("brief explicitly says **live**");
    expect(section).toContain("names one exact folder");
    expect(section).toContain("person's explicit request");
    expect(section).toContain("A found marker alone grants nothing");
    expect(section).toContain("Never create/renew one just to skip it");
    expect(docs).toContain("Each worker's brief must say **live**, name the exact folder");
    expect(docs).toContain("do not write its runtime/library copies or restart the existing");
  });

  it("shares one bounded person request across fresh/parallel workers without agent-session binding", () => {
    expect(section).toContain("person/coordinator enables the request once");
    expect(section).toContain("Fresh or parallel workers");
    expect(section).toContain("no agent-session token or reactivation");
    expect(section).toContain("default 8 hours, maximum 24");
    expect(section).toContain("`delivery live off <folder>`");
    expect(section).toContain("Expiry ends permission immediately");
    expect(section).toContain("expired, unexplained, redirected or mismatched state means normal delivery");
  });

  it("limits scope, Git actions, server actions and reports without altering the normal flow", () => {
    expect(section).toContain("no task worktree, branch, plan, PR or OpenSpec change");
    expect(section).toContain("Outside it, normal delivery still applies; split mixed work");
    expect(section).toContain("canonical path-component containment");
    expect(section).toContain("never cross links, nested");
    for (const command of ["git add", "commit", "push", "reset", "stash", "checkout"]) expect(section).toContain(`\`${command}\``);
    expect(section).toContain("switch/restore/clean/merge/rebase/ref/index");
    expect(section).toContain("Do not stop/restart an existing live server/panel");
    expect(section).toContain("Keep tests/builds and scratch inside the allowed subtree");
    expect(section).toContain("Report **live**, the exact");
    expect(section).toContain("uncommitted state and gaps");
    expect(skill).toContain("Never mark a PR ready yourself");
    expect(skill).toContain("Implement only after the maintainer approves the plan");
  });

  it("points the unchanged shared-template contract at the skill rather than restating an exemption", () => {
    expect(template).toContain("Only the skill sets delivery rules, including Live folders");
    expect(template).not.toMatch(/delivery live on|\.delivery-live|8 hours|session token|worktree|draft/i);
    expect(readme).toContain("skills/change-delivery/SKILL.md#live-folders");
    expect(docs).toContain("not consumer repository");
    expect(docs).toContain("not a filesystem sandbox");
    expect(docs).toContain("Physical removal is lazy");
    expect(docs).toContain(".git/info/exclude");
    expect(docs).toContain("added then deleted in introduced PR commits");
  });
});
