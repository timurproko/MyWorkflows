import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

// Documentation contract: under recorded approval, only a plan that holds a real choice waits for the maintainer.
const read = async (path: string) => (await readFile(new URL(`../${path}`, import.meta.url), "utf8")).replace(/\s+/g, " ");

describe("recorded plan approval", () => {
  it("takes the request as the approval of a plan without a real choice, in every place that states the rule", async () => {
    for (const path of ["skills/change-delivery/SKILL.md", "README.md", "docs/delivery-repo-rules.md"]) {
      const text = await read(path);
      expect(text, path).toContain("the agent host's task for it) is the recorded approval");
      expect(text, path).toContain("a new look, a new feature or a choice between options");
    }
    const skill = await read("skills/change-delivery/SKILL.md");
    for (const term of ["record in its `proposal.md` that the request approved it", "goes on without stopping",
      "A scope change that stays inside the request updates the plan and goes on; one that adds a real choice stops and asks",
      "Reviews, checks and merge rules stay the same either way"]) {
      expect(skill, term).toContain(term);
    }
    expect(skill).not.toContain("whose recorded approval of that exact revision and the maintainer's answers is the gate before code");
    expect(skill).not.toContain("the maintainer approves the changed revision in the agent host before work continues");
    expect(skill).not.toContain("Plan handoff, as a draft PR or a recorded approval, still stops for approval");
  });
});
