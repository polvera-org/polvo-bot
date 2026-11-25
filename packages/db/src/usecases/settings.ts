/**
 * Settings export and import (`polvo export-settings` / `polvo import-settings`): an instance's
 * settings as one portable JSON bundle, written from either backend and read into either. What
 * moves is configuration, not history: users and their sign-in, the spaces list, and per space
 * its settings, agents, skills, credentials, workspaces, automations, plugins and permission rules.
 * Conversations, runs, research corpora, sessions and audit logs stay behind.
 *
 * Every table of both schemas is classified in {@link SETTINGS_TABLES}, as exported or excluded
 * with a reason. A table that is neither fails the export (and test/settings.test.ts), so a new
 * table is never dropped without someone deciding it.
 *
 * Values are portable: timestamps as ISO-8601 UTC with milliseconds, JSON and arrays as JSON text,
 * bytes (credential ciphertext) as `{ "$base64": "…" }`, booleans as 0/1, numbers and text as JSON. Each side
 * converts from and to its own column types, read from the database itself. Ids are kept, so every
 * reference holds; credential ciphertext is kept as it is, so the importing instance needs the
 * same `CREDENTIALS_MASTER_KEY` (the key is bound to the space and credential ids, which move too).
 */
import { inLandlordTx, inSpaceTx, onLandlord, onSpace } from "../scope.js";
import type { Db, SpaceRef } from "../db.js";
import { createSpaceStorage, purgeInstance } from "../repos/landlord.js";
import { sql } from "../sql.js";
import { schemaNameForSpace } from "../tenant.js";

export const SETTINGS_FORMAT = "polvo-settings";
export const SETTINGS_VERSION = 1;

/**
 * Every table, classified. `exported` lists are in insert order (a row's references come first).
 * `reset`: columns that are a cache of the source instance and import as null.
 */
export const SETTINGS_TABLES = {
  landlord: {
    exported: [
      "user",
      "account", // BetterAuth sign-in rows, password hashes included: login keeps working
      "spaces",
      "space_members",
      "bootstrap", // who claimed the instance at first run
      "push_prefs",
      "push_subscriptions", // valid while the VAPID keys stay the same
    ],
    excluded: {
      session: "sign-in sessions: everyone signs in again",
      verification: "short-lived BetterAuth tokens",
      invitations: "pending invitations expire; send them again",
    },
  },
  space: {
    exported: [
      "credentials",
      "workspaces",
      "agents",
      "skills",
      "agent_credentials",
      "agent_skills",
      "agent_workspaces",
      "delegation_edges",
      "permission_rules",
      "space_settings",
      "automations", // definitions, triggers and schedules; not their runs
      "plugin_state", // plugin installs, config and data
      "gh_repos", // watched repositories (poll cache reset)
      "rs_mkt_watchlist", // the research plugin's market watchlist
    ],
    excluded: {
      threads: "conversation",
      sessions: "conversation",
      messages: "conversation",
      session_workspaces: "conversation (sandbox state)",
      session_work: "conversation (work in progress)",
      channel_bindings: "conversation routing; a channel binds again on its next message",
      channel_inbound: "inbound message de-duplication",
      children: "orchestration history",
      runs: "run history",
      run_events: "run transcripts",
      run_egress: "run history",
      transcript_seq: "run transcript counter (SQLite)",
      approvals: "run history",
      spend: "run history",
      automation_runs: "run history",
      automation_node_runs: "run history",
      audit_log: "audit history",
      pages: "published pages (content, not settings)",
      page_deployments: "published pages (content, not settings)",
      pr_proposals: "work history",
      review_items: "work history",
      gh_identity: "cache: read again from the GitHub token",
      gh_prs: "GitHub state, polled again",
      gh_checks: "GitHub state, polled again",
      gh_runs: "GitHub loop history",
      gh_questions: "GitHub loop history",
      gh_daily: "GitHub loop counters",
      rs_sources: "research corpus (sources refresh from the plugin config)",
      rs_runs: "research corpus",
      rs_run_sources: "research corpus",
      rs_items: "research corpus",
      rs_item_texts: "research corpus",
      rs_item_metrics: "research corpus",
      rs_embeddings: "research embeddings",
      rs_clusters: "research corpus",
      rs_signals: "research corpus",
      rs_stories: "research corpus",
      rs_story_items: "research corpus",
      rs_story_sources: "research corpus",
      rs_story_tickers: "research corpus",
      rs_dossiers: "research corpus",
      rs_dossier_days: "research corpus",
      rs_source_stats: "research corpus",
      rs_mkt_quotes: "market cache",
      rs_mkt_series: "market cache",
      rs_mkt_headlines: "market cache",
    },
  },
  reset: {
    gh_repos: [
      "etag",
      "last_poll_at",
      "last_poll_outcome",
      "last_poll_message",
      "last_poll_open_prs",
      "next_poll_at",
    ],
  } as Record<string, readonly string[]>,
} as const;

/** Bookkeeping no export reads: migration history, SQLite's own tables, sqlite-vec's tables. */
const INTERNAL_TABLE = /^(__drizzle_migrations|sqlite_\w+|rs_\w+_vec(_\w+)?)$/;

export type Scope = "landlord" | "space";

export type PortableValue = null | string | number | boolean | { $base64: string };
export type PortableRow = Record<string, PortableValue>;

export interface SettingsBundle {
  format: typeof SETTINGS_FORMAT;
  version: typeof SETTINGS_VERSION;
  exportedAt: string;
  /** The backend it was written from, for the reader; import does not depend on it. */
  source: "pg" | "sqlite";
  landlord: Record<string, PortableRow[]>;
  spaces: { id: string; schemaName: string; tables: Record<string, PortableRow[]> }[];
}

export type SettingsErrorCode =
  | "unclassified_table"
  | "unsupported_column"
  | "bundle_invalid"
  | "bundle_incompatible"
  | "target_not_empty"
  | "credentials_key_mismatch"
  | "import_failed";

/** A settings export or import that cannot go on; `code` says why, `cause` keeps the driver's error. */
export class SettingsTransferError extends Error {
  readonly code: SettingsErrorCode;
  constructor(code: SettingsErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "SettingsTransferError";
    this.code = code;
  }
}

// ── The schema as the database describes it ──────────────────────────────────────────────────

/** table → column → declared type (Postgres `udt_name`, SQLite declared type). */
type Columns = Map<string, Map<string, string>>;

async function describe(db: Db, schema: string): Promise<Columns> {
  const rows =
    db.kind === "pg"
      ? await db.all<{ t: string; col: string; type: string }>(sql`
          SELECT c.table_name AS t, c.column_name AS col, c.udt_name AS type
            FROM information_schema.columns c
            JOIN information_schema.tables USING (table_schema, table_name)
           WHERE c.table_schema = ${schema} AND table_type = 'BASE TABLE'
           ORDER BY c.table_name, c.ordinal_position`)
      : await db.all<{ t: string; col: string; type: string }>(sql`
          SELECT m.name AS t, p.name AS col, p.type AS type
            FROM sqlite_master m, pragma_table_info(m.name) p
           WHERE m.type = 'table'
           ORDER BY m.name, p.cid`);
  const out: Columns = new Map();
  for (const r of rows) {
    if (INTERNAL_TABLE.test(r.t)) continue;
    let cols = out.get(r.t);
    if (!cols) out.set(r.t, (cols = new Map<string, string>()));
    cols.set(r.col, r.type);
  }
  return out;
}

/** The tables of the landlord (`schema` "public" on Postgres) or of the space `db` is bound to. */
export async function schemaTables(db: Db, schema: string): Promise<string[]> {
  return [...(await describe(db, schema)).keys()].sort();
}

/** Tables of one scope the classification does not name; listed so the export can refuse. */
export function unclassifiedTables(scope: Scope, tables: Iterable<string>): string[] {
  const c = SETTINGS_TABLES[scope];
  const known = new Set<string>([...c.exported, ...Object.keys(c.excluded)]);
  return [...tables].filter((t) => !known.has(t)).sort();
}

function requireClassified(scope: Scope, cols: Columns): void {
  const unknown = unclassifiedTables(scope, cols.keys());
  if (unknown.length > 0)
    throw new SettingsTransferError(
      "unclassified_table",
      `The ${scope} schema has tables the settings export does not classify: ${unknown.join(", ")}. ` +
        "Add each to SETTINGS_TABLES in packages/db/src/usecases/settings.ts, as exported or excluded.",
    );
}

/** The tables of a scope, as `describe` read them; names the scope when one is missing. */
async function scopeColumns(db: Db, scope: Scope, schema: string): Promise<Columns> {
  const cols = await describe(db, schema);
  requireClassified(scope, cols);
  return cols;
}

/** Postgres types a settings table may use; any other fails rather than export a guess. */
const PG_TYPES = new Set([
  "text",
  "varchar",
  "uuid",
  "bool",
  "int2",
  "int4",
  "int8",
  "float4",
  "float8",
  "numeric",
  "timestamptz",
  "json",
  "jsonb",
  "_text",
  "bytea",
]);

// ── Values ───────────────────────────────────────────────────────────────────────────────────

function toPortable(v: unknown, type: string, db: Db, where: string): PortableValue {
  if (v === null || v === undefined) return null;
  if (v instanceof Uint8Array) return { $base64: Buffer.from(v).toString("base64") };
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "bigint") return Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
  if (db.kind === "pg") {
    if (!PG_TYPES.has(type))
      throw new SettingsTransferError(
        "unsupported_column",
        `${where} has the Postgres type ${type}, which settings export does not handle`,
      );
    // SQLite keeps booleans as 0/1 and cannot tell them from integers: Postgres writes the same.
    if (type === "bool") return v === true ? 1 : 0;
    if (type === "json" || type === "jsonb" || type.startsWith("_")) return JSON.stringify(v);
    if (/^(int|float|numeric)/.test(type) && typeof v === "string") return Number(v);
  }
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return v;
  throw new SettingsTransferError(
    "unsupported_column",
    `${where} holds a ${typeof v}, which settings export does not handle`,
  );
}

function fromPortable(v: PortableValue, type: string, db: Db): unknown {
  if (v === null) return null;
  if (typeof v === "object") return Buffer.from(v.$base64, "base64");
  if (db.kind === "sqlite") return typeof v === "boolean" ? (v ? 1 : 0) : v;
  if (type === "bool") return v === true || v === 1;
  if (type.startsWith("_")) return typeof v === "string" ? (JSON.parse(v) as unknown) : v;
  return v;
}

// ── Export ───────────────────────────────────────────────────────────────────────────────────

async function readScope(
  db: Db,
  scope: Scope,
  schema: string,
): Promise<Record<string, PortableRow[]>> {
  const cols = await scopeColumns(db, scope, schema);
  const out: Record<string, PortableRow[]> = {};
  for (const table of SETTINGS_TABLES[scope].exported) {
    const types = cols.get(table);
    if (!types) throw new SettingsTransferError("bundle_incompatible", `${scope} table ${table} is missing`);
    const reset = new Set(SETTINGS_TABLES.reset[table] ?? []);
    const rows = await db.all(sql`SELECT * FROM ${sql.id(table)}`);
    out[table] = rows.map((r) => {
      const row: PortableRow = {};
      for (const [col, type] of types)
        row[col] = reset.has(col) ? null : toPortable(r[col], type, db, `${table}.${col}`);
      return row;
    });
  }
  return out;
}

/**
 * The instance's settings as a bundle: the landlord's exported tables, then each space's. Reads
 * each database in one connection; run it with the server stopped for a consistent copy.
 */
export async function exportSettings(): Promise<SettingsBundle> {
  const { source, landlord } = await onLandlord(async (db) => ({
    source: db.kind,
    landlord: await readScope(db, "landlord", "public"),
  }));
  const spaces: SettingsBundle["spaces"] = [];
  for (const s of landlord.spaces ?? []) {
    if (typeof s.id !== "string" || typeof s.schema_name !== "string")
      throw new SettingsTransferError("unsupported_column", "spaces.id and schema_name must be text");
    const ref: SpaceRef = { id: s.id, schemaName: s.schema_name };
    const tables = await onSpace(ref, (db) => readScope(db, "space", ref.schemaName));
    spaces.push({ id: ref.id, schemaName: ref.schemaName, tables });
  }
  return {
    format: SETTINGS_FORMAT,
    version: SETTINGS_VERSION,
    exportedAt: new Date().toISOString(),
    source,
    landlord,
    spaces,
  };
}

// ── Import ───────────────────────────────────────────────────────────────────────────────────

/** One credential's sealed secret, for the caller to try its key on before anything is written. */
export interface CredentialSample {
  spaceId: string;
  credentialId: string;
  ciphertext: Buffer;
  iv: Buffer;
  authTag: Buffer;
  keyVersion: number;
}

export interface ImportSettingsOptions {
  /**
   * Called with one credential of the bundle (when it has any) before the import writes: throw if
   * this instance's key cannot open it. The database package knows no keys; the host does.
   */
  verifyCredential?: (sample: CredentialSample) => void;
}

export interface ImportSettingsSummary {
  users: number;
  spaces: number;
  /** Rows written per table, landlord and spaces together. */
  rows: Record<string, number>;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function invalid(message: string): never {
  throw new SettingsTransferError("bundle_invalid", `Not a polvo settings bundle: ${message}`);
}

function checkTables(v: unknown, where: string): Record<string, PortableRow[]> {
  if (!isRecord(v)) invalid(`${where} is not an object`);
  for (const [table, rows] of Object.entries(v))
    if (!Array.isArray(rows) || !rows.every(isRecord)) invalid(`${where}.${table} is not a list of rows`);
  return v as Record<string, PortableRow[]>;
}

/** The bundle's shape, checked before anything is written. */
export function parseSettingsBundle(v: unknown): SettingsBundle {
  if (!isRecord(v) || v.format !== SETTINGS_FORMAT) invalid(`format is not "${SETTINGS_FORMAT}"`);
  if (v.version !== SETTINGS_VERSION)
    throw new SettingsTransferError(
      "bundle_incompatible",
      `The bundle is version ${String(v.version)}; this polvo reads version ${SETTINGS_VERSION}.`,
    );
  const landlord = checkTables(v.landlord, "landlord");
  if (!Array.isArray(v.spaces)) invalid("spaces is not a list");
  const spaces = v.spaces.map((s: unknown, i) => {
    if (!isRecord(s) || typeof s.id !== "string" || typeof s.schemaName !== "string")
      invalid(`spaces[${i}] has no id and schemaName`);
    if (schemaNameForSpace(s.id) !== s.schemaName)
      invalid(`spaces[${i}]: schema ${s.schemaName} is not the one of space ${s.id}`);
    return { id: s.id, schemaName: s.schemaName, tables: checkTables(s.tables, `spaces[${i}].tables`) };
  });
  const listed = new Set((landlord.spaces ?? []).map((r) => r.id));
  if (spaces.length !== listed.size || !spaces.every((s) => listed.has(s.id)))
    invalid("spaces do not match the landlord's spaces table");
  return { ...(v as unknown as SettingsBundle), landlord, spaces };
}

function bytesOf(v: PortableValue | undefined, what: string): Buffer {
  if (typeof v !== "object" || v === null) invalid(`a credential's ${what} is not bytes`);
  return Buffer.from(v.$base64, "base64");
}

function credentialSample(b: SettingsBundle): CredentialSample | undefined {
  for (const s of b.spaces) {
    const c = s.tables.credentials?.[0];
    if (c) {
      if (typeof c.id !== "string") invalid("a credential has no id");
      return {
        spaceId: s.id,
        credentialId: c.id,
        ciphertext: bytesOf(c.ciphertext, "ciphertext"),
        iv: bytesOf(c.iv, "iv"),
        authTag: bytesOf(c.auth_tag, "auth_tag"),
        keyVersion: Number(c.key_version),
      };
    }
  }
  return undefined;
}

/** Inserts a scope's rows (tables in `exported` order) with the columns the bundle names. */
async function writeScope(
  db: Db,
  scope: Scope,
  schema: string,
  tables: Record<string, PortableRow[]>,
  counts: Record<string, number>,
): Promise<void> {
  const cols = await scopeColumns(db, scope, schema);
  const order = SETTINGS_TABLES[scope].exported as readonly string[];
  const extra = Object.keys(tables).filter((t) => !order.includes(t));
  if (extra.length > 0)
    throw new SettingsTransferError(
      "bundle_incompatible",
      `The bundle has ${scope} tables this polvo does not import: ${extra.join(", ")}`,
    );
  // A new space starts with rows its migration seeds (the settings singleton): the bundle's replace them.
  if (scope === "space")
    for (const table of [...order].reverse()) await db.run(sql`DELETE FROM ${sql.id(table)}`);
  for (const table of order) {
    const types = cols.get(table);
    if (!types) throw new SettingsTransferError("bundle_incompatible", `${scope} table ${table} is missing`);
    for (const row of tables[table] ?? []) {
      const names = Object.keys(row);
      const unknown = names.filter((c) => !types.has(c));
      if (unknown.length > 0)
        throw new SettingsTransferError(
          "bundle_incompatible",
          `${table} in the bundle has columns this polvo does not know: ${unknown.join(", ")} ` +
            "(the bundle comes from a newer polvo: upgrade this one first)",
        );
      const values = names.map((c) => fromPortable(row[c]!, types.get(c)!, db));
      await db.run(sql`INSERT INTO ${sql.id(table)} (${sql.join(names.map((c) => sql`${sql.id(c)}`))})
        VALUES ${sql.in(values)}`);
      counts[table] = (counts[table] ?? 0) + 1;
    }
  }
}

/**
 * Writes a bundle into an empty instance (no user, no space: refuses otherwise). The landlord in
 * one transaction, then each space: its storage, then its rows in one transaction. If any step
 * fails, everything written is purged again, so the instance is back to empty, and the error
 * (`import_failed`, cause attached) says what failed.
 */
export async function importSettings(
  input: unknown,
  o: ImportSettingsOptions = {},
): Promise<ImportSettingsSummary> {
  const bundle = parseSettingsBundle(input);
  const sample = credentialSample(bundle);
  if (sample && o.verifyCredential) {
    try {
      o.verifyCredential(sample);
    } catch (err) {
      throw new SettingsTransferError(
        "credentials_key_mismatch",
        "This instance's CREDENTIALS_MASTER_KEY cannot open the bundle's credentials. Set the key " +
          "the exporting instance used, then import again. Nothing was written.",
        { cause: err },
      );
    }
  }
  const occupied = await onLandlord(async (db) =>
    Boolean(
      (await db.one(sql`SELECT 1 AS x FROM "user" LIMIT 1`)) ??
        (await db.one(sql`SELECT 1 AS x FROM spaces LIMIT 1`)),
    ),
  );
  if (occupied)
    throw new SettingsTransferError(
      "target_not_empty",
      "This instance already has users or spaces. Import settings into a new, empty instance only.",
    );

  const counts: Record<string, number> = {};
  try {
    const kind = await inLandlordTx(async (db) => {
      await writeScope(db, "landlord", "public", bundle.landlord, counts);
      return db.kind;
    });
    for (const s of bundle.spaces) {
      await createSpaceStorage(kind, s.id);
      await inSpaceTx(s, (db) => writeScope(db, "space", s.schemaName, s.tables, counts));
    }
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    try {
      await purgeInstance();
    } catch (purgeErr) {
      throw new SettingsTransferError(
        "import_failed",
        `Import failed (${why}), and removing what it had written failed too ` +
          `(${purgeErr instanceof Error ? purgeErr.message : String(purgeErr)}). ` +
          "Start again from a new, empty database.",
        { cause: err },
      );
    }
    if (err instanceof SettingsTransferError) throw err;
    throw new SettingsTransferError(
      "import_failed",
      `Import failed: ${why}. Nothing was kept; the instance is empty again.`,
      { cause: err },
    );
  }
  return {
    users: bundle.landlord.user?.length ?? 0,
    spaces: bundle.spaces.length,
    rows: counts,
  };
}
