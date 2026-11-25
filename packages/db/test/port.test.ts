// The Db port on Postgres (s1 of db-providers): the scope helpers pin the right schema, a
// transaction commits or rolls back as one, and the public form of a repository function takes a
// SpaceRef (space) or nothing (landlord).
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Db, SpaceRef } from "../src/db.js";

import { inSpaceTx, landlordFns, onLandlord, onSpace, spaceFns, spaceTxFns } from "../src/scope.js";
import { sql } from "../src/sql.js";
import { openTestDb, postgresReachable, SKIP_MESSAGE, pgOnly } from "./helpers.js";
import type { TestSpaces } from "./helpers.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const schemaOf = async (db: Db) =>
  (await db.one<{ s: string }>(sql`SELECT current_schema() AS s`))!.s;
const count = async (db: Db) =>
  Number((await db.one<{ n: string }>(sql`SELECT count(*) AS n FROM port_probe`))!.n);

describe.skipIf(!reachable || pgOnly)("Db port on Postgres", () => {
  let t: TestSpaces;
  let a: SpaceRef;
  let b: SpaceRef;
  beforeAll(async () => {
    t = await openTestDb();
    a = (await t.space("pa")).space;
    b = (await t.space("pb")).space;
    for (const s of [a, b])
      await onSpace(s, (db) => db.run(sql`CREATE TABLE port_probe (id text PRIMARY KEY)`));
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("onSpace pins the space's schema; onLandlord stays on public", async () => {
    expect(await onSpace(a, schemaOf)).toBe(a.schemaName);
    expect(await onSpace(b, schemaOf)).toBe(b.schemaName);
    expect(await onLandlord(schemaOf)).toBe("public");
  });

  it("all, one, run", async () => {
    await onSpace(a, async (db) => {
      expect(await db.run(sql`INSERT INTO port_probe (id) VALUES (${"r1"}), (${"r2"})`)).toEqual({
        changes: 2,
      });
      const rows = await db.all<{ id: string }>(
        sql`SELECT id FROM port_probe WHERE id IN ${sql.in(["r1", "r2", "x"])} ORDER BY id`,
      );
      expect(rows.map((r) => r.id)).toEqual(["r1", "r2"]);
      expect(await db.one(sql`SELECT id FROM port_probe WHERE id = ${"none"}`)).toBeUndefined();
      expect(await db.run(sql`DELETE FROM port_probe WHERE id IN ${sql.in(["r1", "r2"])}`)).toEqual(
        {
          changes: 2,
        },
      );
    });
    expect(await onSpace(b, count)).toBe(0);
  });

  it("inSpaceTx commits as one and rolls back on a throw; lock works inside it", async () => {
    await inSpaceTx(a, async (db) => {
      await db.lock("port-test");
      await db.run(sql`INSERT INTO port_probe (id) VALUES (${"t1"})`);
    });
    await expect(
      inSpaceTx(a, async (db) => {
        await db.run(sql`INSERT INTO port_probe (id) VALUES (${"t2"})`);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await onSpace(a, count)).toBe(1);
    await onSpace(a, (db) => db.run(sql`DELETE FROM port_probe`));
  });

  it("spaceFns, spaceTxFns and landlordFns give each (db, …) function its public form", async () => {
    const repo = {
      probe: async (db: Db, id: string) => {
        await db.run(sql`INSERT INTO port_probe (id) VALUES (${id})`);
        return schemaOf(db);
      },
      failAfterInsert: async (db: Db, id: string) => {
        await db.run(sql`INSERT INTO port_probe (id) VALUES (${id})`);
        throw new Error("after insert");
      },
    };
    const { probe } = spaceFns(repo);
    expect(await probe(a, "s1")).toBe(a.schemaName);
    expect(await probe(b, "s2")).toBe(b.schemaName);
    const { failAfterInsert } = spaceTxFns(repo);
    await expect(failAfterInsert(a, "s3")).rejects.toThrow("after insert");
    expect(await onSpace(a, count)).toBe(1);
    expect(await onSpace(b, count)).toBe(1);
    const { schemaOf: landlordSchema } = landlordFns({ schemaOf });
    expect(await landlordSchema()).toBe("public");
  });
});
