// The API's private, two-file log. Pino writes complete, already-redacted JSON lines.
import {
  appendFileSync,
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  ftruncateSync,
} from "node:fs";
import { join } from "node:path";

import type { Redactor } from "@polvo/kernel";
import pino from "pino";
import type { DestinationStream, Level } from "pino";

const MAX_BYTES = 5 * 1024 * 1024;
const FIELD_LENGTH = 1000;
const QUERY_BYTES = 60 * 1024;
const GLOBAL_API_PATH = /^\/api\/(?:(?:health|version|setup|spaces)$|(?:instance|auth)(?:\/|$))/;
const ENTITY_KEYS = new Set([
  "runId",
  "sessionId",
  "threadId",
  "agentId",
  "automationId",
  "automationRunId",
  "workspaceId",
  "approvalId",
  "callId",
  "childId",
  "proposalId",
  "credentialId",
]);

interface LogEntry extends Record<string, unknown> {
  time: number;
  level: number;
}

export interface LogQuery {
  spaceId: string;
  spaceSlug: string;
  redactor: Redactor;
  since?: number;
  until?: number;
  minLevel?: Level | number;
  query?: string;
  area?: string;
  limit?: number;
}

export interface LogStore {
  stream: DestinationStream;
  query(opts: LogQuery): {
    entries: LogEntry[];
    totalMatched: number;
    truncated: boolean;
    oldestAvailable: number | null;
  };
  flush(): void;
  close(): void;
}

export function privateOpsDir(dataDir: string): string {
  const dir = join(dataDir, "ops");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!lstatSync(dir).isDirectory())
    throw new Error("The diagnostics directory must be a directory.");
  chmodSync(dir, 0o700);
  return dir;
}

export function readJsonLines(file: string, maxBytes?: number): unknown[] {
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  try {
    if (!fstatSync(fd).isFile()) throw new Error("A diagnostics file must be a regular file.");
    if (maxBytes !== undefined && fstatSync(fd).size > maxBytes) return [];
    const text = readFileSync(fd, "utf8");
    const lines = text.split("\n");
    lines.pop(); // A crash can leave an incomplete last line.
    return lines.flatMap((line) => {
      try {
        return [JSON.parse(line) as unknown];
      } catch {
        // ignore: skip a malformed record without losing its neighbors
        return [];
      }
    });
  } finally {
    closeSync(fd);
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function entryOf(value: unknown): LogEntry | undefined {
  const row = record(value);
  return row &&
    typeof row.time === "number" &&
    Number.isFinite(row.time) &&
    typeof row.level === "number" &&
    Number.isFinite(row.level)
    ? { ...row, time: row.time, level: row.level }
    : undefined;
}

function hasEntity(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasEntity);
  return Object.entries(record(value) ?? {}).some(
    ([key, child]) => ENTITY_KEYS.has(key) || hasEntity(child),
  );
}

export function logLineVisibleToSpace(
  entry: Record<string, unknown>,
  { spaceId, spaceSlug }: Pick<LogQuery, "spaceId" | "spaceSlug">,
): boolean {
  if (typeof entry.spaceId === "string" && entry.spaceId) return entry.spaceId === spaceId;
  if (typeof entry.space === "string" && entry.space) return entry.space === spaceSlug;
  if (Object.hasOwn(entry, "spaceId") || Object.hasOwn(entry, "space")) return false;
  if (hasEntity(entry)) return false;
  const url = record(entry.req)?.url;
  if (typeof url !== "string") return true;
  // Parse as the guard does, and reject ambiguous duplicate selectors.
  const parsed = URL.parse(url, "http://localhost");
  if (!parsed) return false;
  const spaces = parsed.searchParams.getAll("space");
  if (spaces.length) return spaces.every((id) => id === spaceId);
  return !parsed.pathname.startsWith("/api/") || GLOBAL_API_PATH.test(parsed.pathname);
}

function clipFields(value: unknown): unknown {
  if (typeof value === "string") return value.slice(0, FIELD_LENGTH);
  if (Array.isArray(value)) return value.map(clipFields);
  const row = record(value);
  return row
    ? Object.fromEntries(
        Object.entries(row).map(([key, child]) => [key.slice(0, FIELD_LENGTH), clipFields(child)]),
      )
    : value;
}

function queryFiles(
  files: string[],
  maxBytes: number,
  opts: LogQuery,
): ReturnType<LogStore["query"]> {
  const limit = Number.isFinite(opts.limit)
    ? Math.max(1, Math.min(200, Math.floor(opts.limit!)))
    : 50;
  const minLevel =
    typeof opts.minLevel === "string" ? pino.levels.values[opts.minLevel] : opts.minLevel;
  const needle = opts.query?.toLowerCase();
  const kept: { entry: LogEntry; bytes: number }[] = [];
  let keptBytes = 0;
  let clippedEntry = false;
  let totalMatched = 0;
  let oldestAvailable: number | null = null;
  for (const file of files) {
    for (const value of readJsonLines(file, maxBytes)) {
      const entry = entryOf(value);
      if (!entry || !logLineVisibleToSpace(entry, opts)) continue;
      oldestAvailable ??= entry.time;
      if (opts.since !== undefined && entry.time < opts.since) continue;
      if (opts.until !== undefined && entry.time > opts.until) continue;
      if (minLevel !== undefined && entry.level < minLevel) continue;
      if (opts.area !== undefined && entry.area !== opts.area) continue;
      const redacted = opts.redactor.redactJson(entry);
      if (needle && !JSON.stringify(redacted).toLowerCase().includes(needle)) continue;
      const clipped = entryOf(clipFields(redacted));
      if (!clipped) continue;
      totalMatched++;
      let shown = clipped;
      let bytes = Buffer.byteLength(JSON.stringify(shown)) + 1;
      if (bytes > QUERY_BYTES) {
        const { time, level, msg, area } = clipped;
        shown = {
          time,
          level,
          msg: typeof msg === "string" ? msg : undefined,
          area: typeof area === "string" ? area : undefined,
        };
        bytes = Buffer.byteLength(JSON.stringify(shown)) + 1;
        clippedEntry = true;
      }
      kept.push({ entry: shown, bytes });
      keptBytes += bytes;
      while (kept.length > limit || keptBytes > QUERY_BYTES) keptBytes -= kept.shift()!.bytes;
    }
  }
  return {
    entries: kept.map(({ entry }) => entry),
    totalMatched,
    truncated: clippedEntry || totalMatched > kept.length,
    oldestAvailable,
  };
}

function openLog(file: string): number {
  const fd = openSync(
    file,
    constants.O_RDWR | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    if (!fstatSync(fd).isFile()) throw new Error("A diagnostics file must be a regular file.");
    fchmodSync(fd, 0o600);
    return fd;
  } catch (err) {
    closeSync(fd);
    throw err;
  }
}

export function createLogStore(dataDir: string, { maxBytes = MAX_BYTES } = {}): LogStore {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1)
    throw new RangeError("Invalid log size limit.");
  const dir = privateOpsDir(dataDir);
  const active = join(dir, "server.log.jsonl");
  const backup = join(dir, "server.log.1.jsonl");
  const openActive = () => {
    const opened = openLog(active);
    try {
      // A crash or a failed write can leave a partial line.
      if (fstatSync(opened).size > maxBytes) ftruncateSync(opened, 0);
      const bytes = readFileSync(opened);
      if (bytes.length && bytes.at(-1) !== 10) ftruncateSync(opened, bytes.lastIndexOf(10) + 1);
      return opened;
    } catch (err) {
      closeSync(opened);
      throw err;
    }
  };
  let fd: number | null = openActive();
  let closed = false;
  const takeFd = () => {
    const current = fd;
    fd = null;
    return current;
  };
  return {
    stream: {
      write(line) {
        const bytes = Buffer.byteLength(line);
        if (closed || bytes > maxBytes) return;
        try {
          fd ??= openActive();
          if (fstatSync(fd).size + bytes > maxBytes) {
            renameSync(active, backup);
            closeSync(takeFd()!);
            fd = openActive();
          }
          appendFileSync(fd, line);
        } catch {
          // ignore: the primary stream already got the line. Retry opening on the next write.
          const failed = takeFd();
          if (failed !== null) {
            try {
              closeSync(failed);
            } catch {
              // ignore: the descriptor is no longer used by the store
            }
          }
        }
      },
    },
    query: (opts) => queryFiles([backup, active], maxBytes, opts),
    flush() {
      if (fd !== null) fsyncSync(fd);
    },
    close() {
      closed = true;
      const closing = takeFd();
      if (closing === null) return;
      try {
        fsyncSync(closing);
      } finally {
        closeSync(closing);
      }
    },
  };
}
