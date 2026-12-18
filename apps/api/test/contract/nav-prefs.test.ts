// GET and PUT /api/me/nav-prefs, live: per user and space, validated, filtered against the
// space's live agents. Driven with the raw client (the web module comes in step N-5).
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { getSpace, putNavPrefs } from "@polvo/db";

import { Client, SKIP_MESSAGE, dbReachable } from "../e2e/support/stack.js";
import { startManage } from "./support/manage.js";
import type { Manage } from "./support/manage.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const GHOST = "99999999-9999-4999-8999-999999999999";
const URL_ = "/api/me/nav-prefs";

describe.skipIf(!reachable)("nav-prefs contract", () => {
  let m: Manage;
  let a1: string;
  let a2: string;
  let other: string;
  beforeAll(async () => {
    m = await startManage({ mode: "fake" });
    const mk = async (name: string) =>
      (await m.c.post<{ id: string }>("/api/agents", { name, job: "x" })).json.id;
    a1 = await mk("Ada");
    a2 = await mk("Bo");
    other = (await m.c.post<{ id: string }>("/api/spaces", { name: "Second" })).json.id;
  });
  afterAll(async () => {
    await m?.stop();
  });

  it("a signed-out request is refused", async () => {
    const anon = new Client(m.api);
    anon.space = m.spaceId;
    expect((await anon.get(URL_)).status).toBe(401);
    expect((await anon.call("PUT", URL_, {})).status).toBe(401);
  });

  it("no x-space-id, or a space the user is not in, is space_forbidden", async () => {
    const none = await m.c.call("GET", URL_, undefined, { "x-space-id": "" });
    expect(none.status).toBe(403);
    const ghost = await m.c.call("GET", URL_, undefined, { "x-space-id": GHOST });
    expect(ghost.status).toBe(403);
    expect(ghost.json).toMatchObject({ error: { code: "space_forbidden" } });
  });

  it("no row is the empty prefs", async () => {
    const r = await m.c.get(URL_);
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ sectionOrder: [], agentOrder: [], agentOpen: [], updatedAt: null });
  });

  it("PUT saves, drops agents that are not live, and a later PUT keeps the lists it omits", async () => {
    const put = await m.c.call<{ agentOrder: string[]; agentOpen: unknown[]; sectionOrder: string[]; updatedAt: string }>("PUT", URL_, {
      sectionOrder: ["chats", "overview"],
      agentOrder: [a2, GHOST, a1],
      agentOpen: [{ agentId: a1, open: false }, { agentId: GHOST, open: true }],
    });
    expect(put.status).toBe(200);
    expect(put.json.sectionOrder).toEqual(["chats", "overview"]);
    expect(put.json.agentOrder).toEqual([a2, a1]);
    expect(put.json.agentOpen).toEqual([{ agentId: a1, open: false }]);
    expect(put.json.updatedAt).toEqual(expect.any(String));
    const again = await m.c.call<{ sectionOrder: string[]; agentOrder: string[] }>("PUT", URL_, { agentOrder: [a1] });
    expect(again.json.agentOrder).toEqual([a1]);
    expect(again.json.sectionOrder).toEqual(["chats", "overview"]);
    expect((await m.c.get(URL_)).json).toEqual(again.json);
    expect((await m.c.call("PUT", URL_, {})).status).toBe(200);
  });

  it("a PUT in one space does not change another", async () => {
    const c2 = new Client(m.api);
    c2.cookie = m.c.cookie;
    c2.space = other;
    expect((await c2.get(URL_)).json).toMatchObject({ sectionOrder: [], agentOrder: [], updatedAt: null });
    await c2.call("PUT", URL_, { sectionOrder: ["review"] });
    expect((await m.c.get<{ sectionOrder: string[] }>(URL_)).json.sectionOrder).toEqual(["chats", "overview"]);
  });

  it("refuses the folders section on PUT, and reads a stale stored one without it (#823)", async () => {
    const put = await m.c.call<{ error: { code: string } }>("PUT", URL_, { sectionOrder: ["folders", "chats"] });
    expect(put.status).toBe(400);
    expect(put.json.error.code).toBe("validation_error");
    // A row saved before Folders left the strip: seeded straight into the database.
    const space = (await getSpace(m.spaceId))!;
    await putNavPrefs(space.ownerUserId, m.spaceId, { sectionOrder: ["folders", "chats"] });
    const got = await m.c.get<{ sectionOrder: string[] }>(URL_);
    expect(got.status).toBe(200);
    expect(got.json.sectionOrder).toEqual(["chats"]);
    await putNavPrefs(space.ownerUserId, m.spaceId, { sectionOrder: ["chats", "overview"] });
  });

  it("saves the GitHub section in the order (#625)", async () => {
    const put = await m.c.call<{ sectionOrder: string[] }>("PUT", URL_, { sectionOrder: ["github", "chats"] });
    expect(put.status).toBe(200);
    expect((await m.c.get<{ sectionOrder: string[] }>(URL_)).json.sectionOrder).toEqual(["github", "chats"]);
  });

  it.each([
    ["an unknown section id", { sectionOrder: ["nope"] }],
    ["settings", { sectionOrder: ["settings"] }],
    ["a duplicate section", { sectionOrder: ["chats", "chats"] }],
    ["a non-uuid agent", { agentOrder: ["abc"] }],
    ["a duplicate agent", () => ({ agentOrder: [a1, a1] })],
    ["a list over 200", { agentOrder: Array.from({ length: 201 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`) }],
    ["a user id in the body", { userId: "x" }],
    ["a space id in the body", { spaceId: GHOST }],
  ])("refuses %s with validation_error", async (_n, body) => {
    const r = await m.c.call("PUT", URL_, typeof body === "function" ? body() : body);
    expect(r.status).toBe(400);
    expect(r.json).toMatchObject({ error: { code: "validation_error" } });
  });
});
