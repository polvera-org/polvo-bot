// nav_prefs (landlord 0002 / sqlite 0001): one row per user and space, lists replaced by name.
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { destroySpace, getNavPrefs, putNavPrefs } from "../src/index.js";
import { sql } from "../src/sql.js";
import { openTestDb, postgresReachable, SKIP_MESSAGE, withLandlordDb } from "./helpers.js";
import type { TestSpaces } from "./helpers.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const A1 = "11111111-1111-4111-8111-111111111111";
const A2 = "22222222-2222-4222-8222-222222222222";

describe.skipIf(!reachable)("nav_prefs repository", () => {
  let t: TestSpaces;
  let u1: string;
  let s1: string;
  let s2: string;
  beforeAll(async () => {
    t = await openTestDb();
    const a = await t.space("na");
    const b = await t.space("nb");
    u1 = a.space.ownerUserId;
    s1 = a.space.id;
    s2 = b.space.id;
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("no row gives empty lists and no time", async () => {
    expect(await getNavPrefs(u1, s1)).toEqual({
      sectionOrder: [],
      agentOrder: [],
      agentOpen: [],
      updatedAt: null,
    });
  });

  it("write then read", async () => {
    const saved = await putNavPrefs(u1, s1, {
      sectionOrder: ["chats", "overview"],
      agentOrder: [A1, A2],
      agentOpen: [{ agentId: A1, open: false }],
    });
    expect(saved.updatedAt).toBeInstanceOf(Date);
    const read = await getNavPrefs(u1, s1);
    expect(read).toEqual(saved);
    expect(read.sectionOrder).toEqual(["chats", "overview"]);
    expect(read.agentOpen).toEqual([{ agentId: A1, open: false }]);
  });

  it("a second put overwrites only the lists it names", async () => {
    const next = await putNavPrefs(u1, s1, { agentOrder: [A2] });
    expect(next.agentOrder).toEqual([A2]);
    expect(next.sectionOrder).toEqual(["chats", "overview"]);
    expect(next.agentOpen).toEqual([{ agentId: A1, open: false }]);
    const cleared = await putNavPrefs(u1, s1, { sectionOrder: [] });
    expect(cleared.sectionOrder).toEqual([]);
    expect(cleared.agentOrder).toEqual([A2]);
  });

  it("an empty patch only bumps the time; the first one inserts empty lists", async () => {
    const fresh = await putNavPrefs(u1, s2, {});
    expect(fresh.agentOrder).toEqual([]);
    expect(fresh.updatedAt).toBeInstanceOf(Date);
  });

  it("two users in one space, and one user in two spaces, do not see each other", async () => {
    const other = (await t.space("nc")).space.ownerUserId;
    expect((await getNavPrefs(other, s1)).agentOrder).toEqual([]);
    await putNavPrefs(other, s1, { agentOrder: [A1] });
    expect((await getNavPrefs(u1, s1)).agentOrder).toEqual([A2]);
    await putNavPrefs(u1, s2, { agentOrder: [A1, A2] });
    expect((await getNavPrefs(u1, s1)).agentOrder).toEqual([A2]);
  });

  it("deleting the space removes its rows", async () => {
    await destroySpace(s2);
    const n = await withLandlordDb((db) =>
      db.one(sql`SELECT count(*) AS n FROM nav_prefs WHERE space_id = ${s2}`),
    );
    expect(Number(n?.n)).toBe(0);
  });
});
