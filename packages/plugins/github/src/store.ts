// The plugin's tables (contract G7), through the space's own schema. A handle is held only for a
// short block of statements, never across a network call. Tests use the same store over a real
// Postgres (TEST_DATABASE_URL).
import { withSpaceDb, withSpaceTx, type TenantDb } from "@polvo/db";
import { type GhRun } from "@polvo/db/github";
import type { SpaceRef } from "@polvo/kernel";
import {
  githubRunSchema,
  type GithubRunDto,
  type GithubRunReason,
  type GithubRunState,
} from "@polvo/shared";

export interface Store {
  run<T>(space: SpaceRef, fn: (db: TenantDb) => Promise<T>): Promise<T>;
  tx<T>(space: SpaceRef, fn: (db: TenantDb) => Promise<T>): Promise<T>;
}

const tenant = (space: SpaceRef) => ({ spaceId: space.id, schemaName: space.schemaName });

export const spaceStore: Store = {
  run: (space, fn) => withSpaceDb(tenant(space), (db) => fn(db)),
  tx: (space, fn) => withSpaceTx(tenant(space), (db) => fn(db)),
};

/** Parts of a date in a time zone. */
function zoned(at: Date, timezone: string): { y: number; m: number; d: number; offsetMs: number } {
  const f = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  const y = Number(p.year);
  const m = Number(p.month);
  const d = Number(p.day);
  const wall = Date.UTC(y, m - 1, d, Number(p.hour), Number(p.minute), Number(p.second));
  return { y, m, d, offsetMs: wall - Math.floor(at.getTime() / 1000) * 1000 };
}

/** `YYYY-MM-DD` in the space's time zone: the key of the daily counters. */
export function dayOf(at: Date, timezone: string): string {
  const z = zoned(at, safeZone(timezone));
  return `${z.y}-${String(z.m).padStart(2, "0")}-${String(z.d).padStart(2, "0")}`;
}

/** The next local midnight, when the counters start again. */
export function nextMidnight(at: Date, timezone: string): Date {
  const z = zoned(at, safeZone(timezone));
  return new Date(Date.UTC(z.y, z.m - 1, z.d + 1) - z.offsetMs);
}

function safeZone(tz: string): string {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return tz;
  } catch {
    return "UTC"; // an unknown zone counts in UTC rather than failing the gate
  }
}

// ── the ledger row as the screen sees it ─────────────────────────────────────

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidOrNull = (v: string | null) => (v && UUID_RE.test(v) ? v : null);
const urlOrNull = (v: string | null) => {
  if (!v) return null;
  try {
    new URL(v);
    return v;
  } catch {
    return null; // a stored value that is not a URL is not linked
  }
};

export function runDto(r: GhRun): GithubRunDto {
  const findings = { minor: r.minor, needsHuman: r.needsHuman };
  const dto: GithubRunDto = {
    id: r.id,
    repo: r.fullName,
    prNumber: r.prNumber,
    prTitle: r.prTitle,
    prUrl: r.prUrl,
    headSha: r.headSha,
    fromFork: r.fromFork,
    kind: r.kind as GithubRunDto["kind"],
    state: r.state as GithubRunState,
    reason: (r.reason as GithubRunReason | null) ?? null,
    message: r.message,
    source: r.source === "tool" ? "tool" : "automation",
    harness: r.harness === "cursor" ? "cursor" : "claude",
    findings,
    links: {
      review: urlOrNull(r.reviewUrl),
      fixPr: urlOrNull(r.fixPrUrl),
      sessionId: uuidOrNull(r.sessionId),
      approvalId: uuidOrNull(r.approvalId),
      automationId: uuidOrNull(r.automationId),
      automationRunId: uuidOrNull(r.automationRunId),
    },
    reviewRunId: r.reviewRunId,
    fixBranch: r.fixBranch,
    costUsd: r.costUsd,
    createdAt: r.createdAt.toISOString(),
    startedAt: iso(r.startedAt),
    finishedAt: iso(r.finishedAt),
  };
  // The schema is the contract: a row that does not fit it is a bug, not something to show.
  return githubRunSchema.parse(dto);
}

export const encodeCursor = (r: GhRun) => `${r.createdAt.toISOString()}|${r.id}`;
export function decodeCursor(c: string | undefined): { at: Date; id: string } | undefined {
  if (!c) return undefined;
  const [at, id] = c.split("|");
  const d = new Date(at ?? "");
  return Number.isNaN(d.getTime()) || !id || !UUID_RE.test(id) ? undefined : { at: d, id };
}
