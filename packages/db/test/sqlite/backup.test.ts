// Backup and restore of a SQLite directory (polvo db-backup / db-restore): online copies taken
// while another process writes, checked, restored in place of a directory with the old one moved
// aside, and a backup read as untrusted input. Runs anywhere: no server needed.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { sql } from "../../src/sql.js";
import { openSqlite, regexp } from "../../src/sqlite/adapter.js";
import {
  SQLITE_BACKUP_FORMAT,
  SQLITE_BACKUP_MANIFEST,
  SqliteBackupError,
  backupSqlite,
  restoreSqlite,
  sqliteUserCount,
} from "../../src/sqlite/backup.js";
import type { SqliteBackupManifest } from "../../src/sqlite/backup.js";
import { DatabaseLockedError } from "../../src/sqlite/lockfile.js";
import {
  SQLITE_LANDLORD_MIGRATIONS,
  latestSqliteVersion,
} from "../../src/sqlite/migrate.js";
import { loadVec } from "../../src/sqlite/vec.js";
import { schemaNameForSpace } from "../../src/tenant.js";

const PKG = join(dirname(fileURLToPath(import.meta.url)), "../..");
const mode = (p: string) => statSync(p).mode & 0o777;

let root: string;
let dir: string;
let schema: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "polvo-sqlite-backup-"));
  dir = join(root, "db");
  schema = schemaNameForSpace(randomUUID());
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** The writer process (test/sqlite/writer.ts), once it says it is ready. */
async function startWriter(): Promise<{ child: ChildProcess; stop: () => Promise<void> }> {
  const child = spawn(
    process.execPath,
    ["--import", "tsx", join(PKG, "test/sqlite/writer.ts"), dir, schema],
    { cwd: PKG, stdio: ["ignore", "pipe", "inherit"] },
  );
  const exited = new Promise((r) => child.once("exit", r));
  await new Promise<void>((resolve, reject) => {
    child.stdout.on("data", (b: Buffer) => b.toString().includes("ready") && resolve());
    child.once("exit", (code) => reject(new Error(`writer exited (${code})`)));
  });
  return {
    child,
    stop: async () => {
      child.kill("SIGKILL");
      await exited;
    },
  };
}

/**
 * `PRAGMA integrity_check` of `file` on a bare connection: without `regexp` when `withRegexp` is
 * false, as a tool outside polvo would open it. A failure to run is returned as its message.
 */
function integrity(file: string, withRegexp: boolean): string[] {
  const conn = new DatabaseSync(file, { readOnly: true });
  try {
    if (withRegexp) conn.function("regexp", { deterministic: true }, regexp);
    const rows = conn.prepare("PRAGMA integrity_check").all() as { integrity_check: string }[];
    return rows.map((r) => r.integrity_check);
  } catch (err) {
    return [(err as Error).message];
  } finally {
    conn.close();
  }
}

/** Opens one copied file and returns what the tests compare: its probe rows, all of 1..n. */
function probeRows(file: string, space: boolean): { n: number; vec?: number } {
  const conn = new DatabaseSync(file, { readOnly: true, allowExtension: space });
  try {
    // The CHECKs call REGEXP: integrity_check evaluates them.
    conn.function("regexp", { deterministic: true }, regexp);
    if (space) loadVec(conn);
    const ok = conn.prepare("PRAGMA integrity_check").all() as { integrity_check: string }[];
    expect(ok.map((r) => r.integrity_check)).toEqual(["ok"]);
    const r = conn.prepare("SELECT count(*) AS c, coalesce(max(n), 0) AS m FROM probe").get() as {
      c: number;
      m: number;
    };
    // No torn transaction: n rows are exactly 1..n.
    expect(r.c).toBe(r.m);
    if (!space) return { n: r.c };
    const v = conn.prepare("SELECT count(*) AS c FROM rs_embeddings_vec").get() as { c: number };
    return { n: r.c, vec: v.c };
  } finally {
    conn.close();
  }
}

describe("backupSqlite", () => {
  it("copies every file while another process writes; each copy is whole, checked and 0600", async () => {
    const writer = await startWriter();
    const backups: string[] = [];
    try {
      for (let i = 0; i < 3; i++) {
        await new Promise((r) => setTimeout(r, 150));
        const dest = join(root, "out", `b${i}`);
        const m = backupSqlite(dir, dest);
        expect(m.format).toBe(SQLITE_BACKUP_FORMAT);
        expect(m.files.map((f) => f.file)).toEqual(["polvo.db", `spaces/${schema}.db`]);
        backups.push(dest);
      }
    } finally {
      await writer.stop();
    }
    const seen: number[] = [];
    for (const dest of backups) {
      expect(mode(dest)).toBe(0o700);
      expect(mode(join(dest, "spaces"))).toBe(0o700);
      const m = JSON.parse(readFileSync(join(dest, SQLITE_BACKUP_MANIFEST), "utf8")) as SqliteBackupManifest;
      expect(mode(join(dest, SQLITE_BACKUP_MANIFEST))).toBe(0o600);
      expect(m.files[0]!.schemaVersion).toBe(latestSqliteVersion(SQLITE_LANDLORD_MIGRATIONS));
      for (const f of m.files) {
        expect(mode(join(dest, f.file))).toBe(0o600);
        expect(statSync(join(dest, f.file)).size).toBe(f.bytes);
      }
      // One file each: no -wal or -shm beside a copy.
      expect(readdirSync(join(dest, "spaces"))).toEqual([`${schema}.db`]);
      const landlord = probeRows(join(dest, "polvo.db"), false);
      const space = probeRows(join(dest, "spaces", `${schema}.db`), true);
      expect(landlord.n).toBeGreaterThanOrEqual(20);
      expect(space.n).toBeGreaterThanOrEqual(20);
      expect(space.vec).toBe(space.n);
      seen.push(space.n);
    }
    // The writer kept going between backups: they are snapshots of a live database.
    expect(seen[2]!).toBeGreaterThan(seen[0]!);
  });

  it("checks copies whose rows meet REGEXP CHECKs, which need the regexp function", async () => {
    const s = openSqlite(dir);
    try {
      await s.adapter.onLandlord(async (db) => {
        await db.run(sql`INSERT INTO "user" (id, name, email) VALUES ('u1', 'U', 'u1@x.test')`);
        await db.run(sql`
          INSERT INTO spaces (id, name, slug, schema_name, owner_user_id)
          VALUES ('s1', 'S', 'home', ${schema}, 'u1')`);
      });
    } finally {
      await s.close();
    }
    // A tool that opens the file without the function cannot check it.
    expect(integrity(join(dir, "polvo.db"), false)).not.toEqual(["ok"]);
    const dest = join(root, "with-checks");
    backupSqlite(dir, dest);
    expect(integrity(join(dest, "polvo.db"), true)).toEqual(["ok"]);
    const target = join(root, "restored", "db");
    restoreSqlite(dest, target);
    expect(integrity(join(target, "polvo.db"), true)).toEqual(["ok"]);
  });

  it("refuses a folder that exists and a directory with no database", async () => {
    mkdirSync(join(root, "taken"));
    const thrown = (fn: () => unknown): unknown => {
      try {
        fn();
      } catch (err) {
        return err;
      }
      return undefined;
    };
    expect(thrown(() => backupSqlite(dir, join(root, "x")))).toMatchObject({ code: "source_missing" });
    const s = openSqlite(dir);
    try {
      const err = thrown(() => backupSqlite(dir, join(root, "taken")));
      expect(err).toBeInstanceOf(SqliteBackupError);
      expect(err).toMatchObject({ code: "target_exists" });
      expect((err as Error).cause).toBeDefined();
    } finally {
      await s.close();
    }
  });
});

describe("restoreSqlite", () => {
  /** A backup of a directory with `rows` probe rows in the landlord and one space. */
  async function backupWith(rows: number): Promise<string> {
    const s = openSqlite(dir);
    const space = { id: "x", schemaName: schema };
    s.migrateSpace(schema);
    await s.adapter.onLandlord((db) => db.run(sql`CREATE TABLE probe (n INTEGER PRIMARY KEY)`));
    await s.adapter.onSpace(space, (db) => db.run(sql`CREATE TABLE probe (n INTEGER PRIMARY KEY)`));
    for (let n = 1; n <= rows; n++) {
      await s.adapter.onLandlord((db) => db.run(sql`INSERT INTO probe VALUES (${n})`));
      await s.adapter.onSpace(space, (db) => db.run(sql`INSERT INTO probe VALUES (${n})`));
    }
    await s.close();
    const dest = join(root, `backup-${rows}`);
    backupSqlite(dir, dest);
    return dest;
  }

  it("restores a backup taken during writes into a new directory that opens", async () => {
    const writer = await startWriter();
    const dest = join(root, "live");
    try {
      await new Promise((r) => setTimeout(r, 100));
      backupSqlite(dir, dest);
    } finally {
      await writer.stop();
    }
    const target = join(root, "elsewhere", "db");
    const r = restoreSqlite(dest, target);
    expect(r.previous).toBeUndefined();
    expect(mode(target)).toBe(0o700);
    expect(mode(join(target, "spaces"))).toBe(0o700);
    expect(mode(join(target, "polvo.db"))).toBe(0o600);
    const copied = probeRows(join(dest, "spaces", `${schema}.db`), true).n;
    expect(r.manifest.files).toHaveLength(2);
    const s = openSqlite(target);
    try {
      const space = { id: "x", schemaName: schema };
      const n = await s.adapter.onSpace(space, (db) =>
        db.one<{ c: number }>(sql`SELECT count(*) AS c FROM probe`),
      );
      expect(n!.c).toBe(copied);
    } finally {
      await s.close();
    }
  });

  it("moves the directory aside and puts the backup in its place", async () => {
    const dest = await backupWith(3);
    // The directory moves on after the backup: 3 more rows.
    const s = openSqlite(dir);
    for (let n = 4; n <= 6; n++) await s.adapter.onLandlord((db) => db.run(sql`INSERT INTO probe VALUES (${n})`));
    await s.close();
    const r = restoreSqlite(dest, dir, new Date("2026-11-25T10:20:30.456Z"));
    expect(r.previous).toBe(`${dir}.before-restore-20261125T102030Z`);
    expect(probeRows(join(r.previous!, "polvo.db"), false).n).toBe(6);
    expect(probeRows(join(dir, "polvo.db"), false).n).toBe(3);
    expect(mode(dir)).toBe(0o700);
    for (const f of ["polvo.db", `spaces/${schema}.db`]) expect(mode(join(dir, f))).toBe(0o600);
    expect(readdirSync(root).filter((f) => f.includes(".restore-"))).toEqual([]);
    await openSqlite(dir).close();
  });

  it("refuses while a polvo process has the directory open, and changes nothing", async () => {
    const dest = await backupWith(2);
    const s = openSqlite(dir);
    try {
      expect(() => restoreSqlite(dest, dir)).toThrow(DatabaseLockedError);
      expect(readdirSync(root).filter((f) => f.startsWith("db."))).toEqual([]);
    } finally {
      await s.close();
    }
  });

  it("reads the backup as untrusted: a path out, a link, a doubled file, a newer schema, a bad copy", async () => {
    const dest = await backupWith(1);
    const manifestPath = join(dest, SQLITE_BACKUP_MANIFEST);
    const original = readFileSync(manifestPath, "utf8");
    const m = JSON.parse(original) as SqliteBackupManifest;
    const edit = (files: unknown[]) =>
      writeFileSync(manifestPath, JSON.stringify({ ...m, files }));
    const refused = (code: string) => {
      let err: unknown;
      try {
        restoreSqlite(dest, join(root, "target"));
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(SqliteBackupError);
      expect(err).toMatchObject({ code });
      expect(existsSync(join(root, "target"))).toBe(false);
    };

    edit([...m.files, { file: "../evil.db", schemaVersion: 1, bytes: 1 }]);
    refused("manifest_invalid");
    edit([...m.files, m.files[0]]);
    refused("manifest_invalid");
    edit(m.files.slice(1));
    refused("manifest_invalid");
    edit([{ ...m.files[0]!, schemaVersion: 9999 }, m.files[1]]);
    refused("schema_newer");
    edit([{ ...m.files[0]!, schemaVersion: 0 }, m.files[1]]);
    refused("manifest_invalid");
    writeFileSync(manifestPath, "not json");
    refused("manifest_invalid");

    writeFileSync(manifestPath, original);
    const spaceFile = join(dest, "spaces", `${schema}.db`);
    rmSync(spaceFile);
    symlinkSync(join(dir, "polvo.db"), spaceFile);
    refused("manifest_invalid");
    rmSync(spaceFile);
    writeFileSync(spaceFile, Buffer.alloc(8192, 7));
    expect(() => restoreSqlite(dest, join(root, "target"))).toThrow();
    expect(existsSync(join(root, "target"))).toBe(false);
    expect(readdirSync(root).filter((f) => f.includes(".restore-"))).toEqual([]);
  });
});

describe("sqliteUserCount", () => {
  it("counts accounts while the directory is held, and is 0 with no database yet", async () => {
    expect(sqliteUserCount(dir)).toBe(0);
    const s = openSqlite(dir);
    try {
      expect(sqliteUserCount(dir)).toBe(0);
      for (const n of [1, 2])
        await s.adapter.onLandlord((db) =>
          db.run(sql`INSERT INTO "user" (id, name, email) VALUES (${`u${n}`}, ${"U"}, ${`u${n}@x.test`})`),
        );
      expect(sqliteUserCount(dir)).toBe(2);
    } finally {
      await s.close();
    }
  });
});
