import { describe, expect, it } from "vitest";

import { matchSkills, skillToken } from "../src/routes/chat/skillCommands";

const SKILLS = [
  { name: "review-pr", description: "Review a pull request line by line" },
  { name: "plan-week", description: "Plan the week from the calendar" },
  { name: "weekly-report", description: "Write the weekly report" },
  // Same name as an app command: the app command runs, so the skill is never offered or marked.
  { name: "diff", description: "A skill named like an app command" },
  // Named like the retired /new: typed alone it shows the hint and is never sent, so likewise.
  { name: "new", description: "A skill named like the retired command" },
];
const names = (input: string) => matchSkills(input, SKILLS).map((s) => s.name);

describe("matchSkills", () => {
  it("offers every skill for a bare slash, minus those an app command shadows", () => {
    expect(names("/")).toEqual(["review-pr", "plan-week", "weekly-report"]);
    expect(names("/ne")).toEqual([]);
    expect(names("/new")).toEqual([]);
  });

  it("filters by the start of the name, then (from two letters) by a word of the name or description", () => {
    expect(names("/p")).toEqual(["plan-week"]);
    expect(names("/re")).toEqual(["review-pr", "weekly-report"]);
    expect(names("/week")).toEqual(["weekly-report", "plan-week"]);
    expect(names("/calendar")).toEqual(["plan-week"]);
  });

  it("takes hyphens and digits as part of the name, any case", () => {
    expect(names("/review-")).toEqual(["review-pr"]);
    expect(names("/REVIEW-P")).toEqual(["review-pr"]);
    expect(names("/review-pr")).toEqual(["review-pr"]);
  });

  it("stops offering once the text is a message: a space, a new line, no slash, or nothing matches", () => {
    expect(names("/review-pr ")).toEqual([]);
    expect(names("/review-pr please")).toEqual([]);
    expect(names("/re\n")).toEqual([]);
    expect(names("review")).toEqual([]);
    expect(names(" /review")).toEqual([]);
    expect(names("/zzz")).toEqual([]);
    expect(matchSkills("/", [])).toEqual([]);
  });
});

describe("skillToken", () => {
  it("marks a known skill typed at the start, alone or followed by words", () => {
    expect(skillToken("/review-pr", SKILLS)).toEqual({ name: "review-pr", length: 10 });
    expect(skillToken("/review-pr look at #12", SKILLS)).toEqual({ name: "review-pr", length: 10 });
    expect(skillToken("/plan-week\nand Friday", SKILLS)).toEqual({ name: "plan-week", length: 10 });
  });

  it("marks nothing for an unknown name, a half-typed one, an app command or a slash mid-text", () => {
    expect(skillToken("/review", SKILLS)).toBeNull();
    expect(skillToken("/review-prx", SKILLS)).toBeNull();
    expect(skillToken("/diff", SKILLS)).toBeNull();
    expect(skillToken("/new", SKILLS)).toBeNull();
    expect(skillToken("/new chat", SKILLS)).toBeNull();
    expect(skillToken("please /review-pr", SKILLS)).toBeNull();
    expect(skillToken("", SKILLS)).toBeNull();
  });

  it("matches the name case-sensitively, as the harness reads it", () => {
    expect(skillToken("/Review-PR", SKILLS)).toBeNull();
  });
});
