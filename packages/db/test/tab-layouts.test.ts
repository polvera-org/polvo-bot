// tab_layouts (landlord 0003 / sqlite 0002): one document per user and space, replaced whole;
// `rev` counts the saves. Runs on Postgres and, with POLVO_TEST_DB=sqlite, on SQLite.
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { MAX_TAB_LAYOUT_BYTES, tabLayoutSchema } from "@polvo/shared";
import { destroySpace, getTabLayout, putTabLayout } from "../src/index.js";
import { sql } from "../src/sql.js";
import { openTestDb, postgresReachable, SKIP_MESSAGE, withLandlordDb } from "./helpers.js";
import type { TestSpaces } from "./helpers.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const layoutOf = (tabId: string, content: string, name: string | null = null) => ({
  v: 2,
  tabs: [
    {
      id: tabId,
      at: 1797400000000,
      name,
      focus: "pane_0001",
      root: { t: "leaf", id: "pane_0001", c: content },
    },
  ],
});
const L1 = layoutOf("0b0e5f6e-3c1d-4a53-9a55-000000000001", "5b1c2d3e-0000-4000-8000-000000000001");
const L2 = {
  v: 2,
  tabs: [
    ...layoutOf("0b0e5f6e-3c1d-4a53-9a55-000000000002", "5b1c2d3e-0000-4000-8000-000000000002")
      .tabs,
    ...layoutOf("0b0e5f6e-3c1d-4a53-9a55-000000000003", "5b1c2d3e-0000-4000-8000-000000000003")
      .tabs,
  ],
};

describe.skipIf(!reachable)("tab_layouts repository", () => {
  let t: TestSpaces;
  let u1: string;
  let u2: string;
  let s1: string;
  let s2: string;
  beforeAll(async () => {
    t = await openTestDb();
    const a = await t.space("ta");
    const b = await t.space("tb");
    u1 = a.space.ownerUserId;
    u2 = b.space.ownerUserId;
    s1 = a.space.id;
    s2 = b.space.id;
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("no row reads as null", async () => {
    expect(await getTabLayout(u1, s1)).toBeNull();
  });

  it("the first write is rev 1 and reads back as written", async () => {
    const saved = await putTabLayout(u1, s1, L1);
    expect(saved.rev).toBe(1);
    expect(saved.updatedAt).toBeInstanceOf(Date);
    const read = await getTabLayout(u1, s1);
    expect(read).toEqual({ layout: L1, rev: 1, updatedAt: saved.updatedAt });
  });

  it("last write wins on the whole document, and rev goes up by one each time", async () => {
    const second = await putTabLayout(u1, s1, L2);
    expect(second.rev).toBe(2);
    expect((await getTabLayout(u1, s1))?.layout).toEqual(L2);
    // The next write is made without knowing rev 2: it still lands, whole, and does not merge.
    const third = await putTabLayout(u1, s1, L1);
    expect(third.rev).toBe(3);
    const read = await getTabLayout(u1, s1);
    expect(read?.layout).toEqual(L1);
    expect(read?.rev).toBe(3);
    expect(third.updatedAt.getTime()).toBeGreaterThan(second.updatedAt.getTime());
  });

  it("an empty layout is a layout: rev still moves", async () => {
    const saved = await putTabLayout(u1, s1, { v: 2, tabs: [] });
    expect(saved.rev).toBe(4);
    expect((await getTabLayout(u1, s1))?.layout).toEqual({ v: 2, tabs: [] });
  });

  it("parallel writes each take their own rev", async () => {
    const before = (await getTabLayout(u1, s1))!.rev;
    const saved = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        putTabLayout(u1, s1, layoutOf(`0b0e5f6e-3c1d-4a53-9a55-00000000010${i}`, `c${i}`)),
      ),
    );
    expect(saved.map((s) => s.rev).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 6 }, (_, i) => before + 1 + i),
    );
    expect((await getTabLayout(u1, s1))?.rev).toBe(before + 6);
  });

  it("two users in one space, and one user in two spaces, do not see each other", async () => {
    expect(await getTabLayout(u2, s1)).toBeNull();
    expect(await getTabLayout(u1, s2)).toBeNull();
    const mine = (await getTabLayout(u1, s1))!;
    const other = await putTabLayout(u2, s1, L2);
    expect(other.rev).toBe(1);
    const elsewhere = await putTabLayout(u1, s2, L1);
    expect(elsewhere.rev).toBe(1);
    // u1 in s1 is untouched by either write; each row keeps its own rev.
    expect(await getTabLayout(u1, s1)).toEqual(mine);
    expect((await getTabLayout(u2, s1))?.layout).toEqual(L2);
    expect((await getTabLayout(u1, s2))?.layout).toEqual(L1);
    await putTabLayout(u2, s1, L1);
    expect(await getTabLayout(u1, s1)).toEqual(mine);
  });

  it("a document over the size limit is refused and the stored one stays", async () => {
    const before = await getTabLayout(u1, s1);
    const big = layoutOf("0b0e5f6e-3c1d-4a53-9a55-000000000009", "x".repeat(MAX_TAB_LAYOUT_BYTES));
    await expect(putTabLayout(u1, s1, big)).rejects.toThrow(RangeError);
    expect(await getTabLayout(u1, s1)).toEqual(before);
  });

  it("the largest document the schema accepts stores and reads back whole", async () => {
    // 12 tabs x 8 panes, contents of 1 024 three-byte characters, names of 40: the byte maximum.
    const tabs = Array.from({ length: 12 }, (_, i) => {
      const kids = Array.from({ length: 8 }, (_, j) => ({
        t: "leaf",
        id: `pane_${String(i * 10 + j).padStart(4, "0")}`,
        c: `${String(i * 10 + j).padStart(4, "0")}${"€".repeat(1020)}`,
      }));
      return {
        id: `0b0e5f6e-3c1d-4a53-9a55-${String(i + 1).padStart(12, "0")}`,
        at: Number.MAX_SAFE_INTEGER,
        name: "€".repeat(40),
        focus: kids[0]!.id,
        root: { t: "split", dir: "row", kids, sizes: kids.map(() => 0.125) },
      };
    });
    const big = { v: 2, tabs };
    expect(tabLayoutSchema.safeParse(big).success).toBe(true);
    const bytes = Buffer.byteLength(JSON.stringify(big));
    expect(bytes).toBeGreaterThan(300_000);
    expect(bytes).toBeLessThan(MAX_TAB_LAYOUT_BYTES);
    const saved = await putTabLayout(u1, s1, big);
    expect((await getTabLayout(u1, s1))?.layout).toEqual(big);
    expect((await getTabLayout(u1, s1))?.rev).toBe(saved.rev);
  });

  it("a value that is not JSON is refused", async () => {
    await expect(putTabLayout(u1, s1, undefined)).rejects.toThrow(TypeError);
  });

  it("deleting the space removes its rows, and only its rows", async () => {
    await destroySpace(s2);
    const n = await withLandlordDb((db) =>
      db.one(sql`SELECT count(*) AS n FROM tab_layouts WHERE space_id = ${s2}`),
    );
    expect(Number(n?.n)).toBe(0);
    expect(await getTabLayout(u1, s1)).not.toBeNull();
  });
});
