// GET and PUT /api/me/tab-layout, live: one document per user and space, replaced whole (last
// write wins), `rev` counted by the database, every schema refusal a 400, no read or write across
// owners or spaces. Runs on Postgres and, with POLVO_TEST_DB=sqlite, on SQLite.
import { addMember, putTabLayout } from "@polvo/db";
import { createTestUser } from "@polvo/db/testing";
import { MAX_TABS, MAX_TAB_LAYOUT_BYTES, tabLayoutDtoSchema } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createAuth } from "../../src/auth.js";
import { SKIP_MESSAGE, dbReachable, startWorld } from "../support/world.js";
import type { World } from "../support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const URL_ = "/api/me/tab-layout";
const GHOST = "99999999-9999-4999-8999-999999999999";

const tab = (
  n: number,
  content: string | null = `5b1c2d3e-0000-4000-8000-${String(n).padStart(12, "0")}`,
) => ({
  id: `0b0e5f6e-3c1d-4a53-9a55-${String(n).padStart(12, "0")}`,
  at: 1797400000000 + n,
  name: null,
  focus: `pane_${String(n).padStart(4, "0")}`,
  root: { t: "leaf", id: `pane_${String(n).padStart(4, "0")}`, c: content },
});
const layout = (...ns: number[]) => ({ v: 2, tabs: ns.map((n) => tab(n)) });

describe.skipIf(!reachable)("tab-layout contract", () => {
  let w: World;
  let cookie: string;
  let space: string;
  let other: string;
  let bob: string;

  const get = (c: string, s: string | undefined = space) =>
    w.call("GET", URL_, { cookie: c, ...(s ? { space: s } : {}) });
  const put = (body: unknown, c = cookie, s = space) =>
    w.call("PUT", URL_, { cookie: c, space: s, body });

  beforeAll(async () => {
    w = await startWorld();
    const owner = await w.setup();
    cookie = owner.cookie;
    space = owner.spaceId;
    other = (await w.call("POST", "/api/spaces", { cookie, body: { name: "Second" } })).json<{
      id: string;
    }>().id;
    // A second person in the same space.
    // Sign-up is closed, so Bob's user and password account are written directly.
    bob = await createTestUser({ name: "Bob", email: "bob@test.invalid" });
    const auth = createAuth(w.deps.config);
    const authCtx = await auth.$context;
    await authCtx.internalAdapter.linkAccount({
      userId: bob,
      providerId: "credential",
      accountId: bob,
      password: await authCtx.password.hash("correct horse battery"),
    });
    const res = await auth.api.signInEmail({
      body: { email: "bob@test.invalid", password: "correct horse battery" },
      asResponse: true,
    });
    if (!res.ok) throw new Error(`sign-in failed: ${res.status} ${await res.clone().text()}`);
    await addMember({ spaceId: space, userId: bob, role: "member" });
    bobCookie = res.headers
      .getSetCookie()
      .map((c) => c.split(";")[0]!)
      .join("; ");
  });
  let bobCookie: string;
  afterAll(async () => {
    await w?.close();
  });

  it("a signed-out request is refused", async () => {
    expect((await w.call("GET", URL_, { space })).statusCode).toBe(401);
    expect((await w.call("PUT", URL_, { space, body: { layout: layout(1) } })).statusCode).toBe(
      401,
    );
  });

  it("no space, or a space the user is not in, is space_forbidden", async () => {
    const none = await w.call("GET", URL_, { cookie, headers: { "x-space-id": "" } });
    expect(none.statusCode).toBe(403);
    const ghost = await get(cookie, GHOST);
    expect(ghost.statusCode).toBe(403);
    expect(ghost.json()).toMatchObject({ error: { code: "space_forbidden" } });
    expect((await put({ layout: layout(1) }, cookie, GHOST)).statusCode).toBe(403);
  });

  it("no row is rev 0 and no layout", async () => {
    const r = await get(cookie);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ rev: 0, updatedAt: null, layout: null });
  });

  it("last write wins: two PUTs, then a GET returns the second with rev 2", async () => {
    const first = await put({ layout: layout(1, 2) });
    expect(first.statusCode).toBe(200);
    expect(tabLayoutDtoSchema.parse(first.json())).toMatchObject({ rev: 1, layout: layout(1, 2) });
    const second = await put({ layout: layout(3) });
    expect(second.statusCode).toBe(200);
    const sent = second.json<{ rev: number; updatedAt: string }>();
    expect(sent.rev).toBe(2);
    const read = tabLayoutDtoSchema.parse((await get(cookie)).json());
    expect(read).toEqual({ rev: 2, updatedAt: sent.updatedAt, layout: layout(3) });
  });

  it("a space is not another space's, and a second owner of the same space reads rev 0", async () => {
    // `space` has rev 2 from the test above.
    expect((await get(cookie, other)).json()).toEqual({ rev: 0, updatedAt: null, layout: null });
    expect((await put({ layout: layout(7) }, cookie, other)).json()).toMatchObject({ rev: 1 });
    expect((await get(cookie)).json()).toMatchObject({ rev: 2, layout: layout(3) });

    expect((await get(bobCookie)).json()).toEqual({ rev: 0, updatedAt: null, layout: null });
    expect((await put({ layout: layout(9) }, bobCookie)).json()).toMatchObject({
      rev: 1,
      layout: layout(9),
    });
    expect((await get(bobCookie)).json()).toMatchObject({ rev: 1, layout: layout(9) });
    // The first owner's layout is untouched by the second one's write.
    expect((await get(cookie)).json()).toMatchObject({ rev: 2, layout: layout(3) });
    expect((await get(cookie, other)).json()).toMatchObject({ rev: 1, layout: layout(7) });
  });

  it("a stored document the schema refuses reads as empty, and the next valid PUT replaces it", async () => {
    const third = (await w.call("POST", "/api/spaces", { cookie, body: { name: "Third" } })).json<{
      id: string;
    }>().id;
    const ref = await w.spaceRef(third);
    const owner = (await w.call("GET", "/api/me", { cookie })).json<{ user: { id: string } }>().user
      .id;
    // Written past the route: a document of the old shape, which the schema refuses.
    await putTabLayout(owner, ref.id, { v: 1, tabs: ["a", "b"] });
    expect((await get(cookie, third)).json()).toEqual({ rev: 0, updatedAt: null, layout: null });
    const saved = await put({ layout: layout(1) }, cookie, third);
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ rev: 2, layout: layout(1) });
    expect((await get(cookie, third)).json()).toMatchObject({ rev: 2, layout: layout(1) });
  });

  it("a user or space id in the body is refused and never used", async () => {
    for (const extra of [{ userId: bob }, { spaceId: other }, { user_id: bob }]) {
      const r = await put({ layout: layout(4), ...extra });
      expect(r.statusCode).toBe(400);
      expect(r.json()).toMatchObject({ error: { code: "validation_error" } });
    }
    expect((await get(cookie)).json()).toMatchObject({ rev: 2 });
  });

  it("refuses a document that breaks the schema with 400 validation_error, and stores nothing", async () => {
    const bad = (content: string | null) => ({ v: 2, tabs: [tab(5, content)] });
    const cases: [string, unknown][] = [
      ["no layout", {}],
      ["a layout that is not an object", { layout: "x" }],
      ["a wrong version", { layout: { v: 1, tabs: [] } }],
      [
        "too many tabs",
        { layout: layout(...Array.from({ length: MAX_TABS + 1 }, (_, i) => i + 1)) },
      ],
      ["a duplicate tab", { layout: { v: 2, tabs: [tab(1), tab(1)] } }],
      ["a NUL in a content id", { layout: bad("abc\u0000def") }],
      ["a lone surrogate", { layout: bad("abc\ud800def") }],
      ["a control character", { layout: bad("abc\ndef") }],
      ["a content id over the limit", { layout: bad("x".repeat(1025)) }],
    ];
    for (const [name, body] of cases) {
      const r = await w.call("PUT", URL_, { cookie, space, body });
      expect(r.statusCode, name).toBe(400);
      expect(r.json(), name).toMatchObject({ error: { code: "validation_error" } });
    }
    expect((await get(cookie)).json()).toMatchObject({ rev: 2, layout: layout(3) });
  });

  it("a lone surrogate sent as JSON escapes is a 400, not a 500", async () => {
    const payload = `{"layout":{"v":2,"tabs":[{"id":"0b0e5f6e-3c1d-4a53-9a55-000000000005","at":1,"name":null,"focus":"pane_0005","root":{"t":"leaf","id":"pane_0005","c":"a\\ud800b"}}]}}`;
    const r = await w.app.inject({
      method: "PUT",
      url: URL_,
      headers: {
        origin: new URL(w.deps.config.publicOrigin ?? "http://127.0.0.1:4420").origin,
        cookie,
        "x-space-id": space,
        "content-type": "application/json",
      },
      payload,
    });
    expect(r.statusCode).toBe(400);
    expect((await get(cookie)).json()).toMatchObject({ rev: 2 });
  });

  it("a body over the route's limit is refused before it is read, whatever the document", async () => {
    const r = await w.call("PUT", URL_, {
      cookie,
      space,
      body: { layout: layout(1), pad: "x".repeat(MAX_TAB_LAYOUT_BYTES + 200) },
    });
    expect(r.statusCode).toBe(413);
    expect((await get(cookie)).json()).toMatchObject({ rev: 2 });
  });

  it("the largest document the schema accepts is saved and read back whole", async () => {
    // 12 tabs of 8 panes, each content id 1024 three-byte characters: the schema's worst case.
    const content = (t: number, p: number) =>
      `${String(t * 8 + p).padStart(4, "0")}${"€".repeat(1020)}`;
    const leafN = (t: number, p: number) => ({
      t: "leaf",
      id: `p${String(t).padStart(2, "0")}${String(p).padStart(5, "0")}`,
      c: content(t, p),
    });
    const tabs = Array.from({ length: MAX_TABS }, (_, t) => {
      const kids = Array.from({ length: 8 }, (_, p) => leafN(t, p));
      return {
        id: `0b0e5f6e-3c1d-4a53-9a55-${String(t).padStart(12, "0")}`,
        at: 1,
        name: "Group",
        focus: kids[0]!.id,
        root: { t: "split", dir: "row", kids, sizes: kids.map(() => 1 / 8) },
      };
    });
    const big = { v: 2, tabs };
    expect(Buffer.byteLength(JSON.stringify({ layout: big }))).toBeLessThan(
      MAX_TAB_LAYOUT_BYTES + 64,
    );
    const r = await put({ layout: big }, bobCookie);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ rev: 2 });
    expect((await get(bobCookie)).json<{ layout: unknown }>().layout).toEqual(big);
  });
});
