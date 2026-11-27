// The SQLite backend (s3 of db-providers): one file per space, migrations by user_version, a
// per-file mutex that serializes transactions whose bodies await, the one-process lockfile and
// sqlite-vec. Runs anywhere: no server needed.
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { dbConfigFrom } from "../../src/config.js";
import type { Db, SpaceRef } from "../../src/db.js";
import { SpaceNotFoundError } from "../../src/errors.js";
import { openDatabase } from "../../src/lifecycle.js";
import { inSpaceTx, onLandlord, onSpace } from "../../src/scope.js";
import { sql } from "../../src/sql.js";
import { LOCK_FILE, activeSqlite, openSqlite, regexp } from "../../src/sqlite/adapter.js";
import type { SqliteDatabase } from "../../src/sqlite/adapter.js";
import {
  DatabaseLockedError,
  LockFileInvalidError,
  acquireLock,
} from "../../src/sqlite/lockfile.js";
import {
  SQLITE_LANDLORD_MIGRATIONS,
  SQLITE_SPACE_MIGRATIONS,
  migrateSqlite,
  schemaVersion,
} from "../../src/sqlite/migrate.js";
import { VECTOR_DIMS } from "../../src/sqlite/vec.js";
import { schemaNameForSpace } from "../../src/tenant.js";

/** A space whose file exists (what provisionSpace does through migrateSpace). */
const newSpace = (db: SqliteDatabase = s): SpaceRef => {
  const id = randomUUID();
  const ref = { id, schemaName: schemaNameForSpace(id) };
  db.migrateSpace(ref.schemaName);
  return ref;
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

  it("refuse a database that already breaks a foreign key, before any pending file runs", () => {
    const folder = join(dir, "fk-precheck");
    mkdirSync(folder);
    writeFileSync(
      join(folder, "0000_base.sql"),
      "CREATE TABLE parents (id TEXT PRIMARY KEY); CREATE TABLE kids (id TEXT, parent_id TEXT REFERENCES parents (id));",
    );
    const path = join(dir, "fk-precheck.db");
    const db = new DatabaseSync(path);
    db.exec("PRAGMA foreign_keys = ON");
    migrateSqlite(db, folder);
    // Edited by hand with foreign keys off: two rows point at parents that do not exist.
    db.exec("PRAGMA foreign_keys = OFF");
    db.exec("INSERT INTO kids (id, parent_id) VALUES ('k1', 'nobody'), ('k2', 'nobody')");
    db.exec("PRAGMA foreign_keys = ON");
    writeFileSync(join(folder, "0001_more.sql"), "CREATE TABLE later (id TEXT);");

    let message = "";
    try {
      migrateSqlite(db, folder);
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    expect(message).toMatch(/already has 2 row\(s\) that break a foreign key \(first: kids rowid 1 → parents\)/);
    expect(message).toContain("no migration was run");
    // The file as SQLite names it (a temp folder may sit behind a symlink).
    const file = (db.prepare("PRAGMA database_list").get() as { file: string }).file;
    expect(file).toMatch(/fk-precheck\.db$/);
    expect(message).toContain(`Back up ${file}`);
    expect(message).toContain(`sqlite3 ${file} 'PRAGMA foreign_key_check'`);
    // Nothing ran: still at version 1, no new table, foreign keys back on.
    expect(schemaVersion(db)).toBe(1);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'later'").all()).toEqual([]);
    expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });

    // Once the rows are fixed, the pending file runs.
    db.exec("DELETE FROM kids");
    expect(migrateSqlite(db, folder)).toBe(1);
    db.close();
  });

  it("roll back a file that leaves a broken foreign key, and name the row", () => {
    const folder = join(dir, "fk-after");
    mkdirSync(folder);
    writeFileSync(
      join(folder, "0000_base.sql"),
      "CREATE TABLE parents (id TEXT PRIMARY KEY); CREATE TABLE kids (id TEXT, parent_id TEXT REFERENCES parents (id));",
    );
    writeFileSync(join(folder, "0001_bad.sql"), "INSERT INTO kids (id, parent_id) VALUES ('k1', 'nobody');");
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    expect(() => migrateSqlite(db, folder)).toThrow(
      /sqlite migration 0001_bad\.sql failed: it leaves 1 row\(s\) that break a foreign key \(first: kids rowid 1 → parents\)/,
    );
    expect(schemaVersion(db)).toBe(1);
    expect(db.prepare("SELECT count(*) AS n FROM kids").get()).toEqual({ n: 0 });
    expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
    db.close();
  });

  it("space 0006 rebuilds `sessions` for kind `call` and keeps every row that references it", () => {
    // A space at 0005 with a chat, its helper and their transcript, then migrated to 0006.
    const folder = join(dir, "upto-0005");
    mkdirSync(folder);
    const files = readdirSync(SQLITE_SPACE_MIGRATIONS).filter((f) => /^\d{4}_.*\.sql$/.test(f));
    for (const f of files.filter((f) => f < "0006"))
      copyFileSync(join(SQLITE_SPACE_MIGRATIONS, f), join(folder, f));
    const db = new DatabaseSync(join(dir, "space-0005.db"));
    db.exec("PRAGMA foreign_keys = ON");
    db.function("regexp", { deterministic: true }, regexp);
    migrateSqlite(db, folder);
    expect(schemaVersion(db)).toBe(6);
    db.exec(`
      INSERT INTO agents (id, name, slug) VALUES ('a1', 'Ada', 'ada');
      INSERT INTO sessions (id, kind, agent_id) VALUES ('s1', 'chat', 'a1');
      INSERT INTO sessions (id, kind, agent_id, parent_session_id, root_session_id, depth)
        VALUES ('s2', 'chat', 'a1', 's1', 's1', 1);
      INSERT INTO messages (id, session_id, seq, author_kind) VALUES ('m1', 's1', 1, 'owner');
      INSERT INTO messages (id, session_id, seq, author_kind) VALUES ('m2', 's2', 2, 'agent');
      INSERT INTO spend (id, kind, microusd, agent_id) VALUES ('p1', 'router', 5, 'a1');
    `);

    expect(migrateSqlite(db, SQLITE_SPACE_MIGRATIONS)).toBe(files.length - 6);
    const all = (q: string) => db.prepare(q).all();
    expect(all("SELECT id, parent_session_id AS p FROM sessions ORDER BY id")).toEqual([
      { id: "s1", p: null },
      { id: "s2", p: "s1" },
    ]);
    expect(all("SELECT id FROM messages ORDER BY id")).toEqual([{ id: "m1" }, { id: "m2" }]);
    expect(all("SELECT id, kind FROM spend")).toEqual([{ id: "p1", kind: "router" }]);
    // References still name `sessions`; foreign keys are on again and hold.
    expect(all(`SELECT "table" AS t FROM pragma_foreign_key_list('messages')`)).toContainEqual({
      t: "sessions",
    });
    expect(all("PRAGMA foreign_key_check")).toEqual([]);
    expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
    expect(db.prepare("PRAGMA legacy_alter_table").get()).toEqual({ legacy_alter_table: 0 });
    expect(all("SELECT name FROM sqlite_master WHERE name LIKE '%_old'")).toEqual([]);
    const indexes = all(
      `SELECT name FROM sqlite_master
        WHERE type = 'index' AND tbl_name = 'sessions' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
    );
    expect(indexes).toEqual(
      [
        "sessions_activity_idx",
        "sessions_agent_idx",
        "sessions_parent_idx",
        "sessions_thread_segment_uq",
      ].map((name) => ({ name })),
    );

    // The new values pass their checks; others still fail. Deleting a session still cascades.
    const run = (q: string) => () => db.exec(q);
    run("INSERT INTO sessions (id, kind, agent_id) VALUES ('c1', 'call', 'a1')")();
    run("INSERT INTO spend (id, kind, microusd, agent_id) VALUES ('p2', 'voice', 7, 'a1')")();
    expect(run("INSERT INTO sessions (id, kind, agent_id) VALUES ('x', 'bogus', 'a1')")).toThrow(
      /CHECK constraint failed/,
    );
    expect(run("INSERT INTO spend (id, kind, microusd) VALUES ('x', 'bogus', 1)")).toThrow(
      /CHECK constraint failed/,
    );
    expect(
      run("INSERT INTO messages (id, session_id, seq, author_kind) VALUES ('x', 'no', 3, 'owner')"),
    ).toThrow(/FOREIGN KEY/);
    db.exec("DELETE FROM sessions WHERE id = 's2'");
    expect(all("SELECT id FROM messages ORDER BY id")).toEqual([{ id: "m1" }]);

    // The agent's character and voice: null until set.
    expect(
      all("SELECT character_style AS s, character_look AS l, voice_id AS v FROM agents"),
    ).toEqual([{ s: null, l: null, v: null }]);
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
  });

  it("never brings a purged or unknown space back: only migrateSpace creates a file", async () => {
    const sp = newSpace();
    const path = s.spacePath(sp.schemaName);
    await s.destroySpace(sp.schemaName);
    await expect(s.adapter.onSpace(sp, () => Promise.resolve(1))).rejects.toThrow(
      SpaceNotFoundError,
    );
    await expect(s.adapter.inSpaceTx(sp, () => Promise.resolve(1))).rejects.toMatchObject({
      code: "space_not_found",
      schemaName: sp.schemaName,
    });
    const id = randomUUID();
    await expect(
      s.adapter.onSpace({ id, schemaName: schemaNameForSpace(id) }, () => Promise.resolve(1)),
    ).rejects.toThrow(SpaceNotFoundError);
    expect(existsSync(path)).toBe(false);
    expect(existsSync(s.spacePath(schemaNameForSpace(id)))).toBe(false);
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

  it("run sibling nested transactions one after the other, each in its own savepoint", async () => {
    await s.adapter.inSpaceTx(sp, async () => {
      const results = await Promise.allSettled([
        s.adapter.inSpaceTx(sp, async (db) => {
          await tick();
          await db.run(sql`INSERT INTO probe VALUES ('a')`);
          throw new Error("a fails");
        }),
        s.adapter.inSpaceTx(sp, (db) => db.run(sql`INSERT INTO probe VALUES ('b')`)),
      ]);
      expect(results.map((r) => r.status)).toEqual(["rejected", "fulfilled"]);
    });
    const ids = await s.adapter.onSpace(sp, (db) =>
      db.all<{ id: string }>(sql`SELECT id FROM probe`),
    );
    expect(ids.map((r) => r.id)).toEqual(["b"]);
  });

  it("keep a failed sibling's write out whichever finishes first", async () => {
    await s.adapter.inSpaceTx(sp, async () => {
      await Promise.allSettled([
        s.adapter.inSpaceTx(sp, async (db) => {
          await db.run(sql`INSERT INTO probe VALUES ('a')`);
          await tick();
          return 1;
        }),
        s.adapter.inSpaceTx(sp, async (db) => {
          await db.run(sql`INSERT INTO probe VALUES ('b')`);
          throw new Error("b fails");
        }),
      ]);
    });
    const ids = await s.adapter.onSpace(sp, (db) =>
      db.all<{ id: string }>(sql`SELECT id FROM probe`),
    );
    expect(ids.map((r) => r.id)).toEqual(["a"]);
  });

  it("make the parent's statement wait for its open nested transaction (not roll back with it)", async () => {
    await s.adapter.inSpaceTx(sp, async (db) => {
      let opened!: () => void;
      const open = new Promise<void>((r) => (opened = r));
      const child = s.adapter.inSpaceTx(sp, async (inner) => {
        await inner.run(sql`INSERT INTO probe VALUES ('child')`);
        opened();
        await tick();
        throw new Error("child rolls back");
      });
      const childFails = expect(child).rejects.toThrow("child rolls back");
      await open;
      await db.run(sql`INSERT INTO probe VALUES ('parent')`);
      await childFails;
      // Run after the child: it sees the rollback, not the child's row.
      expect(await count(db, "probe")).toBe(1);
    });
    const ids = await s.adapter.onSpace(sp, (db) =>
      db.all<{ id: string }>(sql`SELECT id FROM probe`),
    );
    expect(ids.map((r) => r.id)).toEqual(["parent"]);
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
  it("delete every database file on destroyAll, and release the lock", async () => {
    const sp = newSpace();
    await s.destroyAll();
    expect(existsSync(join(dir, "polvo.db"))).toBe(false);
    expect(existsSync(s.spacePath(sp.schemaName))).toBe(false);
    s = openSqlite(dir);
  });
});

/** The landlord's BetterAuth tables as these tests use them. */
interface AuthTables {
  verification: { id: string; identifier: string; value: string; expires_at: string };
}

describe("BetterAuth on the landlord", () => {
  const auth = () => (s.authDatabase() as { db: Kysely<AuthTables> }).db;
  const verification = (id: string) => ({
    id,
    identifier: "i",
    value: "x",
    expires_at: "2030-01-01T00:00:00.000Z",
  });
  const polvoInsert = (db: Db, id: string) =>
    db.run(
      sql`INSERT INTO verification (id, identifier, value, expires_at) VALUES (${id}, 'i', 'x', '2030-01-01T00:00:00.000Z')`,
    );
  const ids = async () =>
    (
      await s.adapter.onLandlord((db) =>
        db.all<{ id: string }>(sql`SELECT id FROM verification ORDER BY id`),
      )
    ).map((r) => r.id);

  it("keeps an auth write made while a polvo landlord transaction is open and rolls back", async () => {
    let inTx!: () => void;
    const started = new Promise<void>((r) => (inTx = r));
    const polvo = s.adapter.inLandlordTx(async (db) => {
      await polvoInsert(db, "polvo");
      inTx();
      await tick();
      await tick();
      throw new Error("polvo rolls back");
    });
    await started;
    const write = auth().insertInto("verification").values(verification("auth")).execute();
    await expect(polvo).rejects.toThrow("polvo rolls back");
    await write;
    expect(await ids()).toEqual(["auth"]);
  });

  it("runs a polvo landlord transaction while a BetterAuth transaction is open", async () => {
    let inTx!: () => void;
    const started = new Promise<void>((r) => (inTx = r));
    const authTx = auth()
      .transaction()
      .execute(async (trx) => {
        await trx.insertInto("verification").values(verification("a1")).execute();
        inTx();
        await tick();
        await trx.insertInto("verification").values(verification("a2")).execute();
      });
    await started;
    await Promise.all([authTx, s.adapter.inLandlordTx((db) => polvoInsert(db, "p"))]);
    expect(await ids()).toEqual(["a1", "a2", "p"]);
  });

  it("lets polvo code inside a BetterAuth transaction join it, and rolls both back", async () => {
    await expect(
      auth()
        .transaction()
        .execute(async (trx) => {
          await trx.insertInto("verification").values(verification("a")).execute();
          // A BetterAuth hook calling polvo (isBootstrapClaimOpenFor): joins, no deadlock.
          const seen = await s.adapter.onLandlord((db) =>
            db.one<{ n: number }>(sql`SELECT count(*) AS n FROM verification`),
          );
          expect(seen!.n).toBe(1);
          await s.adapter.inLandlordTx((db) => polvoInsert(db, "p"));
          throw new Error("auth rolls back");
        }),
    ).rejects.toThrow("auth rolls back");
    expect(await ids()).toEqual([]);
  });

  it("joins a polvo landlord transaction it is called from", async () => {
    await expect(
      s.adapter.inLandlordTx(async (db) => {
        await polvoInsert(db, "p");
        await auth().insertInto("verification").values(verification("a")).execute();
        await auth()
          .transaction()
          .execute((trx) => trx.insertInto("verification").values(verification("b")).execute());
        throw new Error("polvo rolls back");
      }),
    ).rejects.toThrow("polvo rolls back");
    expect(await ids()).toEqual([]);
  });

  // Round-3 m9: a joined BetterAuth statement from the parent's context ran inside the child's
  // savepoint and rolled back with it.
  it("makes a parent-context auth statement wait for an open nested transaction", async () => {
    await auth()
      .transaction()
      .execute(async () => {
        let opened!: () => void;
        const open = new Promise<void>((r) => (opened = r));
        const child = s.adapter.inLandlordTx(async (db) => {
          await polvoInsert(db, "child");
          opened();
          await tick();
          throw new Error("child rolls back");
        });
        const childFails = expect(child).rejects.toThrow("child rolls back");
        await open;
        await auth().insertInto("verification").values(verification("parent-auth")).execute();
        await childFails;
      });
    expect(await ids()).toEqual(["parent-auth"]);
  });

  // Round-2 C1: Kysely's own connection mutex, taken in the opposite order to the landlord's,
  // deadlocked a BetterAuth transaction against a concurrent BetterAuth statement.
  describe("never deadlocks", () => {
    /** Rejects if `p` has not settled within `ms`: a deadlock fails the test instead of hanging it. */
    const settles = <T>(p: Promise<T>, ms = 5000): Promise<T> => {
      let timer!: NodeJS.Timeout;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`deadlock: not settled in ${ms} ms`)), ms);
      });
      return Promise.race([p, late]).finally(() => clearTimeout(timer));
    };
    const authTx = (id: string) =>
      auth()
        .transaction()
        .execute((trx) => trx.insertInto("verification").values(verification(id)).execute());
    const authRead = () => auth().selectFrom("verification").selectAll().execute();

    it("a BetterAuth transaction and a lone BetterAuth statement, in both orders", async () => {
      await settles(Promise.all([authTx("t1"), authRead()]));
      await settles(Promise.all([authRead(), authTx("t2")]));
      expect(await settles(s.adapter.onLandlord((db) => db.one(sql`SELECT 1 AS x`)))).toEqual({
        x: 1,
      });
      expect(await ids()).toEqual(["t1", "t2"]);
    });

    it("a plain BetterAuth statement inside a BetterAuth transaction's callback", async () => {
      await settles(
        auth()
          .transaction()
          .execute(async (trx) => {
            await trx.insertInto("verification").values(verification("a")).execute();
            await auth().insertInto("verification").values(verification("b")).execute();
            expect(await authRead()).toHaveLength(2);
          }),
      );
      expect(await ids()).toEqual(["a", "b"]);
    });

    it("a polvo transaction, then a BetterAuth transaction, then a BetterAuth statement", async () => {
      const polvo = s.adapter.inLandlordTx(async (db) => {
        await polvoInsert(db, "p");
        await tick();
      });
      await new Promise((r) => setImmediate(r));
      const tx = authTx("t");
      await new Promise((r) => setImmediate(r));
      await settles(Promise.all([polvo, tx, authRead()]));
      expect(await ids()).toEqual(["p", "t"]);
    });

    it("an interleaved burst of statements and transactions keeps every committed row", async () => {
      const auths: Promise<unknown>[] = [];
      const polvos: Promise<void>[] = [];
      for (let i = 0; i < 20; i++) {
        const n = String(i).padStart(2, "0");
        auths.push(authRead(), authTx(`a${n}`));
        polvos.push(
          s.adapter.inLandlordTx(async (db) => {
            await polvoInsert(db, `p${n}`);
            await new Promise((r) => setImmediate(r));
            if (i % 2) throw new Error("odd polvo transactions roll back");
          }),
        );
      }
      const [, settled] = await settles(
        Promise.all([Promise.all(auths), Promise.allSettled(polvos)]),
        15_000,
      );
      expect(settled.filter((r) => r.status === "rejected")).toHaveLength(10);
      const rows = await ids();
      expect(rows.filter((id) => id.startsWith("a"))).toHaveLength(20);
      expect(rows.filter((id) => id.startsWith("p"))).toEqual(
        Array.from({ length: 10 }, (_, k) => `p${String(k * 2).padStart(2, "0")}`),
      );
    });
  });
});

describe("lockfile", () => {
  const lockPath = () => join(dir, LOCK_FILE);

  it("makes a second open of the directory fail fast", () => {
    expect(() => openSqlite(dir)).toThrow(DatabaseLockedError);
    expect(() => openSqlite(dir)).toThrow(
      new RegExp(`another polvo process \\(pid ${process.pid}\\)`),
    );
  });

  it("opens over a lock file left by this pid when nothing holds it (a restarted container)", async () => {
    await s.close();
    // What a crashed earlier process with this same pid leaves: the file with its pid in it.
    const left = new DatabaseSync(lockPath());
    expect(left.prepare("SELECT pid FROM owner").get()).toEqual({ pid: process.pid });
    left.close();
    s = openSqlite(dir);
    expect(await s.adapter.onLandlord((db) => db.one(sql`SELECT 1 AS x`))).toEqual({ x: 1 });
  });

  it("refuses a file that is no lock, a pid file of an older build included", async () => {
    await s.close();
    const thrown = (): unknown => {
      try {
        acquireLock(lockPath())();
      } catch (err) {
        return err;
      }
      return undefined;
    };
    for (const text of [String(spawnSync(process.execPath, ["-e", "0"]).pid), "not a lock, not a pid\n"]) {
      writeFileSync(lockPath(), text);
      const invalid = thrown();
      expect(invalid).toBeInstanceOf(LockFileInvalidError);
      expect(invalid).toMatchObject({ code: "lock_file_invalid", cause: expect.anything() });
      expect(readFileSync(lockPath(), "utf8")).toBe(text); // left as it was
    }
    rmSync(lockPath());
    s = openSqlite(dir);
  });

  it("is released on close, and the file is kept 0600", async () => {
    await s.close();
    expect(statSync(lockPath()).mode & 0o777).toBe(0o600);
    s = openSqlite(dir);
  });

  it("refuses while another live process holds it, and opens once that one is killed", async () => {
    await s.close();
    const pkg = join(dirname(fileURLToPath(import.meta.url)), "../..");
    const child = spawn(
      process.execPath,
      ["--import", "tsx", join(pkg, "test/sqlite/lock-holder.ts"), lockPath()],
      { cwd: pkg, stdio: ["ignore", "pipe", "inherit"] },
    );
    const exited = new Promise((r) => child.once("exit", r));
    try {
      await new Promise<void>((resolve, reject) => {
        child.stdout.on("data", (b: Buffer) => b.toString().includes("locked") && resolve());
        child.once("exit", (code) => reject(new Error(`lock holder exited (${code})`)));
      });
      let refused: unknown;
      try {
        acquireLock(lockPath());
      } catch (err) {
        refused = err;
      }
      expect(refused).toBeInstanceOf(DatabaseLockedError);
      expect(refused).toMatchObject({ code: "database_locked", pid: child.pid });
      expect(() => openSqlite(dir)).toThrow(DatabaseLockedError);
    } finally {
      child.kill("SIGKILL");
      await exited;
    }
    // Killed without a chance to clean up: the kernel dropped its lock.
    s = openSqlite(dir);
    expect(await s.adapter.onLandlord((db) => db.one(sql`SELECT 1 AS x`))).toEqual({ x: 1 });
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
      const sp = newSpace(activeSqlite());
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
