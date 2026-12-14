import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { getThread, listThreads, type Thread } from "../src/api/threads";
import type { MockServer } from "../src/mock";
import { SPACE } from "../src/mock/fixtures/ids";
import { CHAT, CHILD_CHAT } from "../src/mock/fixtures/orchestration";
import { parentOfThread } from "../src/routes/chat/parent";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { startMockServer } from "./helpers";

const A = "00000000-0000-4000-8000-00000000000a";
const P = "00000000-0000-4000-8000-00000000000b";
const R = "00000000-0000-4000-8000-00000000000c";
const base = {
  kind: "agent",
  isDefault: true,
  agentId: A,
  parentThreadId: null,
  automationId: null,
  origin: "owner",
} as const;

describe("parentOfThread", () => {
  it("the agent's main chat goes up to the chat list", () => {
    expect(parentOfThread(base, false)).toBe("/");
  });
  it("a named chat goes up to the agent's chat list", () => {
    expect(parentOfThread({ ...base, isDefault: false }, false)).toBe(`/chats/${A}`);
  });
  it("a helper's chat goes up to its lead's chat", () => {
    const child = { ...base, isDefault: false, origin: "child", parentThreadId: P } as const;
    expect(parentOfThread(child, true)).toBe(`/chat/${P}`);
  });
  it("a helper whose lead is gone goes to the agent's chat list, else the chat list", () => {
    const child = { ...base, isDefault: false, origin: "child", parentThreadId: P } as const;
    expect(parentOfThread(child, false)).toBe(`/chats/${A}`);
    expect(parentOfThread({ ...child, agentId: null }, false)).toBe("/");
  });
  it("a routine's chat goes up to the routine, else the routines", () => {
    expect(parentOfThread({ ...base, kind: "routine", automationId: R }, false)).toBe(
      `/automations/${R}`,
    );
    expect(parentOfThread({ ...base, kind: "routine" }, false)).toBe("/automations");
  });
});

describe("walking up from the mock threads", () => {
  let server: MockServer;
  beforeEach(() => {
    server = startMockServer();
    setActiveSpaceId(SPACE.polvera);
  });
  afterEach(() => {
    server.dispose();
    setActiveSpaceId(null);
  });

  it("reaches a root in at most 3 hops from every thread", async () => {
    const all = new Map<string, Thread>();
    for (const t of await listThreads()) all.set(t.id, t);
    for (const id of [...Object.values(CHAT), ...Object.values(CHILD_CHAT)]) {
      if (!all.has(id)) all.set(id, await getThread(id).catch(() => undefined as never));
    }
    const threads = [...all.values()].filter(Boolean);
    expect(threads.length).toBeGreaterThan(3);
    const roots = ["/", "/automations"];
    for (const start of threads) {
      let at: Thread | undefined = start;
      let hops = 0;
      let path = parentOfThread(at, true);
      while (path.startsWith("/chat/") && hops < 4) {
        at = all.get(path.slice("/chat/".length));
        hops++;
        if (!at) break;
        path = parentOfThread(at, true);
      }
      expect(hops).toBeLessThanOrEqual(3);
      expect(
        roots.includes(path) || path.startsWith("/chats/") || path.startsWith("/automations/") || !at,
      ).toBe(true);
    }
  });
});
