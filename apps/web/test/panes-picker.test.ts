import { describe, expect, it } from "vitest";

import type { Thread } from "../src/api";
import { contentsOfGroup, pickerChats } from "../src/layout/panes/ChatPicker";
import { doc, L, pid, plain, S, T } from "./panes-helpers";

const chat = (id: string, over: Partial<Thread> = {}): Thread =>
  ({
    id,
    kind: "agent",
    agentId: "agent-a",
    title: id,
    isDefault: false,
    archived: false,
    parentThreadId: null,
    lastMessage: null,
    ...over,
  }) as Thread;

describe("the empty pane's chat picker (#799)", () => {
  it("lists the main chat first, then the others, none twice, none open in the group", () => {
    const main = chat("main", { isDefault: true });
    const listed = [main, chat("b-other-agent", { agentId: "agent-b", isDefault: true })];
    const page = [
      chat("newest"),
      main,
      chat("open-here"),
      chat("archived", { archived: true }),
      chat("child", { parentThreadId: "00000000-0000-4000-8000-000000000001" }),
      chat("routine", { kind: "routine" }),
      chat("other-agent", { agentId: "agent-b" }),
      chat("older"),
    ];
    const ids = (ts: Thread[]) => ts.map((t) => t.id);
    expect(ids(pickerChats("agent-a", listed, page, new Set(["open-here"])))).toEqual([
      "main",
      "newest",
      "older",
    ]);
    // The main chat open in the group: left out too.
    expect(ids(pickerChats("agent-a", listed, page, new Set(["main"])))).toEqual([
      "newest",
      "open-here",
      "older",
    ]);
  });

  it("the group is the tab holding the pane; other tabs do not count", () => {
    const layout = doc(T(1, S("row", [L("a"), L("e", null)])), plain(2, "b"));
    expect([...contentsOfGroup(layout, pid("e"))]).toEqual(["c-a"]);
    expect([...contentsOfGroup(layout, pid("zz"))]).toEqual([]);
  });
});
