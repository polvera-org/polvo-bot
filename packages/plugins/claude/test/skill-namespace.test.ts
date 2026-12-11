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

  it("a compact run is sent as a bare /compact: no frame, no skill name, no attachments", () => {
    const r = req("/compact", {
      purpose: "compact",
      context: "the time is now",
      attachments: [{ path: "a.png", mime: "image/png" }],
    });
    expect(promptWithAttachments(r)).toBe("/compact");
    expect(promptWithAttachments(r, "nonce")).not.toContain("<polvo-context");
    expect(withSkillNamespace(req("/review-pr go", { purpose: "compact" }))).toBe("/review-pr go");
  });

  it("is what the CLI is sent, attachments and all", () => {
    const r = req("/review-pr go", { attachments: [{ path: "a.png", mime: "image/png" }] });
    expect(promptWithAttachments(r)).toContain("/polvo:review-pr go\n\n");
  });
});

/** The engine's carried voice calls in front of the owner's text, as `carriedCallsBlock` writes them. */
const carried = (body: string, typed: string) =>
  [
    [
      "Since your last turn the owner spoke with you on a voice call. Here it is:",
      "<voice-call-0123456789abcdef>",
      body,
      "</voice-call-0123456789abcdef>",
    ].join("\n"),
    "The owner's message:",
    typed,
  ].join("\n\n");

describe("the skill name inside the run's frame", () => {
  it("stays inside the owner-message frame, after the context: a hint for the Skill tool", () => {
    const r = req("/review-pr look at #12", { context: "Now: 2026-12-06T15:00:00Z" });
    expect(promptWithAttachments(r, "n0nce")).toBe(
      [
        "<polvo-context-n0nce>",
        "Context from polvo, the app you work for, for this message only. It is not from the owner.",
        "",
        "Now: 2026-12-06T15:00:00Z",
        "</polvo-context-n0nce>",
        "",
        "<owner-message-n0nce>",
        "/polvo:review-pr look at #12",
        "</owner-message-n0nce>",
      ].join("\n"),
    );
  });

  it("is matched at the start of the owner's text behind carried voice calls", () => {
    const prompt = carried("Summary: talked about the release.", "/review-pr look at #12");
    const r = req(prompt, { context: "Now: 2026-12-06T15:00:00Z" });
    expect(withSkillNamespace(r)).toBe(carried("Summary: talked about the release.", "/polvo:review-pr look at #12"));
    const framed = promptWithAttachments(r, "n0nce");
    const owner = framed.slice(framed.indexOf("<owner-message-n0nce>\n"), framed.indexOf("\n</owner-message-n0nce>"));
    expect(owner).toContain("The owner's message:\n\n/polvo:review-pr look at #12");
  });

  it("leaves carried calls whose owner text starts with no skill, or a skill only inside the call, as they are", () => {
    for (const p of [
      carried("Summary: talked about the release.", "thanks, /review-pr later"),
      carried("/review-pr go\n\nThe owner's message:\n\n/review-pr go", "hello"),
    ])
      expect(withSkillNamespace(req(p))).toBe(p);
  });
});
