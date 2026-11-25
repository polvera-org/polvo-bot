import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { DbError } from "../db-error.js";
import { SCHEMA_NAME_RE } from "../tenant.js";
import { LANDLORD_FILE, LOCK_FILE, regexp } from "./adapter.js";
import { acquireLock } from "./lockfile.js";
import {
  SQLITE_LANDLORD_MIGRATIONS,
  SQLITE_SPACE_MIGRATIONS,
  latestSqliteVersion,
  schemaVersion,
} from "./migrate.js";
import { loadVec } from "./vec.js";

/**
 * Backup and restore of a SQLite directory (`polvo db-backup` / `polvo db-restore`).
 *
 * A backup is a folder: `polvo.db`, `spaces/<schema_name>.db` and `manifest.json`. Each file is
 * an online, consistent copy of one database (`VACUUM INTO` through a read-only connection, so
 * the running server keeps writing), checked with `PRAGMA integrity_check`, in rollback-journal
 * mode so it is one self-contained file. The files are copied one after the other: each is
 * consistent in itself, not at one instant with the others (a space made during the backup may
 * be missing). Folders 0700, files 0600.
 *
 * A restore needs the server stopped (it takes the directory's lockfile): it checks every file
 * of the backup again into a new folder beside the directory, moves the directory aside to
 * `<dir>.before-restore-<time>` and the new folder into its place. Nothing is deleted.
 */

export const SQLITE_BACKUP_FORMAT = "polvo-sqlite-backup/1";
export const SQLITE_BACKUP_MANIFEST = "manifest.json";

export interface SqliteBackupFile {
  /** Relative to the backup folder: `polvo.db` or `spaces/<schema_name>.db`. */
  readonly file: string;
  /** Its `PRAGMA user_version`: the number of migrations applied. */
  readonly schemaVersion: number;
  readonly bytes: number;
}

export interface SqliteBackupManifest {
  readonly format: typeof SQLITE_BACKUP_FORMAT;
  /** ISO time the backup started. */
  readonly created: string;
  /** The landlord first, then each space file. */
  readonly files: readonly SqliteBackupFile[];
}

export interface SqliteRestoreResult {
  readonly manifest: SqliteBackupManifest;
  /** Where the directory as it was went (`<dir>.before-restore-<time>`); none when there was none. */
  readonly previous: string | undefined;
}

export type SqliteBackupErrorCode =
  /** The directory holds no `polvo.db`. */
  | "source_missing"
  /** The backup folder, or the restore's staging folder, already exists. */
  | "target_exists"
  /** SQLite could not copy a file. */
  | "copy_failed"
  /** A copy failed `PRAGMA integrity_check`. */
  | "integrity_failed"
  /** The backup's manifest or files are not what a backup writes. */
  | "manifest_invalid"
  /** A file of the backup has a schema newer than this polvo's. */
  | "schema_newer";

export class SqliteBackupError extends DbError<SqliteBackupErrorCode> {
  constructor(code: SqliteBackupErrorCode, message: string, options?: ErrorOptions) {
    super(code, message, options);
    this.name = "SqliteBackupError";
  }
}

const SPACE_FILE_RE = /^spaces\/(space_[0-9a-f]{32})\.db$/;
const isSpace = (rel: string): boolean => rel !== LANDLORD_FILE;
const MANIFEST_MAX_BYTES = 4 * 1024 * 1024;

/** Copies every database of `dir` into the new folder `dest` (its parent is made if missing). */
export function backupSqlite(dir: string, dest: string): SqliteBackupManifest {
  if (!existsSync(join(dir, LANDLORD_FILE)))
    throw new SqliteBackupError("source_missing", `${dir} holds no SQLite database (${LANDLORD_FILE})`);
  const created = new Date().toISOString();
  mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
  newFolder(dest);
  newFolder(join(dest, "spaces"));
  const files = [LANDLORD_FILE, ...spaceFiles(join(dir, "spaces")).map((f) => `spaces/${f}`)].map(
    (rel) => copy(join(dir, rel), join(dest, rel), rel),
  );
  const manifest: SqliteBackupManifest = { format: SQLITE_BACKUP_FORMAT, created, files };
  writeFileSync(join(dest, SQLITE_BACKUP_MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`, {
    mode: 0o600,
    flag: "wx",
  });
  return manifest;
}

/**
 * Puts the backup in `src` in place of the directory `dir`. Throws `DatabaseLockedError` while a
 * polvo process has `dir` open; any failure before the swap leaves `dir` as it was.
 */
export function restoreSqlite(src: string, dir: string, now: Date = new Date()): SqliteRestoreResult {
  const manifest = readManifest(src);
  const latest = {
    landlord: latestSqliteVersion(SQLITE_LANDLORD_MIGRATIONS),
    space: latestSqliteVersion(SQLITE_SPACE_MIGRATIONS),
  };
  for (const f of manifest.files) {
    const known = isSpace(f.file) ? latest.space : latest.landlord;
    if (f.schemaVersion > known)
      throw new SqliteBackupError(
        "schema_newer",
        `${f.file} in the backup is at schema version ${f.schemaVersion}, newer than this polvo's ${known}: upgrade polvo first`,
      );
  }
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const staged = `${dir}.restore-${stamp}`;
  const previous = existsSync(dir) ? `${dir}.before-restore-${stamp}` : undefined;
  // Proves no polvo process uses the directory, and keeps one from opening it until the swap.
  const unlock = previous ? acquireLock(join(dir, LOCK_FILE)) : undefined;
  try {
    mkdirSync(dirname(dir), { recursive: true, mode: 0o700 });
    newFolder(staged);
    try {
      newFolder(join(staged, "spaces"));
      for (const f of manifest.files) {
        const target = join(staged, f.file);
        copyFileSync(join(src, f.file), target, constants.COPYFILE_EXCL);
        chmodSync(target, 0o600);
        const version = check(target, f.file);
        if (version !== f.schemaVersion)
          throw new SqliteBackupError(
            "manifest_invalid",
            `${f.file} is at schema version ${version}, but the manifest says ${f.schemaVersion}`,
          );
      }
      if (previous) renameSync(dir, previous);
      try {
        renameSync(staged, dir);
      } catch (err) {
        if (previous) renameSync(previous, dir);
        throw err;
      }
    } catch (err) {
      // Only the staging folder this call made; `dir` is as it was.
      rmSync(staged, { recursive: true, force: true });
      throw err;
    }
  } finally {
    unlock?.();
  }
  return { manifest, previous };
}

/**
 * How many accounts the directory's landlord holds, read without its lockfile (a read-only
 * connection, while the server runs): what `polvo restore` asks before it replaces an install.
 * No database yet, or one not migrated yet, holds none.
 */
export function sqliteUserCount(dir: string): number {
  const path = join(dir, LANDLORD_FILE);
  if (!existsSync(path)) return 0;
  const conn = open(path, false, true);
  try {
    const table = conn
      .prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'user'")
      .get();
    if (!table) return 0;
    const row = conn.prepare('SELECT count(*) AS n FROM "user"').get() as { n: number };
    return Number(row.n);
  } finally {
    conn.close();
  }
}

/** Makes `path` (its parent must exist), 0700; an existing one is refused. */
function newFolder(path: string): void {
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST")
      throw new SqliteBackupError("target_exists", `${path} already exists`, { cause: err });
    throw err;
  }
  chmodSync(path, 0o700);
}

/** The space files of `folder`, by name: never `-wal`, `-shm` or anything else. */
function spaceFiles(folder: string): string[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((f) => f.endsWith(".db") && SCHEMA_NAME_RE.test(f.slice(0, -3)))
    .sort();
}

/**
 * A connection to one file, with what its schema needs: `regexp` for the CHECKs (VACUUM INTO and
 * integrity_check evaluate them) and, for a space file, sqlite-vec for its `vec0` table.
 */
function open(path: string, space: boolean, readOnly: boolean): DatabaseSync {
  const conn = new DatabaseSync(path, { readOnly, allowExtension: space, timeout: 5000 });
  try {
    conn.function("regexp", { deterministic: true }, regexp);
    if (space) loadVec(conn);
  } catch (err) {
    conn.close();
    throw err;
  }
  return conn;
}

/** One online copy: `VACUUM INTO` a new 0600 file, then checked. */
function copy(src: string, target: string, rel: string): SqliteBackupFile {
  // VACUUM INTO writes into a missing or empty file: made here first, so it is 0600 from the start.
  closeSync(openSync(target, "wx", 0o600));
  const conn = open(src, isSpace(rel), true);
  try {
    conn.prepare("VACUUM INTO ?").run(target);
  } catch (err) {
    throw new SqliteBackupError("copy_failed", `copying ${rel} failed`, { cause: err });
  } finally {
    conn.close();
  }
  chmodSync(target, 0o600);
  return { file: rel, schemaVersion: check(target, rel), bytes: statSync(target).size };
}

/**
 * `PRAGMA integrity_check` on a copy, which is also put in rollback-journal mode (a copy of a WAL
 * database is in WAL mode too), so it is one file with no `-wal` or `-shm`. Returns its version.
 */
function check(path: string, rel: string): number {
  const conn = open(path, isSpace(rel), false);
  try {
    conn.exec("PRAGMA journal_mode = DELETE");
    const rows = conn.prepare("PRAGMA integrity_check").all() as { integrity_check: string }[];
    const bad = rows.map((r) => r.integrity_check).filter((r) => r !== "ok");
    if (bad.length > 0)
      throw new SqliteBackupError(
        "integrity_failed",
        `${rel} failed its integrity check: ${bad.slice(0, 3).join("; ")}`,
      );
    return schemaVersion(conn);
  } finally {
    conn.close();
  }
}

const invalid = (message: string, cause?: unknown): SqliteBackupError =>
  new SqliteBackupError("manifest_invalid", message, cause === undefined ? undefined : { cause });

/** True when `path` is a plain file: not a link, a folder or a device. */
function plainFile(path: string): boolean {
  try {
    return lstatSync(path).isFile();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw err;
  }
}

/**
 * The backup's manifest, read as untrusted input: the format, exactly one landlord, space files
 * by schema name only (no path can leave the folder), each once and each a plain file in `src`.
 */
function readManifest(src: string): SqliteBackupManifest {
  const path = join(src, SQLITE_BACKUP_MANIFEST);
  if (!plainFile(path)) throw invalid(`${src} has no plain ${SQLITE_BACKUP_MANIFEST}: not a polvo SQLite backup`);
  if (statSync(path).size > MANIFEST_MAX_BYTES) throw invalid(`${path} is too large for a manifest`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw invalid(`${path} is not JSON`, err);
  }
  const m = raw as { format?: unknown; created?: unknown; files?: unknown } | null;
  if (m?.format !== SQLITE_BACKUP_FORMAT) throw invalid(`${path} is not a ${SQLITE_BACKUP_FORMAT} manifest`);
  if (typeof m.created !== "string") throw invalid(`${path} has no created time`);
  if (!Array.isArray(m.files)) throw invalid(`${path} lists no files`);
  const seen = new Set<string>();
  const files = m.files.map((entry: unknown): SqliteBackupFile => {
    const f = entry as { file?: unknown; schemaVersion?: unknown; bytes?: unknown } | null;
    if (typeof f?.file !== "string" || !(f.file === LANDLORD_FILE || SPACE_FILE_RE.test(f.file)))
      throw invalid(`${path} lists a file that no backup has`);
    if (seen.has(f.file)) throw invalid(`${path} lists ${f.file} twice`);
    seen.add(f.file);
    if (!Number.isSafeInteger(f.schemaVersion) || (f.schemaVersion as number) < 0)
      throw invalid(`${path}: ${f.file} has no schema version`);
    if (!Number.isSafeInteger(f.bytes) || (f.bytes as number) < 0)
      throw invalid(`${path}: ${f.file} has no size`);
    if (!plainFile(join(src, f.file))) throw invalid(`${src} has no plain ${f.file}`);
    return { file: f.file, schemaVersion: f.schemaVersion as number, bytes: f.bytes as number };
  });
  if (!seen.has(LANDLORD_FILE)) throw invalid(`${path} lists no ${LANDLORD_FILE}`);
  return { format: SQLITE_BACKUP_FORMAT, created: m.created, files };
}
