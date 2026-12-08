import { describe, expect, it } from "vitest";

import { lineDiff } from "../src/lib/diff";
import {
  autonomyBlock,
  blankForm,
  changeList,
  parseUsd,
  sameForm,
  starterInstructions,
  toCreateInput,
  toPatch,
  validate,
} from "../src/routes/agents/editor/form";
import { draftKey, readDraft } from "../src/routes/agents/editor/draftStore";
import {
  BLOCK_START,
  ensureTraits,
  syncTraits,
  toggleTrait,
  traitLines,
  withoutStyleBlock,
} from "../src/routes/agents/editor/traits";

const warm = "- Keep a warm, encouraging tone.";
const plain = "- Be direct and brief. Skip small talk and filler.";

describe("traits", () => {
  it("allows one choice per group and unchooses on a second tap", () => {
    expect(toggleTrait([], "warm")).toEqual(["warm"]);
    expect(toggleTrait(["warm"], "plain")).toEqual(["plain"]);
    expect(toggleTrait(["warm"], "quick")).toEqual(["warm", "quick"]);
    expect(toggleTrait(["warm"], "warm")).toEqual([]);
  });

  it("writes a delimited block and takes the line out again", () => {
    const withLine = syncTraits("Be useful.", [], ["warm"]);
    expect(withLine).toContain(BLOCK_START);
    expect(withLine).toContain(warm);
    expect(withLine.startsWith("Be useful.")).toBe(true);
    const gone = syncTraits(withLine, ["warm"], []);
    expect(gone).toBe("Be useful.");
  });

  it("swaps a line inside the same block and keeps the owner's own words", () => {
    let t = syncTraits("My own rule.", [], ["warm"]);
    t = syncTraits(t, ["warm"], ["plain"]);
    expect(t).toContain(plain);
    expect(t).not.toContain(warm);
    expect(t).toContain("My own rule.");
    expect(t.split(BLOCK_START)).toHaveLength(2);
  });

  it("does not add a line that is already there", () => {
    const t = ensureTraits(`Intro\n${warm}`, ["warm"]);
    expect(t.split("\n").filter((l) => l === warm)).toHaveLength(1);
    expect(t).not.toContain(BLOCK_START);
  });

  it("cuts the block out for the writing help", () => {
    expect(withoutStyleBlock(syncTraits("Hello", [], ["warm"]))).toBe("Hello");
    expect(traitLines(["warm", "quick"])).toHaveLength(2);
  });
});

describe("line diff", () => {
  it("marks added and removed lines", () => {
    const d = lineDiff("a\nb\nc", "a\nc\nd");
    expect(d.filter((l) => l.kind === "removed").map((l) => l.text)).toEqual(["b"]);
    expect(d.filter((l) => l.kind === "added").map((l) => l.text)).toEqual(["d"]);
  });
});

describe("form", () => {
  it("needs a name and a sentence, and says what to do", () => {
    const e = validate(blankForm(), []);
    expect(e.name).toMatch(/Give it a name/);
    expect(e.job).toMatch(/one sentence/);
    expect(validate({ ...blankForm(), name: "Ada", job: "Writes code" }, [])).toEqual({});
    expect(validate({ ...blankForm(), name: " ada ", job: "x" }, ["Ada"]).name).toMatch(/already/);
  });

  it("an edited agent keeping its saved name is never refused, even when another has it too", () => {
    const ori = { ...blankForm(), name: "Ori", job: "Leads" };
    expect(validate(ori, ["Ori"], "Ori")).toEqual({});
    // Its case changed only: still its own name.
    expect(validate({ ...ori, name: "ori " }, ["Ori"], "Ori")).toEqual({});
    // A rename onto another agent's name is still refused.
    expect(validate({ ...ori, name: "Scout" }, ["Ori", "Scout"], "Ori").name).toMatch(/already/);
  });

  it("reads dollars strictly", () => {
    expect(parseUsd("")).toBeNull();
    expect(parseUsd("$12.50")).toBe(12.5);
    expect(parseUsd("12,5")).toBeUndefined();
    expect(parseUsd("-3")).toBeUndefined();
    expect(
      validate({ ...blankForm(), name: "A", job: "b", perRunLimit: "lots" }, []).perRunLimit,
    ).toBeTruthy();
  });

  it("starts a new agent on a random seed and saves the seed normalised", () => {
    const f = { ...blankForm(), name: "Ada Bot", job: "Helps" };
    expect(f.seed).toMatch(/^[a-z0-9]{8}$/);
    expect(blankForm().seed).not.toBe(f.seed);
    expect(toCreateInput(f).avatarSeed).toBe(f.seed);
    expect(toCreateInput({ ...f, seed: "K3J9 Moth" }).avatarSeed).toBe("k3j9-moth");
    // a new agent's emptied field is the slug of its name; an edit's saves none (the slug)
    expect(toCreateInput({ ...f, seed: "" }).avatarSeed).toBe("ada-bot");
    expect(toPatch({ ...f, seed: "mila" }, { ...f, seed: "  " })).toEqual({ avatarSeed: null });
  });

  it("refuses a seed with no letter or digit, and counts a seed differing only in case as no change", () => {
    const f = { ...blankForm(), name: "Ada", job: "Helps", seed: "mila" };
    expect(validate({ ...f, seed: "!!!" }, []).seed).toMatch(/letter or digit/);
    expect(validate(f, []).seed).toBeUndefined();
    expect(toPatch(f, { ...f, seed: "MILA" })).toEqual({});
  });

  it("patches only what changed", () => {
    const base = { ...blankForm(), name: "Ada", job: "Helps", seed: "s" };
    expect(toPatch(base, { ...base, job: "Helps a lot" })).toEqual({ job: "Helps a lot" });
    expect(toPatch(base, base)).toEqual({});
    expect(sameForm(base, { ...base, tools: [...base.tools].reverse() })).toBe(true);
  });

  it("saves the voice as its id, and the default voice as null", () => {
    const base = { ...blankForm(), name: "Ada", job: "Helps", seed: "s" };
    expect(toCreateInput(base).voiceId).toBeNull();
    expect(toCreateInput({ ...base, voiceId: "v1" }).voiceId).toBe("v1");
    const chosen = { ...base, voiceId: "v1" };
    expect(toPatch(base, chosen)).toEqual({ voiceId: "v1" });
    expect(toPatch(chosen, base)).toEqual({ voiceId: null });
    expect(sameForm(base, chosen)).toBe(false);
    const lookups = { skill: String, workspace: String, harness: String, tool: String, login: String };
    expect(changeList(base, chosen, { ...lookups, voice: () => "Rachel" })).toContainEqual(
      expect.objectContaining({ key: "voice", before: "Default voice", after: "Rachel" }),
    );
    // Without the voices read, the id stands in for the name.
    expect(changeList(chosen, base, lookups)).toContainEqual(
      expect.objectContaining({ key: "voice", before: "v1", after: "Default voice" }),
    );
  });

  it("describes changes in words", () => {
    const base = { ...blankForm(), name: "Ada", job: "Helps", seed: "s", instructions: "one\ntwo" };
    const lookups = {
      skill: () => "s",
      workspace: () => "w",
      harness: (id: string) => id,
      tool: (id: string) => id,
      login: () => "l",
    };
    const next = { ...base, instructions: "one\nthree", model: "", harness: "claude" };
    const labels = changeList(base, next, lookups).map((c) => c.label);
    expect(labels).toContain("Instructions");
    expect(labels).toContain("Thinks with");
  });

  it("starts from an outline that names the agent and its job", () => {
    const t = starterInstructions("Ada", "Writes lessons.", ["warm"]);
    expect(t).toMatch(/You are Ada, who writes lessons\./);
    expect(t).toContain(warm);
  });
});

describe("work without asking", () => {
  const server = { available: true, reason: null };
  it("blocks with the reason: a harness that cannot, a server that does not allow", () => {
    // "Polvo picks" is allowed: each run decides once its harness is picked.
    expect(autonomyBlock(undefined, server)).toBeNull();
    expect(autonomyBlock(undefined, { available: false, reason: "No walls." })).toBe("No walls.");
    expect(autonomyBlock({ autonomy: false, autonomyReason: "Cursor cannot." }, server)).toBe(
      "Cursor cannot.",
    );
    expect(autonomyBlock({ autonomy: true }, { available: false, reason: "No walls." })).toBe(
      "No walls.",
    );
    expect(autonomyBlock({ autonomy: true }, undefined)).toMatch(/always ask/);
    expect(autonomyBlock({ autonomy: true }, server)).toBeNull();
  });

  it("is on by default on a new agent, left to the API; off is sent; a patch carries it only when it moved", () => {
    const base = blankForm();
    expect(base.autonomy).toBe(true);
    expect(toCreateInput(base)).not.toHaveProperty("autonomy");
    expect(toCreateInput({ ...base, autonomy: false }).autonomy).toBe(false);
    expect(toPatch(base, { ...base, name: "x" })).not.toHaveProperty("autonomy");
    expect(toPatch(base, { ...base, autonomy: false })).toEqual({ autonomy: false });
  });
});

describe("an agent's spending limit, said per month (settings-simplify §5)", () => {
  it("is shown per month and stored per week", () => {
    const base = { ...blankForm(), name: "Scout", job: "Finds things", monthlyLimit: "" };
    expect(toCreateInput({ ...base, monthlyLimit: "100" }).weeklyLimitUsd).toBe(23.08);
    expect(toCreateInput(base).weeklyLimitUsd).toBeNull();
  });

  it("an untouched limit is never sent again, so a stored weekly value is not rounded", () => {
    const before = { ...blankForm(), name: "Scout", job: "Finds things", monthlyLimit: "60.01" };
    expect(toPatch(before, { ...before, job: "Finds more things" })).not.toHaveProperty(
      "weeklyLimitUsd",
    );
    expect(toPatch(before, { ...before, monthlyLimit: "80" })).toMatchObject({ weeklyLimitUsd: 18.46 });
  });

  it("a draft saved per week comes back per month", () => {
    const key = draftKey("space", "agent");
    window.localStorage.setItem(key, JSON.stringify({ form: { weeklyLimit: "10" } }));
    expect(readDraft(key)?.form.monthlyLimit).toBe("43.33");
    window.localStorage.setItem(key, JSON.stringify({ form: { monthlyLimit: "50", weeklyLimit: "10" } }));
    expect(readDraft(key)?.form.monthlyLimit).toBe("50");
    window.localStorage.removeItem(key);
  });
});
