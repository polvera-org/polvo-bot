// The SQLite backend (s3 of db-providers): one file per space, migrations by user_version, a
// per-file mutex that serializes transactions whose bodies await, the one-process lockfile and
// sqlite-vec. Runs anywhere: no server needed.
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { dbConfigFrom } from "../../src/config.js";
import type { Db, SpaceRef } from "../../src/db.js";
import { openDatabase } from "../../src/lifecycle.js";
import { inSpaceTx, onLandlord, onSpace } from "../../src/scope.js";
import { sql } from "../../src/sql.js";
import { LOCK_FILE, activeSqlite, openSqlite } from "../../src/sqlite/adapter.js";
import type { SqliteDatabase } from "../../src/sqlite/adapter.js";
import { DatabaseLockedError } from "../../src/sqlite/lockfile.js";
import {
  SQLITE_LANDLORD_MIGRATIONS,
  SQLITE_SPACE_MIGRATIONS,
  migrateSqlite,
  schemaVersion,
} from "../../src/sqlite/migrate.js";
import { VECTOR_DIMS } from "../../src/sqlite/vec.js";
import { schemaNameForSpace } from "../../src/tenant.js";

const newSpace = (): SpaceRef => {
  const id = randomUUID();
  return { id, schemaName: schemaNameForSpace(id) };
};
const count = async (db: Db, table: "probe" | "audit_log") =>
  (await db.one<{ n: number }>(sql`SELECT count(*) AS n FROM ${sql.id(table)}`))!.n;
const tick = () => new Promise((r) => setTimeout(r, 5));

let dir: string;
let s: SqliteDatabase;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "polvo-sqlite-"));
  s = openSqlite(dir);
});
afterEach(async () => {
  await s.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("migrations", () => {
  it("bring a fresh landlord and space to the latest version, and are idempotent", async () => {
    const space = newSpace();
    await s.adapter.onSpace(space, () => Promise.resolve());
    for (const [file, folder] of [
      [join(dir, "polvo.db"), SQLITE_LANDLORD_MIGRATIONS],
      [s.spacePath(space.schemaName), SQLITE_SPACE_MIGRATIONS],
    ] as const) {
      const db = new DatabaseSync(file);
      expect(schemaVersion(db)).toBeGreaterThan(0);
      expect(migrateSqlite(db, folder)).toBe(0);
      db.close();
    }
  });

  it("seed the space_settings singleton and the transcript counter", async () => {
    const space = newSpace();
    const row = await s.adapter.onSpace(space, (db) =>
      db.one<{ id: number; v: number }>(
        sql`SELECT s.id, t.value AS v FROM space_settings s, transcript_seq t`,
      ),
    );
    expect(row).toEqual({ id: 1, v: 0 });
  });

  it("refuse a database newer than the code", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA user_version = 999");
    expect(() => migrateSqlite(db, SQLITE_SPACE_MIGRATIONS)).toThrow(/newer than this polvo/);
    db.close();
  });
});

describe("schema rules", () => {
  it("enforce regex CHECKs through REGEXP", async () => {
    const insert = (db: Db, slug: string) =>
      db.run(sql`INSERT INTO agents (id, name, slug) VALUES (${randomUUID()}, 'a', ${slug})`);
    await s.adapter.onSpace(newSpace(), async (db) => {
      await insert(db, "ok-slug");
      await expect(insert(db, "Bad Slug")).rejects.toThrow(/CHECK constraint failed/);
    });
  });

  it("keep audit_log append-only", async () => {
    await s.adapter.onSpace(newSpace(), async (db) => {
      await db.run(
        sql`INSERT INTO audit_log (id, actor_kind, action) VALUES ('a1', 'system', 'x')`,
      );
      await expect(db.run(sql`UPDATE audit_log SET action = 'y'`)).rejects.toThrow(/append-only/);
      await expect(db.run(sql`DELETE FROM audit_log`)).rejects.toThrow(/append-only/);
      expect(await count(db, "audit_log")).toBe(1);
    });
  });

  it("report a unique violation with errcode 2067 and the columns", async () => {
    await s.adapter.onSpace(newSpace(), async (db) => {
      const ins = () =>
        db.run(sql`INSERT INTO agents (id, name, slug) VALUES (${randomUUID()}, 'a', 'dup')`);
      await ins();
      await expect(ins()).rejects.toMatchObject({
        errcode: 2067,
        message: expect.stringMatching(/UNIQUE constraint failed: agents\.slug/),
      });
    });
  });

  it("enforce foreign keys and write ISO timestamps with milliseconds", async () => {
    await s.adapter.onSpace(newSpace(), async (db) => {
      await expect(
        db.run(sql`INSERT INTO agent_credentials (agent_id, credential_id) VALUES ('no', 'no')`),
      ).rejects.toThrow(/FOREIGN KEY/);
      await db.run(sql`INSERT INTO audit_log (id, actor_kind, action) VALUES ('t', 'system', 'x')`);
      const row = await db.one<{ c: string }>(sql`SELECT created_at AS c FROM audit_log`);
      expect(row!.c).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    });
  });
});

describe("file per space", () => {
  it("keeps each space in its own file", async () => {
    const a = newSpace();
    const b = newSpace();
    for (const sp of [a, b])
      await s.adapter.onSpace(sp, (db) => db.run(sql`CREATE TABLE probe (id TEXT PRIMARY KEY)`));
    await s.adapter.onSpace(a, (db) => db.run(sql`INSERT INTO probe VALUES ('x')`));
    expect(await s.adapter.onSpace(a, (db) => count(db, "probe"))).toBe(1);
    expect(await s.adapter.onSpace(b, (db) => count(db, "probe"))).toBe(0);
    expect(existsSync(s.spacePath(a.schemaName))).toBe(true);
    expect(existsSync(join(dir, "spaces", `${b.schemaName}.db`))).toBe(true);
  });

  it("creates every file 0600, its -wal and -shm included", async () => {
    const a = newSpace();
    await s.adapter.onSpace(a, (db) => db.run(sql`CREATE TABLE probe (id TEXT PRIMARY KEY)`));
    const files = [join(dir, "polvo.db"), s.spacePath(a.schemaName)].flatMap((f) =>
      ["", "-wal", "-shm"].map((x) => f + x).filter((x) => existsSync(x)),
    );
    expect(files.length).toBeGreaterThanOrEqual(2);
    for (const f of files) expect(statSync(f).mode & 0o777, f).toBe(0o600);
  });

  it("rejects a schema name that is not space_<32 hex>", async () => {
    expect(() => s.spacePath("../polvo")).toThrow(/invalid space schema name/);
    await expect(
      s.adapter.onSpace({ id: "x", schemaName: "space_x" }, () => Promise.resolve(1)),
    ).rejects.toThrow(/invalid space schema name/);
  });

  it("destroySpace closes the file and deletes it with its -wal and -shm", async () => {
    const sp = newSpace();
    await s.adapter.onSpace(sp, (db) => db.run(sql`CREATE TABLE probe (id TEXT)`));
    const path = s.spacePath(sp.schemaName);
    expect(existsSync(`${path}-wal`)).toBe(true);
    await s.destroySpace(sp.schemaName);
    for (const f of [path, `${path}-wal`, `${path}-shm`]) expect(existsSync(f)).toBe(false);
    // Using it again starts a fresh, empty space.
    expect(
      await s.adapter.onSpace(sp, (db) =>
        db.all(sql`SELECT name FROM sqlite_master WHERE name = 'probe'`),
      ),
    ).toEqual([]);
  });
});

describe("transactions", () => {
  let sp: SpaceRef;
  beforeEach(async () => {
    sp = newSpace();
    await s.adapter.onSpace(sp, (db) => db.run(sql`CREATE TABLE probe (id TEXT PRIMARY KEY)`));
  });

  it("commit as one, and a throw rolls back and frees the mutex", async () => {
    await s.adapter.inSpaceTx(sp, async (db) => {
      await db.run(sql`INSERT INTO probe VALUES ('a')`);
      await tick();
      await db.run(sql`INSERT INTO probe VALUES ('b')`);
    });
    await expect(
      s.adapter.inSpaceTx(sp, async (db) => {
        await db.run(sql`INSERT INTO probe VALUES ('c')`);
        await tick();
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await s.adapter.onSpace(sp, (db) => count(db, "probe"))).toBe(2);
  });

  it("serialize two concurrent transactions on one space", async () => {
    const log: string[] = [];
    const body = (name: string) => async (db: Db) => {
      log.push(`${name}:start`);
      await db.lock("k");
      const n = await count(db, "probe");
      await tick();
      await db.run(sql`INSERT INTO probe VALUES (${`${name}${n}`})`);
      log.push(`${name}:end`);
    };
    await Promise.all([s.adapter.inSpaceTx(sp, body("a")), s.adapter.inSpaceTx(sp, body("b"))]);
    expect(log).toEqual(["a:start", "a:end", "b:start", "b:end"]);
    const ids = await s.adapter.onSpace(sp, (db) =>
      db.all<{ id: string }>(sql`SELECT id FROM probe ORDER BY id`),
    );
    expect(ids.map((r) => r.id)).toEqual(["a0", "b1"]);
  });

  it("make a lone statement from another caller wait for an open transaction", async () => {
    let seen: number | undefined;
    let inTx!: () => void;
    const started = new Promise<void>((r) => (inTx = r));
    const txDone = s.adapter.inSpaceTx(sp, async (db) => {
      await db.run(sql`INSERT INTO probe VALUES ('x')`);
      inTx();
      await tick();
      await tick();
      expect(seen).toBeUndefined();
    });
    await started;
    const read = s.adapter.onSpace(sp, async (other) => {
      seen = await count(other, "probe");
    });
    await Promise.all([txDone, read]);
    expect(seen).toBe(1);
  });

  it("send work spawned in a transaction that outlives it back through the mutex", async () => {
    let late!: Promise<number>;
    await s.adapter.inSpaceTx(sp, () => {
      late = (async () => {
        await tick();
        return s.adapter.onSpace(sp, (db) => count(db, "probe"));
      })();
      return Promise.resolve();
    });
    const other = s.adapter.inSpaceTx(sp, async (db) => {
      await db.run(sql`INSERT INTO probe VALUES ('y')`);
      await tick();
      await tick();
      throw new Error("rolled back");
    });
    await expect(other).rejects.toThrow("rolled back");
    // The late read waited for the other transaction and never saw its row.
    expect(await late).toBe(0);
  });

  it("let code inside a transaction reach the same space (joins, no deadlock)", async () => {
    await s.adapter.inSpaceTx(sp, async (db) => {
      await db.run(sql`INSERT INTO probe VALUES ('x')`);
      expect(await s.adapter.onSpace(sp, (inner) => count(inner, "probe"))).toBe(1);
    });
  });

  it("make a nested transaction a savepoint", async () => {
    await s.adapter.inSpaceTx(sp, async (db) => {
      await db.run(sql`INSERT INTO probe VALUES ('outer')`);
      await expect(
        s.adapter.inSpaceTx(sp, async (inner) => {
          await inner.run(sql`INSERT INTO probe VALUES ('inner')`);
          throw new Error("inner");
        }),
      ).rejects.toThrow("inner");
    });
    const ids = await s.adapter.onSpace(sp, (db) =>
      db.all<{ id: string }>(sql`SELECT id FROM probe`),
    );
    expect(ids.map((r) => r.id)).toEqual(["outer"]);
  });

  it("work the same on the landlord", async () => {
    await expect(
      s.adapter.inLandlordTx(async (db) => {
        await db.run(
          sql`INSERT INTO verification (id, identifier, value, expires_at) VALUES ('v', 'i', 'x', '2030-01-01T00:00:00.000Z')`,
        );
        throw new Error("no");
      }),
    ).rejects.toThrow("no");
    const n = await s.adapter.onLandlord((db) =>
      db.one<{ n: number }>(sql`SELECT count(*) AS n FROM verification`),
    );
    expect(n!.n).toBe(0);
  });
});

describe("instance hooks", () => {
  it("expose the landlord connection and delete every file on destroyAll", async () => {
    const sp = newSpace();
    await s.adapter.onSpace(sp, () => Promise.resolve());
    expect(s.landlordConnection().prepare("SELECT 1 AS x").get()).toEqual({ x: 1 });
    await s.destroyAll();
    expect(existsSync(join(dir, "polvo.db"))).toBe(false);
    expect(existsSync(s.spacePath(sp.schemaName))).toBe(false);
    expect(existsSync(join(dir, LOCK_FILE))).toBe(false);
    s = openSqlite(dir);
  });
});

describe("lockfile", () => {
  it("makes a second open of the directory fail fast", () => {
    expect(() => openSqlite(dir)).toThrow(DatabaseLockedError);
    expect(() => openSqlite(dir)).toThrow(/another polvo process/);
  });

  it("takes over a stale lock left by a dead process", async () => {
    await s.close();
    writeFileSync(join(dir, LOCK_FILE), "999999999");
    s = openSqlite(dir);
    expect(await s.adapter.onLandlord((db) => db.one(sql`SELECT 1 AS x`))).toEqual({ x: 1 });
  });

  it("is released on close", async () => {
    await s.close();
    expect(existsSync(join(dir, LOCK_FILE))).toBe(false);
    s = openSqlite(dir);
  });
});

describe("sqlite-vec", () => {
  it("loads and answers a cosine KNN on rs_embeddings_vec", async () => {
    await s.adapter.onSpace(newSpace(), async (db) => {
      const v = (hot: number) =>
        JSON.stringify(Array.from({ length: VECTOR_DIMS }, (_, i) => (i === hot ? 1 : 0)));
      for (const [id, hot] of [
        [1, 0],
        [2, 1],
        [3, 2],
      ] as const)
        await db.run(
          sql`INSERT INTO rs_embeddings_vec (rowid, embedding) VALUES (${id}, ${v(hot)})`,
        );
      const rows = await db.all<{ rowid: number }>(
        sql`SELECT rowid FROM rs_embeddings_vec WHERE embedding MATCH ${v(1)} AND k = 2 ORDER BY distance`,
      );
      expect(rows[0]!.rowid).toBe(2);
      const d = await db.one<{ d: number }>(sql`SELECT vec_distance_cosine(${v(1)}, ${v(1)}) AS d`);
      expect(d!.d).toBeCloseTo(0);
    });
  });
});

describe("openDatabase", () => {
  it("opens POLVO_DB=sqlite:<dir> and routes the scope helpers to it", async () => {
    await s.close();
    const db = openDatabase(dbConfigFrom({ POLVO_DB: `sqlite:${dir}` }));
    try {
      expect(db.kind).toBe("sqlite");
      const sp = newSpace();
      expect(await onSpace(sp, (h) => Promise.resolve(h.kind))).toBe("sqlite");
      await inSpaceTx(sp, (h) => h.run(sql`CREATE TABLE probe (id TEXT)`));
      expect(existsSync(activeSqlite().spacePath(sp.schemaName))).toBe(true);
      expect(await onLandlord((h) => h.one(sql`SELECT count(*) AS n FROM spaces`))).toEqual({
        n: 0,
      });
    } finally {
      await db.close();
    }
    s = openSqlite(dir);
  });
});
