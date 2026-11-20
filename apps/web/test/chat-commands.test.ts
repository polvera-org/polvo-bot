import { describe, expect, it } from "vitest";

import {
  COMMANDS,
  commandState,
  isRetiredNew,
  matchCommands,
  NEW_HINT,
  parseCommand,
  type CommandContext,
} from "../src/routes/chat/commands";
import { clearDraft, readDraft, writeDraft } from "../src/routes/chat/drafts";
import { startersFor } from "../src/routes/chat/starters";
import { changesHeadline, dividerWords, thinksWith } from "../src/routes/chat/words";

const quiet: CommandContext = {
  running: false,
  hasChanges: false,
  hasKept: false,
  canOpenPr: false,
  hasConversation: true,
  hasHistory: true,
};
const names = (input: string) => matchCommands(input).map((c) => c.name);

describe("slash commands", () => {
  it("has the eight commands, each with one line that says what happens", () => {
    // `/new` is gone: another conversation is another chat (New chat).
    expect(COMMANDS.map((c) => c.name)).toEqual([
      "/clear",
      "/compact",
      "/diff",
      "/commit",
      "/discard",
      "/pr",
      "/stop",
      "/model",
    ]);
    for (const c of COMMANDS) {
      expect(c.description.length).toBeGreaterThan(10);
      expect(c.description).not.toMatch(/!|session|segment|harness/i);
    }
  });

  it("offers commands only while the box holds one word starting with a slash", () => {
    expect(names("/")).toHaveLength(8);
    expect(names("/new")).toEqual([]);
    expect(names("/c")).toEqual(["/clear", "/compact", "/commit"]);
    // An alias finds its command.
    expect(names("/compr")).toEqual(["/compact"]);
    expect(names("/ch")).toEqual(["/clear", "/diff", "/commit", "/discard"]);
    expect(names("/DI")).toEqual(["/diff", "/discard"]);
    expect(names("/pull")).toEqual(["/pr"]);
    expect(names("/zzz")).toEqual([]);
    expect(names("")).toEqual([]);
    expect(names("hello /new")).toEqual([]);
    expect(names("/new ")).toEqual([]);
    expect(names("/commit a note")).toEqual([]);
  });

  it("tells a command from a message that merely starts with a slash", () => {
    // The retired `/new` is no command: the box shows a hint instead of sending it.
    expect(parseCommand("/new")).toBeNull();
    expect(isRetiredNew(" /NEW ")).toBe(true);
    expect(isRetiredNew("/new idea for the cover")).toBe(false);
    expect(NEW_HINT).toBe("Use New chat to start another conversation. /clear resets this one.");
    expect(parseCommand("  /CLEAR  ")?.command.id).toBe("clear");
    expect(parseCommand("/commit fixed the dates")).toMatchObject({
      command: { id: "commit" },
      note: "fixed the dates",
    });
    // Only /commit takes words after it; anything else with words is a message.
    expect(parseCommand("/new idea for the cover")).toBeNull();
    expect(parseCommand("/compress")?.command.id).toBe("compact");
    expect(parseCommand("/compact")?.command.id).toBe("compact");
    expect(parseCommand("/unknown")).toBeNull();
    expect(parseCommand("/usr/bin/env node")).toBeNull();
    expect(parseCommand("see /new")).toBeNull();
  });

  it("says why a command cannot run right now", () => {
    expect(commandState("compact", quiet).enabled).toBe(true);
    expect(commandState("compact", { ...quiet, running: true })).toMatchObject({ enabled: false });
    expect(commandState("compact", { ...quiet, hasConversation: false }).why).toMatch(
      /Nothing to compact/,
    );
    expect(commandState("clear", { ...quiet, hasHistory: false }).enabled).toBe(false);
    expect(commandState("stop", quiet).why).toBe("Nothing is running.");
    expect(commandState("stop", { ...quiet, running: true }).enabled).toBe(true);
    for (const id of ["diff", "commit", "discard"] as const) {
      expect(commandState(id, quiet).why).toBe("No changes waiting.");
      expect(commandState(id, { ...quiet, hasChanges: true }).enabled).toBe(true);
    }
    // You can look at changes while the agent works, but not keep or discard them.
    const busy = { ...quiet, hasChanges: true, running: true };
    expect(commandState("diff", busy).enabled).toBe(true);
    expect(commandState("commit", busy).enabled).toBe(false);
    expect(commandState("pr", { ...quiet, hasChanges: true }).why).toMatch(/nowhere to send/);
    expect(commandState("pr", { ...quiet, canOpenPr: true }).why).toBe("No changes to send.");
    expect(commandState("pr", { ...quiet, canOpenPr: true, hasKept: true }).enabled).toBe(true);
    expect(commandState("model", { ...quiet, running: true }).enabled).toBe(true);
  });
});

describe("drafts", () => {
  it("are kept per thread and removed when emptied", () => {
    writeDraft("t1", "half a thought");
    writeDraft("t2", "another");
    expect(readDraft("t1")).toBe("half a thought");
    expect(readDraft("t2")).toBe("another");
    expect(readDraft("t3")).toBe("");
    writeDraft("t1", "   ");
    expect(readDraft("t1")).toBe("");
    expect(localStorage.getItem("polvo.draft.t1")).toBeNull();
    clearDraft("t2");
    expect(readDraft("t2")).toBe("");
  });
});

describe("first messages", () => {
  it("come from what the agent is for, two or three of them", () => {
    const full = startersFor({
      name: "Zine Editor",
      job: "Edits the weekly zine.",
      skills: ["Line editing"],
      workspace: "book",
      canAsk: true,
    });
    expect(full).toHaveLength(3);
    expect(full[0]).toContain("book");
    expect(full[1]).toContain("line editing");
    const bare = startersFor({ name: "Helper", job: "", skills: [], workspace: null, canAsk: false });
    expect(bare).toEqual(["What can you help me with?"]);
    const asks = startersFor({ name: "Lead", job: "Leads.", skills: [], workspace: null, canAsk: true });
    expect(asks).toHaveLength(3);
    for (const text of [...full, ...bare, ...asks]) expect(text).not.toContain("!");
  });
});

describe("words", () => {
  it("names what a conversation thinks with the way the owner knows it", () => {
    const harnesses = [
      {
        id: "claude",
        pluginId: "claude",
        name: "Claude",
        reportsCost: true,
        models: [{ id: "sonnet", name: "Claude Sonnet" }],
      },
      {
        id: "cursor",
        pluginId: "cursor",
        name: "Cursor",
        reportsCost: false,
        models: [{ id: "auto", name: "Auto" }],
      },
    ];
    expect(thinksWith(harnesses, "claude", "sonnet")).toBe("Claude Sonnet");
    expect(thinksWith(harnesses, "cursor", "auto")).toBe("Cursor · Auto");
    expect(thinksWith(undefined, "x", "y")).toBe("x · y");
  });

  it("explains every divider in one sentence, without our own words", () => {
    for (const kind of ["new", "compact", "compact-self", "workspace-changed", "hidden"] as const) {
      const w = dividerWords(kind, "Zine Editor");
      expect(w.label.length).toBeGreaterThan(5);
      expect(w.why).not.toMatch(/session|segment|harness|compact|!/i);
    }
    expect(dividerWords("compact", "A").label).toBe("Conversation compacted here");
    expect(dividerWords("hidden", "A").label).toBe("Earlier messages hidden");
  });

  it("counts changed files without the private ones", () => {
    const f = (hidden: boolean) => ({ path: "a", status: "modified" as const, additions: 1, deletions: 0, hidden });
    expect(changesHeadline([f(false), f(false), f(true)])).toBe("Changed 2 files");
    expect(changesHeadline([f(false)])).toBe("Changed 1 file");
    expect(changesHeadline([f(true)])).toBe("Changed a private file");
  });
});

describe("folder sync words", async () => {
  const { behindWords, fileList, syncWords } = await import("../src/routes/chat/FolderSync");
  it("says how far behind, and what a sync that moved nothing means", () => {
    expect(behindWords({ name: "polvo-bot", baseBranch: "dev", behind: 12 })).toBe("polvo-bot is 12 commits behind dev");
    expect(behindWords({ name: "api", baseBranch: "main", behind: 1 })).toBe("api is 1 commit behind main");
    expect(syncWords("api", { status: "synced", behind: 0 })).toEqual({ title: "api is up to date", ok: true });
    expect(syncWords("api", { status: "unsaved", behind: 2 }).title).toMatch(/Keep or discard/);
    expect(syncWords("api", { status: "kept_changes", behind: 2 }).title).toMatch(/pull request/);
    expect(syncWords("api", { status: "diverged", behind: null }).title).toMatch(/rewritten/);
  });
  it("says kept changes got the base merged in, and which files would conflict", () => {
    expect(syncWords("api", { status: "synced", behind: 0, merged: true })).toEqual({
      title: "api is up to date. Its kept changes stay, with the base merged in.",
      ok: true,
    });
    const conflicts = syncWords("api", { status: "conflicts", behind: 4, conflicts: ["README.md", "src/a.ts"] });
    expect(conflicts).toEqual({
      title:
        "api can't be synced: README.md and src/a.ts changed in the base too. Ask the agent to bring the folder up to date, or discard the changes.",
      ok: false,
    });
    expect(fileList(["a", "b", "c", "d", "e"])).toBe("a, b, c and 2 more");
    expect(fileList(["a"])).toBe("a");
    expect(fileList([])).toBe("some files");
  });
  it("says when the fetch failed, and keeps the kept-changes words", () => {
    expect(syncWords("api", { status: "current", behind: 0, fetchError: "could not resolve host" })).toEqual({
      title: "Couldn't fetch the latest changes: could not resolve host",
      ok: false,
      description: "api is synced to what Polvo already had.",
    });
    const kept = syncWords("api", { status: "kept_changes", behind: 3, fetchError: "timed out" });
    expect(kept.title).toBe(
      "api has kept changes that are not sent yet. Open a pull request or discard them, then sync.",
    );
    expect(kept.description).toBe("Couldn't fetch the latest changes: timed out.");
    expect(syncWords("api", { status: "synced", behind: 0 }).description).toBeUndefined();
  });
});
