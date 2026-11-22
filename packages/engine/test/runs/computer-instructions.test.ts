// What a computer run is told (agent's computer design 7.1), and that a standard run is told
// exactly what it was before.
import { describe, expect, it } from "vitest";

import { leadGuide } from "../../src/orchestration/guide.js";
import { COMPUTER_LINES, runInstructions } from "../../src/runs/instructions.js";

const base = {
  agent: { name: "Ada", slug: "ada", instructions: "Be brief." },
  ownerName: "Owner",
  session: { branch: "agent/fix-login", summary: null },
  workspace: { name: "polvo" },
  timezone: "UTC",
  now: new Date("2026-11-22T00:00:00Z"),
  hasTools: true,
  memoryDir: "/data/memory/ada",
  tools: ["search_web", "ask_web", "page_deploy"],
  carrySummary: false,
};

describe("a computer run's instructions", () => {
  it("say it is the agent's computer, with the spike's notes", () => {
    const text = runInstructions({ ...base, computer: true });
    expect(text).toContain(COMPUTER_LINES);
    expect(text).toContain("This is your computer.");
    expect(text).toContain("pnpm approve-builds");
    expect(text).toContain("/opt/polvo/agent/README.md");
    expect(text).toContain('on branch agent/fix-login');
  });

  it("drop the lines that no longer hold: uncommitted changes, file tools only, no curl", () => {
    const text = runInstructions({ ...base, computer: true });
    expect(text).not.toContain("Leave your changes uncommitted");
    expect(text).not.toContain("never with shell commands");
    expect(text).not.toContain("Do not use curl");
  });

  it("keep the memory, the owner-facing line and the app tools' lines", () => {
    const text = runInstructions({ ...base, computer: true });
    expect(text).toContain("Your memory is the folder /data/memory/ada/");
    expect(text).toContain("The owner uses this app, not a terminal");
    expect(text).toContain("mcp__polvo__wait");
  });

  it("extra folders: commit and push in each, never to the base", () => {
    const text = runInstructions({
      ...base,
      computer: true,
      extras: [{ name: "site", path: "/c/site", branch: "agent/site" }],
    });
    expect(text).toContain("push to a polvo/ branch");
    expect(text).not.toContain("leave changes uncommitted, do not push");
  });
});

describe("a standard run's instructions are as before", () => {
  it("with or without the flag set to false", () => {
    const before = runInstructions(base);
    expect(runInstructions({ ...base, computer: false })).toBe(before);
    expect(before).toContain("Leave your changes uncommitted");
    expect(before).toContain("never with shell commands");
    expect(before).toContain("Do not use curl");
    expect(before).not.toContain("This is your computer.");
  });
});

describe("the lead guide", () => {
  it("a standard lead keeps the proposals paragraph", () => {
    expect(leadGuide()).toContain("call propose_pull_request with child");
    expect(leadGuide({ computer: false })).toBe(leadGuide());
    expect(leadGuide()).not.toContain("{{");
  });

  it("a computer lead is told children push their own pull requests", () => {
    const g = leadGuide({ computer: true });
    expect(g).not.toContain("propose_pull_request");
    expect(g).toContain("An independent child pushes its own branch and opens its own pull request.");
    expect(g).not.toContain("{{");
  });
});
