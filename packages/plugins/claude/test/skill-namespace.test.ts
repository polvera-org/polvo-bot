import { describe, expect, it } from "vitest";

import { removeRunDirs, tempRunRequest } from "@polvo/kernel/testing";

import { promptWithAttachments, withSkillNamespace } from "../src/harness.js";

const SKILLS = [
  { name: "review-pr", description: "Review a pull request", body: "b" },
  { name: "plan-week", description: "Plan the week", body: "b" },
];

const req = (prompt: string, over: Parameters<typeof tempRunRequest>[0] = {}) => {
  const r = tempRunRequest({ prompt, skills: SKILLS, ...over });
  removeRunDirs(r);
  return r;
};

describe("a message that starts with one of the run's skills", () => {
  it("names it as the skills plugin loads it", () => {
    expect(withSkillNamespace(req("/review-pr look at #12"))).toBe("/polvo:review-pr look at #12");
    expect(withSkillNamespace(req("/plan-week"))).toBe("/polvo:plan-week");
    expect(withSkillNamespace(req("/plan-week\nand Friday"))).toBe("/polvo:plan-week\nand Friday");
  });

  it("leaves an unknown slash, an app command, a half name or a slash mid-text as typed", () => {
    for (const p of ["/review", "/review-prx go", "/clear", "/diff", "please /review-pr", "/Review-PR", "review-pr"])
      expect(withSkillNamespace(req(p))).toBe(p);
  });

  it("leaves it as typed when the run gets no skills plugin: no skills, untrusted, a summary", () => {
    expect(withSkillNamespace(req("/review-pr go", { skills: [] }))).toBe("/review-pr go");
    expect(withSkillNamespace(req("/review-pr go", { profile: "untrusted" }))).toBe("/review-pr go");
    expect(withSkillNamespace(req("/review-pr go", { purpose: "summary" }))).toBe("/review-pr go");
  });

  it("is what the CLI is sent, attachments and all", () => {
    const r = req("/review-pr go", { attachments: [{ path: "a.png", mime: "image/png" }] });
    expect(promptWithAttachments(r)).toContain("/polvo:review-pr go\n\n");
  });
});
