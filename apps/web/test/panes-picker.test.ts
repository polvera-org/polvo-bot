import { describe, expect, it } from "vitest";

import type { Thread } from "../src/api";
import {
  contentsOfGroup,
  pickerChats,
  startChat,
  type StartChatDeps,
} from "../src/layout/panes/ChatPicker";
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

describe("startChat: a new chat and its first message, or nothing (#799)", () => {
  const deps = (over: Partial<StartChatDeps> = {}) => {
    const calls: string[] = [];
    const d: StartChatDeps = {
      create: (agentId) => {
        calls.push(`create ${agentId}`);
        return Promise.resolve({ id: "new" });
      },
      send: (id, text) => {
        calls.push(`send ${id} ${text}`);
        return Promise.resolve();
      },
      remove: (id) => {
        calls.push(`remove ${id}`);
        return Promise.resolve();
      },
      ...over,
    };
    return { d, calls };
  };

  it("creates the chat, then sends; the chat's id comes back", async () => {
    const { d, calls } = deps();
    await expect(startChat(d, "agent-a", "Hello")).resolves.toBe("new");
    expect(calls).toEqual(["create agent-a", "send new Hello"]);
  });

  it("a failed create sends nothing and leaves nothing", async () => {
    const { d, calls } = deps({
      create: () => Promise.reject(new Error("down")),
    });
    await expect(startChat(d, "agent-a", "Hello")).rejects.toMatchObject({
      name: "StartChatError",
      left: null,
      message: "Couldn't start a chat. Your message is still here; try again.",
    });
    expect(calls).toEqual([]);
  });

  it("a failed send removes the new chat: nothing is left", async () => {
    const { d, calls } = deps({
      send: () => Promise.reject(new Error("down")),
    });
    await expect(startChat(d, "agent-a", "Hello")).rejects.toMatchObject({
      left: null,
      message: "Couldn't send it, so no chat was made. Your message is still here; try again.",
    });
    expect(calls).toEqual(["create agent-a", "remove new"]);
  });

  it("a failed send whose cleanup fails too says the empty chat is left, and which", async () => {
    const { d } = deps({
      send: () => Promise.reject(new Error("down")),
      remove: () => Promise.reject(new Error("down too")),
    });
    await expect(startChat(d, "agent-a", "Hello")).rejects.toMatchObject({
      left: "new",
      message:
        "Couldn't send it, and the new empty chat couldn't be removed. It is in the agent's chats; delete it there or write in it.",
    });
  });
});
