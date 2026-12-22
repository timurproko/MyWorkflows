import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

// Documentation contracts, not a claim that prose sandboxes arbitrary agent tools.
const skill = await readFile(new URL("../skills/change-delivery/SKILL.md", import.meta.url), "utf8");
const section = skill.split("## Live folders\n")[1]?.split("## 1. Start\n")[0] ?? "";
const docs = await readFile(new URL("../docs/delivery-live.md", import.meta.url), "utf8");
const template = await readFile(new URL("../templates/AGENTS.md", import.meta.url), "utf8");
const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");

function contains(text: string, phrases: string[]) {
  const normalized = text.replace(/\s+/g, " ");
  for (const phrase of phrases) expect(normalized).toContain(phrase);
}

describe("general live-folder guidance", () => {
  it("keeps exact request and receipt checks with opt-in app defaults only", () => {
    expect(skill.match(/^## Live folders$/gm)).toHaveLength(1);
    expect(section).not.toMatch(/xrb-panel|xrb-workspace|app\.json|projects\//i);
    contains(skill, ["withhold only repo-granted app inference, live commits, batching and recorded plan approval",
      "An explicit live-folder request still uses the shared Live folders flow and its receipt checks"]);
    contains(section, ["Before `delivery start`", "brief explicitly says **live**", "names one exact folder",
      "an unavailable policy does not cancel that explicit authorization or waive any receipt checks",
      "A found marker alone grants nothing", "default 8 hours, maximum 24", "Expiry ends permission immediately",
      "`live.defaultFolders` (default `[]`)", "`delivery live app <app> --json`", "single `matched` result",
      "`delivery live on <folder> --for 8h`", "Reuse an active receipt without renewing", "An explicit request for normal delivery wins",
      "no agent-session token or reactivation is needed", "never cross links, nested repositories"]);
  });

  it("keeps default no-commit behavior and narrows opt-in commits to explicit owned files", () => {
    contains(section, ["`live.agentCommits` (default `false`)", "By default the live agent does not stage or commit",
      "unless the person says **no commits**", "uncommitted edits in a file", "leave that file alone at commit time and report it",
      "same branch and expected worktree/index state", "never directories, globs or `git add -A`",
      "`git --literal-pathspecs add -- <new-owned-files>`", "`git --literal-pathspecs commit --only -m \"type(scope): subject\" -- <owned-files>`",
      "never a bare commit", "No `push`, `reset`, `stash`, `checkout`, rebase", "the live agent does not push"]);
  });

  it("keeps project isolation, publication, service and reporting safeguards", () => {
    contains(section, ["no task worktree, branch, plan, PR or OpenSpec change", "Outside it, normal delivery still applies; split mixed work",
      "canonical path-component containment", "Do not stop/restart an existing live server/panel", "Keep tests/builds and scratch inside the allowed subtree",
      "Report **live**, the exact folder", "commit SHA if any", "uncommitted state and gaps", "ban on published markers"]);
    expect(skill).toContain("Never mark a PR ready yourself");
    expect(skill).toContain("Implement only after the maintainer approves the plan");
  });

  it("puts discovery in the managed template but behavioral rules in the shared skill", () => {
    expect(template).toContain("`delivery repo-rules --json`");
    expect(template).not.toMatch(/delivery live on|\.delivery-live|8 hours|session token|worktree|draft/i);
    expect(readme).toContain("skills/change-delivery/SKILL.md#live-folders");
    contains(docs, ["not consumer repository prose", "not a filesystem sandbox", "Physical removal is lazy", ".git/info/exclude",
      "added then deleted in introduced PR commits", "says no commits", "do not write its runtime/library copies or restart the existing"]);
  });
});
