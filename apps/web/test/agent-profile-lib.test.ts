import { describe, expect, it } from "vitest";

import type { AgentProfileData } from "../src/api/agentProfile";
import {
  accessSentences,
  copyName,
  joinNames,
  nearLimit,
  presenceOf,
  spendLine,
  spendShare,
  thinksWithLine,
} from "../src/routes/agents/profileText";

type Access = AgentProfileData["access"];
const tool = (id: string, does: string, asksFirst = false) => ({ id, label: id, does, asksFirst });

describe("profile wording", () => {
  it("joins names the way a person would", () => {
    expect(joinNames(["a"])).toBe("a");
    expect(joinNames(["a", "b"])).toBe("a and b");
    expect(joinNames(["a", "b", "c"])).toBe("a, b and c");
  });

  it("says what files it can touch, in which folder", () => {
    const access: Access = {
      workspace: { id: "w", name: "polvera-site" },
      tools: [tool("read_file", "read files"), tool("edit_file", "change files")],
      logins: [],
    };
    expect(accessSentences(access)).toEqual(["Can read and write files in polvera-site."]);
    expect(
      accessSentences({ ...access, tools: [tool("read_file", "read files")] }),
    ).toEqual(["Can read files in polvera-site."]);
  });

  it("names every folder, and which one each chat starts in", () => {
    const access: Access = {
      workspace: { id: "w", name: "site" },
      otherWorkspaces: [
        { id: "a", name: "api" },
        { id: "d", name: "docs" },
      ],
      tools: [tool("read_file", "read files")],
      logins: [],
    };
    expect(accessSentences(access)).toEqual([
      "Can read files in site (where each chat starts), api and docs.",
    ]);
    expect(accessSentences({ ...access, tools: [] })).toEqual([
      "Works in site (where each chat starts), api and docs, folders you gave it.",
    ]);
  });

  it("puts what needs an OK in its own sentence, and names logins", () => {
    const sentences = accessSentences({
      workspace: null,
      tools: [
        tool("web_fetch", "read web pages"),
        tool("run_commands", "run commands on this computer", true),
        tool("publish_page", "publish pages", true),
      ],
      logins: [
        { id: "1", name: "Slack (shop team)" },
        { id: "2", name: "Package registry" },
      ],
    });
    expect(sentences).toEqual([
      "Can read web pages.",
      "Can run commands on this computer and publish pages, after your OK.",
      "Can use the logins Slack (shop team) and Package registry.",
    ]);
  });

  it("says plainly when it can touch nothing", () => {
    expect(accessSentences({ workspace: null, tools: [], logins: [] })).toEqual([
      "It can only think and answer. It can't touch files or other tools.",
    ]);
  });

  it("shows spend against whichever limit applies", () => {
    const base = { weekUsd: 3.4, limitUsd: 10, limitFrom: "agent", estimated: false } as const;
    expect(spendLine(base)).toBe("$3.40 of $10 this week, against its limit.");
    expect(spendLine({ ...base, limitFrom: "space" })).toContain("the space's share");
    expect(spendLine({ ...base, limitUsd: null, limitFrom: "none" })).toBe(
      "$3.40 this week. No limit applies.",
    );
    expect(spendShare({ ...base, limitUsd: null, limitFrom: "none" })).toBeNull();
    expect(nearLimit({ ...base, weekUsd: 9.1 })).toBe(true);
    expect(nearLimit(base)).toBe(false);
    expect(spendShare({ ...base, weekUsd: 30 })).toBe(1);
  });

  it("reads presence from the thread, and readiness wins", () => {
    const ready = { status: "ready", reason: null, fixLabel: null, fixTo: null } as const;
    expect(presenceOf({ state: "working" }, ready)).toEqual({ avatar: "working", line: "Working…" });
    // The avatar's state is the kit's: needs-you (lime), failed (flame), sleeping (paused).
    expect(presenceOf({ state: "waiting_approval" }, ready)).toEqual({
      avatar: "needs-you",
      line: "Needs your OK",
    });
    expect(presenceOf({ state: "error" }, ready).avatar).toBe("failed");
    expect(presenceOf(undefined, ready)).toEqual({ avatar: "idle", line: "Ready" });
    expect(presenceOf({ state: "working" }, { ...ready, status: "paused" })).toEqual({
      avatar: "sleeping",
      line: "Paused",
    });
    expect(presenceOf({ state: "working" }, { ...ready, status: "blocked" })).toEqual({
      avatar: "failed",
      line: "Can't start",
    });
  });

  it("names the harness, or says polvo picks", () => {
    expect(thinksWithLine(null)).toContain("Polvo picks");
    expect(
      thinksWithLine({ harness: "claude", harnessName: "Claude Code", model: "s", modelName: "Sonnet" }),
    ).toBe("Thinks with Claude Code · Sonnet.");
  });

  it("names a copy so it never collides", () => {
    expect(copyName("Scout", ["Scout"])).toBe("Scout copy");
    expect(copyName("Scout", ["Scout", "Scout copy"])).toBe("Scout copy 2");
  });
});
