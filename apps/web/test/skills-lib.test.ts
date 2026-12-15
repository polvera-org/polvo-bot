import { describe, expect, it } from "vitest";

import type { MarketEntry, Skill } from "../src/api";
import {
  compareVersions,
  copyName,
  headingsOf,
  listingOf,
  matchesSkill,
  nameList,
  originOf,
  trimLine,
  updateFor,
  wantsOutline,
} from "../src/routes/skills/lib";
import { keepVersion, keptVersion } from "../src/routes/skills/store";

const skill = (over: Partial<Skill> = {}): Skill =>
  ({
    id: "s1",
    name: "research-digest",
    description: "d",
    body: "",
    files: [],
    isBundled: true,
    bundledVersion: "1.0.0",
    createdByKind: "agent",
    createdById: "market",
    createdAt: "",
    updatedAt: "",
    ...over,
  });
const entry = (over: Partial<MarketEntry> = {}): MarketEntry =>
  ({
    id: "skill.research-digest",
    kind: "skill",
    name: "research-digest",
    summary: "Now keeps five stories.",
    version: "1.1.0",
    installed: true,
    installedId: "s1",
    ...over,
  }) as MarketEntry;

describe("skills lib", () => {
  it("tells who made a skill", () => {
    expect(originOf({ isBundled: true, createdByKind: "agent" })).toBe("market");
    expect(originOf({ isBundled: false, createdByKind: "agent" })).toBe("agent");
    expect(originOf({ isBundled: false, createdByKind: "user" })).toBe("yours");
  });

  it("trims a line on a word and keeps short ones whole", () => {
    expect(trimLine("Short one.")).toBe("Short one.");
    const long =
      "Use this when asked to build a small website or a landing page, so it comes out clean and readable for everyone.";
    const t = trimLine(long, 60);
    expect(t.endsWith("…")).toBe(true);
    expect(t.length).toBeLessThanOrEqual(61);
    expect(long.startsWith(t.slice(0, -1))).toBe(true);
  });

  it("searches name and line", () => {
    expect(matchesSkill({ name: "fact-check", description: "Check every claim" }, "CLAIM")).toBe(
      true,
    );
    expect(matchesSkill({ name: "fact-check", description: "Check" }, "digest")).toBe(false);
    expect(matchesSkill({ name: "a", description: "b" }, "  ")).toBe(true);
  });

  it("finds headings outside code fences", () => {
    const body =
      "# One\n\ntext\n```\n# not a heading\n```\n## Two **bold**\n### [Three](http://x)\n";
    expect(headingsOf(body)).toEqual([
      { level: 1, text: "One" },
      { level: 2, text: "Two bold" },
      { level: 3, text: "Three" },
    ]);
  });

  it("offers an outline only for a long page with several headings", () => {
    expect(wantsOutline("# a\n## b\n")).toBe(false);
    const long = Array.from({ length: 6 }, (_, i) => `## Part ${i}\n${"word ".repeat(80)}`).join(
      "\n",
    );
    expect(wantsOutline(long)).toBe(true);
  });

  it("names a copy that is free", () => {
    expect(copyName("fact-check", new Set())).toBe("fact-check-copy");
    expect(copyName("fact-check", new Set(["fact-check-copy"]))).toBe("fact-check-copy-2");
    expect(copyName("x".repeat(64), new Set()).length).toBeLessThanOrEqual(64);
  });

  it("compares versions number by number", () => {
    expect(compareVersions("1.9.0", "1.10.0")).toBe(-1);
    expect(compareVersions("2.0", "2.0.0")).toBe(0);
    expect(compareVersions("1.2.1", "1.2.0")).toBe(1);
  });

  it("finds an update only when the listing is newer", () => {
    expect(updateFor(skill(), [entry()])?.version).toBe("1.1.0");
    expect(updateFor(skill(), [entry({ version: "1.0.0" })])).toBeNull();
    expect(updateFor(skill({ isBundled: false }), [entry()])).toBeNull();
    expect(listingOf(skill({ id: "other" }), [entry({ installedId: null })])?.id).toBe(
      "skill.research-digest",
    );
  });

  it("lists names for a sentence", () => {
    expect(nameList(["A"])).toBe("A");
    expect(nameList(["A", "B"])).toBe("A and B");
    expect(nameList(["A", "B", "C", "D"])).toBe("A, B and 2 more");
  });

  it("remembers keeping yours, per version", () => {
    window.localStorage.clear();
    expect(keptVersion("s1", "1.1.0")).toBe(false);
    keepVersion("s1", "1.1.0");
    expect(keptVersion("s1", "1.1.0")).toBe(true);
    expect(keptVersion("s1", "1.2.0")).toBe(false);
  });
});
