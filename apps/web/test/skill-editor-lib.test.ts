import { describe, expect, it } from "vitest";

import { skillSlug, skillTitle } from "../src/lib/skills";
import { applyFormat } from "../src/routes/skills/editor/format";
import {
  changeList,
  firstSentence,
  nameProblem,
  outlineFrom,
  slugName,
  suggestDescription,
  suggestName,
  titleOf,
  validate,
  blankForm,
} from "../src/routes/skills/editor/form";

describe("reading the writing", () => {
  const body = "# Fact check!\n\nCheck every claim against a source. Then rate it.\n\n- one\n";
  it("finds the title, name and first sentence", () => {
    expect(titleOf(body)).toBe("Fact check!");
    expect(suggestName(body)).toBe("Fact check");
    expect(firstSentence(body)).toBe("Check every claim against a source.");
    expect(titleOf("")).toBe("");
  });
  it("suggests a use-this-when line a person can edit", () => {
    expect(suggestDescription(body)).toMatch(/^Use this when the task is about fact check!?/);
    expect(suggestDescription("# Build a small site\n\nSay who it is for.")).toMatch(
      /^Use this when asked to build a small site\./,
    );
    expect(suggestDescription("")).toBe("");
  });
  it("takes a name in plain words, and never asks for dashes", () => {
    expect(slugName("Café  Menu / Prices")).toBe("cafe-menu-prices");
    expect(nameProblem("fact-check", [])).toBeUndefined();
    expect(nameProblem("Fact Check", [])).toBeUndefined();
    // Taken is decided by what gets stored, however it was typed.
    expect(nameProblem("Fact check!", ["fact-check"])).toMatch(/already/);
    expect(nameProblem("???", [])).toMatch(/letters or numbers/);
    expect(nameProblem("", [])).toMatch(/Give it a short name/);
  });
  it("shows a stored name as words and stores words as a name", () => {
    expect(skillTitle("build-a-page")).toBe("Build a page");
    expect(skillTitle("Already words")).toBe("Already words");
    expect(skillTitle(undefined)).toBe("");
    expect(skillSlug("Café  Menu / Prices")).toBe("cafe-menu-prices");
    expect(skillSlug("x".repeat(80))).toHaveLength(64);
    expect(skillSlug(skillTitle("fact-check"))).toBe("fact-check");
  });
});

describe("validation and changes", () => {
  it("asks for the writing, a name and a description", () => {
    expect(Object.keys(validate(blankForm(), [])).sort()).toEqual(["body", "description", "name"]);
    expect(
      validate({ ...blankForm(), body: "x", name: "a", description: "Use this when x" }, []),
    ).toEqual({});
  });
  it("lists what changed, including agents", () => {
    const a = { ...blankForm(), body: "a\nb", name: "x", description: "d", agents: ["1"] };
    const b = { ...a, body: "a\nc", agents: ["2"] };
    const keys = changeList(a, b, (id) => `agent ${id}`).map((c) => c.key);
    expect(keys).toEqual(["body", "added", "removed"]);
  });
  it("builds an outline from the answers", () => {
    const o = outlineFrom({
      purpose: "tidy a listing",
      goodResult: "short",
      rules: "",
      example: "",
    });
    expect(o.body).toMatch(/^# Tidy a listing/);
    expect(o.body).toMatch(/## A good result\n- Short\./);
    expect(o.name).toBe("Tidy a listing");
  });
});

describe("toolbar formatting", () => {
  it("cycles a heading and toggles a list", () => {
    const h = applyFormat("Steps", 0, 0, "heading");
    expect(h.value).toBe("## Steps");
    expect(applyFormat(h.value, 0, 0, "heading").value).toBe("### Steps");
    expect(applyFormat("### Steps", 0, 0, "heading").value).toBe("Steps");
    const l = applyFormat("one\ntwo", 0, 7, "list");
    expect(l.value).toBe("- one\n- two");
    expect(applyFormat(l.value, 0, l.value.length, "list").value).toBe("one\ntwo");
  });
  it("wraps the word under the cursor and takes it off again", () => {
    const b = applyFormat("say hello now", 6, 6, "bold");
    expect(b.value).toBe("say **hello** now");
    expect(applyFormat(b.value, b.start - 2, b.end + 2, "bold").value).toBe("say hello now");
    expect(applyFormat("run it", 4, 6, "code").value).toBe("run `it`");
    const k = applyFormat("see docs", 4, 8, "link");
    expect(k.value).toBe("see [docs](https://)");
    expect(k.value.slice(k.start, k.end)).toBe("https://");
  });
});
