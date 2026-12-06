import type { HarnessDto, ThreadWorkspaceDto } from "@polvo/shared";
import { describe, expect, it } from "vitest";

import {
  continueWords,
  draftOf,
  isDirty,
  markStart,
  maxFoldersOf,
  pickBody,
  setBase,
  setHarness,
  setupLineOf,
  switchesOf,
  toggleFolder,
  type SetupDraft,
} from "../src/routes/chat/setup";
import { dividerWords } from "../src/routes/chat/words";

/*
 * The composer's setup: what the next message thinks with and where it works, staged in the
 * panel under the message box and said in one line. These are its rules without the screen.
 */

const BOT = "00000000-0000-4000-8000-000000000001";
const DOCS = "00000000-0000-4000-8000-000000000002";
const NOTES = "00000000-0000-4000-8000-000000000003";
const SHOP = "00000000-0000-4000-8000-000000000004";
const ORDER = [BOT, DOCS, NOTES, SHOP];

const HARNESSES = [
  {
    id: "claude",
    name: "Claude Code",
    models: [
      { id: "opus", name: "Opus 4.5" },
      { id: "sonnet", name: "Sonnet 4.5" },
    ],
  },
  { id: "codex", name: "Codex", models: [{ id: "gpt", name: "GPT-5.1 Codex" }] },
] as HarnessDto[];

type Folder = ThreadWorkspaceDto["folders"][number];
const folder = (over: Partial<Folder> & Pick<Folder, "workspaceId" | "name">): Folder => ({
  kind: "git",
  primary: false,
  baseBranch: "main",
  defaultBaseBranch: "main",
  branch: "agent/ori-7a7a50",
  remoteBranch: null,
  behind: 0,
  ahead: 0,
  changes: "none",
  status: "ready",
  ...over,
});

const workspace = (over: Partial<ThreadWorkspaceDto> = {}): ThreadWorkspaceDto => ({
  harness: "claude",
  model: "opus",
  folders: [
    folder({ workspaceId: BOT, name: "polvo-bot", primary: true, baseBranch: "dev", defaultBaseBranch: "dev", behind: 60 }),
    folder({ workspaceId: DOCS, name: "docs-site", behind: 3 }),
    folder({ workspaceId: NOTES, name: "Notes", kind: "plain", baseBranch: null, defaultBaseBranch: null, branch: null, behind: null }),
  ],
  agentDefaults: [],
  maxFolders: 5,
  ...over,
});

const ids = (d: SetupDraft) => d.folders.map((f) => f.workspaceId);

describe("the line", () => {
  it("says the model, the start folder with how many more, and how many folders are behind", () => {
    expect(setupLineOf(workspace(), HARNESSES)).toEqual({
      model: "Opus 4.5",
      spokenModel: "Claude Code · Opus 4.5",
      folders: "polvo-bot +2",
      behind: 2,
      unused: 0,
    });
  });

  it("counts only the folders a one-folder program is given; the others are named apart", () => {
    const h = [
      { ...HARNESSES[0]!, extraDirs: true },
      { ...HARNESSES[1]!, extraDirs: false },
    ] as HarnessDto[];
    expect(setupLineOf(workspace({ harness: "codex", model: null, maxFolders: 1 }), h)).toMatchObject({
      folders: "polvo-bot",
      behind: 1,
      unused: 2,
    });
    // The program the server reports for the chat, when the list does not say.
    expect(setupLineOf(workspace({ maxFolders: 1 }), HARNESSES)).toMatchObject({
      folders: "polvo-bot",
      unused: 2,
    });
    // Before the router picks a program, every picked folder counts.
    expect(setupLineOf(workspace({ harness: null, model: null, maxFolders: 1 }), h)).toMatchObject({
      folders: "polvo-bot +2",
      unused: 0,
    });
  });

  it("reads Auto with the program's name, and a raw id when the program is gone", () => {
    expect(setupLineOf(workspace({ model: null }), HARNESSES).model).toBe("Claude Code · Auto");
    expect(setupLineOf(workspace({ harness: null, model: null }), HARNESSES).model).toBe("Auto");
    expect(setupLineOf(workspace({ harness: "gone", model: "m1" }), HARNESSES).model).toBe("m1");
    // A model whose name already says its program is not named twice.
    const claude = [{ id: "claude", name: "Claude", models: [{ id: "s", name: "Claude Sonnet" }] }];
    expect(setupLineOf(workspace({ model: "s" }), claude).spokenModel).toBe("Claude Sonnet");
  });

  it("says No folder for a chat that only chats, and one folder alone without a count", () => {
    expect(setupLineOf(workspace({ folders: [] }), HARNESSES)).toMatchObject({
      folders: "No folder",
      behind: 0,
    });
    const one = workspace().folders.slice(0, 1);
    expect(setupLineOf(workspace({ folders: one }), HARNESSES).folders).toBe("polvo-bot");
  });

  it("names the start folder first even when it is not listed first", () => {
    const [bot, docs] = workspace().folders;
    const fs = [{ ...bot!, primary: false }, { ...docs!, primary: true }];
    expect(setupLineOf(workspace({ folders: fs }), HARNESSES).folders).toBe("docs-site +1");
  });
});

describe("the draft", () => {
  it("starts as the chat has it: start folder first, a base that is the default left as null", () => {
    const d = draftOf(workspace());
    expect(d.harness).toBe("claude");
    expect(d.model).toBe("opus");
    expect(d.folders).toEqual([
      { workspaceId: BOT, baseBranch: null },
      { workspaceId: DOCS, baseBranch: null },
      { workspaceId: NOTES, baseBranch: null },
    ]);
    const picked = workspace({
      folders: [folder({ workspaceId: DOCS, name: "docs-site", primary: true, baseBranch: "release/1.2" })],
    });
    expect(draftOf(picked).folders).toEqual([{ workspaceId: DOCS, baseBranch: "release/1.2" }]);
  });

  it("lands on Auto when another program is picked, and back on the chat's model for its own", () => {
    const applied = draftOf(workspace());
    const codex = setHarness(applied, applied, "codex");
    expect(codex).toMatchObject({ harness: "codex", model: null });
    expect(setHarness(codex, applied, "claude")).toMatchObject({ harness: "claude", model: "opus" });
  });

  it("keeps only the start folder for a program that works in one, and leaves the pick whole otherwise", () => {
    const applied = draftOf(workspace());
    const marked = markStart(applied, DOCS);
    const one = setHarness(marked, applied, "codex", 1);
    expect(one.folders).toEqual([{ workspaceId: DOCS, baseBranch: null }]);
    expect(pickBody(applied, one)).toEqual({
      harness: "codex",
      folders: [{ workspaceId: DOCS, baseBranch: null }],
    });
    expect(ids(setHarness(applied, applied, "codex", 2))).toEqual([BOT, DOCS]);
    expect(ids(setHarness(applied, applied, "codex", 5))).toEqual([BOT, DOCS, NOTES]);
    expect(ids(setHarness(applied, applied, "codex"))).toEqual([BOT, DOCS, NOTES]);
    // No folder stays no folder.
    const bare = draftOf(workspace({ folders: [] }));
    expect(setHarness(bare, bare, "codex", 1).folders).toEqual([]);
  });

  it("ticks in the list's order, keeps the start folder first, and moves the mark when it is unticked", () => {
    const d = draftOf(workspace());
    const shop = toggleFolder(d, SHOP, ORDER);
    expect(ids(shop)).toEqual([BOT, DOCS, NOTES, SHOP]);
    const docsFirst = markStart(shop, NOTES);
    expect(ids(docsFirst)).toEqual([NOTES, BOT, DOCS, SHOP]);
    // Unticking the marked folder hands the mark to the first one still ticked.
    expect(ids(toggleFolder(docsFirst, NOTES, ORDER))).toEqual([BOT, DOCS, SHOP]);
    expect(ids(toggleFolder(toggleFolder(draftOf(workspace({ folders: [] })), DOCS, ORDER), BOT, ORDER))).toEqual([
      DOCS,
      BOT,
    ]);
  });

  it("does not tick past the cap", () => {
    const d = draftOf(workspace({ maxFolders: 3 }));
    expect(toggleFolder(d, SHOP, ORDER, 3)).toBe(d);
    // Unticking still works at the cap.
    expect(ids(toggleFolder(d, DOCS, ORDER, 3))).toEqual([BOT, NOTES]);
  });

  it("sets a folder's base, and the default again is null", () => {
    const d = setBase(draftOf(workspace()), DOCS, "dev", "main");
    expect(d.folders[1]).toEqual({ workspaceId: DOCS, baseBranch: "dev" });
    expect(setBase(d, DOCS, "main", "main").folders[1]).toEqual({ workspaceId: DOCS, baseBranch: null });
  });
});

describe("what Apply sends and asks", () => {
  const applied = draftOf(workspace());

  it("is clean and sends nothing until something changes", () => {
    expect(isDirty(applied, draftOf(workspace()))).toBe(false);
    expect(pickBody(applied, applied)).toEqual({});
  });

  it("sends only what changed: a model, Auto as the program alone, or the folders", () => {
    expect(pickBody(applied, { ...applied, model: "sonnet" })).toEqual({ harness: "claude", model: "sonnet" });
    expect(pickBody(applied, { ...applied, model: null })).toEqual({ harness: "claude" });
    const fewer = toggleFolder(applied, NOTES, ORDER);
    expect(pickBody(applied, fewer)).toEqual({
      folders: [
        { workspaceId: BOT, baseBranch: null },
        { workspaceId: DOCS, baseBranch: null },
      ],
    });
    expect(pickBody(applied, toggleFolder(toggleFolder(applied, BOT, ORDER), DOCS, ORDER))).toEqual({
      folders: [{ workspaceId: NOTES, baseBranch: null }],
    });
  });

  it("asks only for another program or another start folder, and only once the chat has started", () => {
    const none = { program: false, start: false };
    // Another model is another conversation too (the server hands it over): asked, Auto included.
    expect(switchesOf(applied, { ...applied, model: "sonnet" }, true)).toEqual({ program: true, start: false });
    expect(switchesOf(applied, { ...applied, model: null }, true)).toEqual({ program: true, start: false });
    expect(switchesOf(applied, { ...applied, model: "sonnet" }, false)).toEqual(none);
    expect(switchesOf(applied, toggleFolder(applied, SHOP, ORDER), true)).toEqual(none);
    expect(switchesOf(applied, setBase(applied, BOT, "main", "dev"), true)).toEqual(none);
    expect(switchesOf(applied, setHarness(applied, applied, "codex"), true)).toEqual({ program: true, start: false });
    expect(switchesOf(applied, markStart(applied, DOCS), true)).toEqual({ program: false, start: true });
    // Unticking the start folder moves the mark: that is a change of start folder too.
    expect(switchesOf(applied, toggleFolder(applied, BOT, ORDER), true)).toEqual({ program: false, start: true });
    // From no folder to one, or from one to none, asks nothing.
    const bare = draftOf(workspace({ folders: [] }));
    expect(switchesOf(bare, toggleFolder(bare, DOCS, ORDER), true)).toEqual(none);
    expect(switchesOf(applied, { ...applied, folders: [] }, true)).toEqual(none);
    // Nothing said yet: nothing to carry over.
    expect(switchesOf(applied, setHarness(applied, applied, "codex"), false)).toEqual(none);
  });

  it("says where the agent continues, in the words of the calm step and the divider", () => {
    expect(continueWords({ program: "Codex · Auto", start: null })).toBe("on Codex · Auto");
    expect(continueWords({ program: null, start: "docs-site" })).toBe("in docs-site");
    expect(continueWords({ program: "Codex · Auto", start: "docs-site" })).toBe("on Codex · Auto, in docs-site");
  });
});

describe("how many folders the picked program takes", () => {
  it("follows the program being picked, not only the chat's current one", () => {
    const ws = workspace({ maxFolders: 1 });
    const h = [
      { ...HARNESSES[0]!, extraDirs: true },
      { ...HARNESSES[1]!, extraDirs: false },
    ] as HarnessDto[];
    expect(maxFoldersOf(ws, h, "claude")).toBe(5);
    expect(maxFoldersOf(ws, h, "codex")).toBe(1);
    // A program that does not say: what the server said for the chat.
    expect(maxFoldersOf(ws, HARNESSES, "claude")).toBe(1);
    expect(maxFoldersOf(ws, h, null)).toBe(1);
  });
});

describe("the hand-over divider", () => {
  it("says what the chat continues on, from a summary", () => {
    expect(dividerWords("handover", "Ori", "on Codex · Auto").label).toBe(
      "Ori continues on Codex · Auto, from a summary",
    );
    expect(dividerWords("handover", "Ori", "on Claude Code · Opus, in docs-site").label).toBe(
      "Ori continues on Claude Code · Opus, in docs-site, from a summary",
    );
    expect(dividerWords("handover", "Ori").label).toBe("Ori continues from a summary");
    expect(dividerWords("handover", "Ori").why).toMatch(/summary/);
  });
});
