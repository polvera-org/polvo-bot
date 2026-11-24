import { randomUUID } from "node:crypto";

import { bool, nullable, ts } from "../codec.js";
import type { Db } from "../db.js";
import { createSpaceSchema, dropSpaceSchema } from "../pg/migrate.js";
import type { TenantSeed } from "../pg/migrate.js";
import { inLandlordTx, landlordFn, onLandlord } from "../scope.js";
import { activeSqlite } from "../sqlite/adapter.js";
import { sql } from "../sql.js";
import type { Sql } from "../sql.js";
import { SCHEMA_NAME_RE, schemaNameForSpace } from "../tenant.js";
import { defined, one } from "./util.js";

/**
 * Landlord repositories: users, the bootstrap claim, spaces, membership, invitations.
 * Each is written as `(db, …)` and exported through {@link landlordFn}: pass `undefined` to borrow
 * a landlord connection, or a handle you hold to join its transaction. BetterAuth writes `user`,
 * `session`, `account` and `verification` itself; here they are only read.
 */

export interface User {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  image: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface Space {
  id: string;
  name: string;
  slug: string;
  schemaName: string;
  ownerUserId: string;
  timezone: string;
  harnessUid: number | null;
  harnessGid: number | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface SpaceMember {
  spaceId: string;
  userId: string;
  role: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface Invitation {
  id: string;
  email: string;
  spaceId: string;
  role: string;
  tokenHash: string;
  invitedBy: string;
  expiresAt: Date;
  acceptedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface Bootstrap {
  id: number;
  userEmail: string;
  ownerUserId: string | null;
  claimedAt: Date;
}

/** The schema's default for `spaces.timezone`. */
const DEFAULT_TIMEZONE = "America/Sao_Paulo";

type Row = Record<string, unknown>;
const optTs = nullable(ts);
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

const USER_COLS = sql`id, name, email, email_verified, image, created_at, updated_at`;
const toUser = (r: Row, db: Db): User => ({
  id: r.id as string,
  name: r.name as string,
  email: r.email as string,
  emailVerified: bool.dec(r.email_verified, db.kind),
  image: (r.image as string | null) ?? null,
  createdAt: ts.dec(r.created_at, db.kind),
  updatedAt: ts.dec(r.updated_at, db.kind),
});

const SPACE_COLS = sql`id, name, slug, schema_name, owner_user_id, timezone, harness_uid, harness_gid,
  archived_at, created_at, updated_at`;
const toSpace = (r: Row, db: Db): Space => ({
  id: r.id as string,
  name: r.name as string,
  slug: r.slug as string,
  schemaName: r.schema_name as string,
  ownerUserId: r.owner_user_id as string,
  timezone: r.timezone as string,
  harnessUid: num(r.harness_uid),
  harnessGid: num(r.harness_gid),
  archivedAt: optTs.dec(r.archived_at, db.kind),
  createdAt: ts.dec(r.created_at, db.kind),
  updatedAt: ts.dec(r.updated_at, db.kind),
});

const MEMBER_COLS = sql`space_id, user_id, role, created_at, updated_at`;
const toMember = (r: Row, db: Db): SpaceMember => ({
  spaceId: r.space_id as string,
  userId: r.user_id as string,
  role: r.role as string,
  createdAt: ts.dec(r.created_at, db.kind),
  updatedAt: ts.dec(r.updated_at, db.kind),
});

const INVITATION_COLS = sql`id, email, space_id, role, token_hash, invited_by, expires_at, accepted_at,
  created_at, updated_at`;
const toInvitation = (r: Row, db: Db): Invitation => ({
  id: r.id as string,
  email: r.email as string,
  spaceId: r.space_id as string,
  role: r.role as string,
  tokenHash: r.token_hash as string,
  invitedBy: r.invited_by as string,
  expiresAt: ts.dec(r.expires_at, db.kind),
  acceptedAt: optTs.dec(r.accepted_at, db.kind),
  createdAt: ts.dec(r.created_at, db.kind),
  updatedAt: ts.dec(r.updated_at, db.kind),
});

const toBootstrap = (r: Row, db: Db): Bootstrap => ({
  id: Number(r.id),
  userEmail: r.user_email as string,
  ownerUserId: (r.owner_user_id as string | null) ?? null,
  claimedAt: ts.dec(r.claimed_at, db.kind),
});

// ── Users ──────────────────────────────────────────────────────────────────

export const getUser = landlordFn(async (db: Db, id: string): Promise<User | null> => {
  const row = await db.one(sql`SELECT ${USER_COLS} FROM "user" WHERE id = ${id}`);
  return row ? toUser(row, db) : null;
});

export const getUserByEmail = landlordFn(async (db: Db, email: string): Promise<User | null> => {
  const row = await db.one(sql`SELECT ${USER_COLS} FROM "user" WHERE email = ${email}`);
  return row ? toUser(row, db) : null;
});

// ── Bootstrap (AUTH-1) ─────────────────────────────────────────────────────

/** Claims the singleton. True for the one caller that won; false once claimed. */
export const claimBootstrap = landlordFn(async (db: Db, userEmail: string): Promise<boolean> => {
  const rows = await db.all(sql`
    INSERT INTO bootstrap (id, user_email, claimed_at) VALUES (1, ${userEmail}, ${ts.enc(new Date(), db.kind)})
    ON CONFLICT DO NOTHING RETURNING id`);
  return rows.length > 0;
});

export const getBootstrap = landlordFn(async (db: Db): Promise<Bootstrap | null> => {
  const row = await db.one(
    sql`SELECT id, user_email, owner_user_id, claimed_at FROM bootstrap WHERE id = 1`,
  );
  return row ? toBootstrap(row, db) : null;
});

/**
 * Takes over an unfinished claim older than `olderThanMs` (its sign-up crashed), in one statement,
 * so two callers can never both take it over. True for the one caller that did.
 */
export const takeOverStaleBootstrap = landlordFn(
  async (db: Db, userEmail: string, olderThanMs: number): Promise<boolean> => {
    const now = new Date();
    const cutoff = new Date(now.getTime() - olderThanMs);
    const { changes } = await db.run(sql`
      UPDATE bootstrap SET user_email = ${userEmail}, claimed_at = ${ts.enc(now, db.kind)}
      WHERE id = 1 AND owner_user_id IS NULL AND claimed_at < ${ts.enc(cutoff, db.kind)}`);
    return changes > 0;
  },
);

/**
 * Releases a claim whose sign-up failed, so setup can be retried. Only an unowned claim, and
 * with `userEmail`, only one made for that email (never a claim someone else holds now).
 */
export const releaseBootstrap = landlordFn(async (db: Db, userEmail?: string): Promise<void> => {
  const forEmail = userEmail === undefined ? sql`` : sql` AND user_email = ${userEmail}`;
  await db.run(sql`DELETE FROM bootstrap WHERE id = 1 AND owner_user_id IS NULL${forEmail}`);
});

/**
 * Records the owner. An upsert: if the claim row is gone (released by a racing attempt), it is
 * written again, so a missing row can never leave setup open after an owner exists.
 */
export const setBootstrapOwner = landlordFn(
  async (db: Db, ownerUserId: string, userEmail?: string): Promise<void> => {
    const email =
      userEmail ??
      (await db.one<{ email: string }>(sql`SELECT email FROM "user" WHERE id = ${ownerUserId}`))
        ?.email;
    if (!email) throw new Error(`setBootstrapOwner: no user ${ownerUserId}`);
    await db.run(sql`
      INSERT INTO bootstrap (id, user_email, owner_user_id, claimed_at)
      VALUES (1, ${email}, ${ownerUserId}, ${ts.enc(new Date(), db.kind)})
      ON CONFLICT (id) DO UPDATE SET owner_user_id = excluded.owner_user_id, user_email = excluded.user_email
      WHERE bootstrap.owner_user_id IS NULL`);
  },
);

/** True once any account exists. Sign-up is closed except through setup, so that is an owner. */
export const hasAnyUser = landlordFn(async (db: Db): Promise<boolean> => {
  return (await db.one(sql`SELECT 1 AS one FROM "user" LIMIT 1`)) !== undefined;
});

// ── Spaces ─────────────────────────────────────────────────────────────────

export interface SpaceCreate {
  name: string;
  slug: string;
  ownerUserId: string;
  timezone?: string;
  harnessUid?: number | null;
  harnessGid?: number | null;
}

export type SpacePatch = Partial<
  Pick<Space, "name" | "slug" | "timezone" | "harnessUid" | "harnessGid">
>;

const SPACE_PATCH_COLUMNS: Record<keyof SpacePatch, string> = {
  name: "name",
  slug: "slug",
  timezone: "timezone",
  harnessUid: "harness_uid",
  harnessGid: "harness_gid",
};

/**
 * Creates a space: the registry row and the owner's membership (one transaction), then its
 * schema, migrated, with the optional seed (architecture 11.4: same request). If the schema
 * step fails, the row and any partial schema are removed and the error is rethrown.
 * Unique violation (23505) on a taken slug.
 */
export async function provisionSpace(input: SpaceCreate, seed?: TenantSeed): Promise<Space> {
  const id = randomUUID();
  const schemaName = schemaNameForSpace(id);
  let kind = "pg" as Db["kind"];
  const space = await inLandlordTx(async (db) => {
    kind = db.kind;
    const now = ts.enc(new Date(), db.kind);
    const row = one(
      await db.all(sql`
        INSERT INTO spaces (id, schema_name, name, slug, owner_user_id, timezone, harness_uid, harness_gid,
          created_at, updated_at)
        VALUES (${id}, ${schemaName}, ${input.name}, ${input.slug}, ${input.ownerUserId},
          ${input.timezone ?? DEFAULT_TIMEZONE}, ${input.harnessUid ?? null}, ${input.harnessGid ?? null},
          ${now}, ${now})
        RETURNING ${SPACE_COLS}`),
      "insert spaces",
    );
    await db.run(sql`
      INSERT INTO space_members (space_id, user_id, role, created_at, updated_at)
      VALUES (${id}, ${input.ownerUserId}, 'owner', ${now}, ${now})`);
    return toSpace(row, db);
  });
  try {
    if (kind === "sqlite") {
      // A seed is a Drizzle callback on a Postgres client: no SQLite equivalent.
      if (seed) throw new Error("provisionSpace: seed is Postgres-only");
      activeSqlite().migrateSpace(schemaName);
    } else await createSpaceSchema(id, seed);
  } catch (err) {
    await dropSchemaFor(kind, schemaName).catch(() => undefined);
    await onLandlord((db) => db.run(sql`DELETE FROM spaces WHERE id = ${id}`)).catch(() => undefined);
    throw err;
  }
  return space;
}

/** Deletes a space and drops its schema. Irreversible; v1 archives instead. */
export async function destroySpace(id: string): Promise<void> {
  const schemaName = schemaNameForSpace(id);
  await onLandlord(async (db) => {
    await dropSchemaFor(db.kind, schemaName);
    await db.run(sql`DELETE FROM spaces WHERE id = ${id}`);
  });
}

/** Drops a space's storage outside any transaction: its schema on Postgres, its file on SQLite. */
function dropSchemaFor(kind: Db["kind"], schemaName: string): Promise<void> {
  return kind === "sqlite" ? activeSqlite().destroySpace(schemaName) : dropSpaceSchema(schemaName);
}

/**
 * `DROP SCHEMA … CASCADE` inside the caller's transaction, for a name that is a space's.
 * Postgres only: on SQLite a space is a file, which the adapter removes.
 */
async function dropSchemaIn(db: Db, schemaName: string): Promise<void> {
  if (!SCHEMA_NAME_RE.test(schemaName)) throw new Error(`invalid tenant schema name: ${schemaName}`);
  if (db.kind === "pg") await db.run(sql`DROP SCHEMA IF EXISTS ${sql.id(schemaName)} CASCADE`);
}

/** Row lock for the rest of the transaction on Postgres; SQLite's transaction already excludes. */
const forUpdate = (db: Db): Sql => (db.kind === "pg" ? sql` FOR UPDATE` : sql``);

/**
 * Hard-deletes one space in a single transaction: its schema (every table in it: chats, agents,
 * automations, pages, keys, research), its invitations, membership and registry row. Nothing is
 * kept. Returns the row that was deleted, or null when there was no such space. Files on disk are
 * the caller's to remove.
 */
export async function purgeSpace(id: string): Promise<Space | null> {
  let kind = "pg" as Db["kind"];
  const space = await inLandlordTx(async (db) => {
    kind = db.kind;
    const row = await db.one(sql`SELECT ${SPACE_COLS} FROM spaces WHERE id = ${id}${forUpdate(db)}`);
    if (!row) return null;
    const space = toSpace(row, db);
    await dropSchemaIn(db, space.schemaName);
    await db.run(sql`DELETE FROM invitations WHERE space_id = ${id}`);
    await db.run(sql`DELETE FROM space_members WHERE space_id = ${id}`);
    await db.run(sql`DELETE FROM spaces WHERE id = ${id}`);
    return space;
  });
  // SQLite: the space is a file, removed once its rows are gone.
  if (space && kind === "sqlite") await activeSqlite().destroySpace(space.schemaName);
  return space;
}

/**
 * Hard-deletes the whole install in a single transaction: every space's schema (archived ones and
 * any schema left without a row too), the registry, membership, invitations, every account,
 * sign-in and session, and the bootstrap claim, so the next visit runs first-run setup. Returns
 * the spaces that were deleted. Files on disk are the caller's to remove.
 */
export async function purgeInstance(): Promise<Space[]> {
  let kind = "pg" as Db["kind"];
  const spaces = await inLandlordTx(async (db) => {
    kind = db.kind;
    const rows = (await db.all(sql`SELECT ${SPACE_COLS} FROM spaces${forUpdate(db)}`)).map((r) =>
      toSpace(r, db),
    );
    const orphans =
      db.kind === "pg"
        ? await db.all<{ schema_name: string }>(
            sql`SELECT schema_name FROM information_schema.schemata WHERE schema_name ~ '^space_[0-9a-f]{32}$'`,
          )
        : [];
    const names = new Set([...rows.map((r) => r.schemaName), ...orphans.map((r) => r.schema_name)]);
    for (const name of names) await dropSchemaIn(db, name);
    for (const table of [
      "invitations",
      "space_members",
      "spaces",
      "bootstrap",
      "verification",
      "session",
      "account",
      "user",
    ]) {
      await db.run(sql`DELETE FROM ${sql.id(table)}`);
    }
    return rows;
  });
  // SQLite: every space file, orphans included; the landlord file stays open, now empty.
  if (kind === "sqlite") await activeSqlite().destroySpaceFiles();
  return spaces;
}

export const getSpace = landlordFn(async (db: Db, id: string): Promise<Space | null> => {
  const row = await db.one(sql`SELECT ${SPACE_COLS} FROM spaces WHERE id = ${id}`);
  return row ? toSpace(row, db) : null;
});

export const getSpaceBySlug = landlordFn(async (db: Db, slug: string): Promise<Space | null> => {
  const row = await db.one(sql`SELECT ${SPACE_COLS} FROM spaces WHERE slug = ${slug}`);
  return row ? toSpace(row, db) : null;
});

const activeOnly = (opts: { includeArchived?: boolean }): Sql =>
  opts.includeArchived ? sql`` : sql` AND archived_at IS NULL`;

/** Oldest first. Archived spaces only when asked. */
export const listSpaces = landlordFn(
  async (db: Db, opts: { includeArchived?: boolean } = {}): Promise<Space[]> => {
    const rows = await db.all(sql`
      SELECT ${SPACE_COLS} FROM spaces WHERE 1 = 1${activeOnly(opts)} ORDER BY created_at, id`);
    return rows.map((r) => toSpace(r, db));
  },
);

/** Spaces the user is a member of (the owner is a member). Active only unless asked. */
export const listSpacesForUser = landlordFn(
  async (db: Db, userId: string, opts: { includeArchived?: boolean } = {}): Promise<Space[]> => {
    const rows = await db.all(sql`
      SELECT ${SPACE_COLS} FROM spaces
      WHERE id IN (SELECT space_id FROM space_members WHERE user_id = ${userId})${activeOnly(opts)}
      ORDER BY created_at, id`);
    return rows.map((r) => toSpace(r, db));
  },
);

export const updateSpace = landlordFn(
  async (db: Db, id: string, patch: SpacePatch): Promise<Space | null> => {
    const sets = Object.entries(defined(patch)).map(
      ([k, v]) => sql`${sql.id(SPACE_PATCH_COLUMNS[k as keyof SpacePatch])} = ${v}`,
    );
    sets.push(sql`updated_at = ${ts.enc(new Date(), db.kind)}`);
    const row = await db.one(
      sql`UPDATE spaces SET ${sql.join(sets)} WHERE id = ${id} RETURNING ${SPACE_COLS}`,
    );
    return row ? toSpace(row, db) : null;
  },
);

/** Archives (`archived`) or restores a space. Its schema is kept. */
export const setSpaceArchived = landlordFn(
  async (db: Db, id: string, archived: boolean): Promise<Space | null> => {
    const now = new Date();
    const row = await db.one(sql`
      UPDATE spaces SET archived_at = ${archived ? ts.enc(now, db.kind) : null},
        updated_at = ${ts.enc(now, db.kind)}
      WHERE id = ${id} RETURNING ${SPACE_COLS}`);
    return row ? toSpace(row, db) : null;
  },
);

// ── Membership and invitations (AUTH-4: kept, unused by v1's UI) ───────────

export const getMembership = landlordFn(
  async (db: Db, spaceId: string, userId: string): Promise<SpaceMember | null> => {
    const row = await db.one(sql`
      SELECT ${MEMBER_COLS} FROM space_members WHERE space_id = ${spaceId} AND user_id = ${userId}`);
    return row ? toMember(row, db) : null;
  },
);

export const listMembers = landlordFn(async (db: Db, spaceId: string): Promise<SpaceMember[]> => {
  const rows = await db.all(sql`
    SELECT ${MEMBER_COLS} FROM space_members WHERE space_id = ${spaceId} ORDER BY created_at`);
  return rows.map((r) => toMember(r, db));
});

export const addMember = landlordFn(
  async (
    db: Db,
    input: { spaceId: string; userId: string; role: "owner" | "member" },
  ): Promise<SpaceMember> => {
    const now = ts.enc(new Date(), db.kind);
    const row = one(
      await db.all(sql`
        INSERT INTO space_members (space_id, user_id, role, created_at, updated_at)
        VALUES (${input.spaceId}, ${input.userId}, ${input.role}, ${now}, ${now})
        ON CONFLICT (space_id, user_id) DO UPDATE SET role = excluded.role, updated_at = excluded.updated_at
        RETURNING ${MEMBER_COLS}`),
      "upsert space_members",
    );
    return toMember(row, db);
  },
);

export const createInvitation = landlordFn(
  async (
    db: Db,
    input: {
      spaceId: string;
      email: string;
      role?: "owner" | "member";
      tokenHash: string;
      invitedBy: string;
      expiresAt: Date;
    },
  ): Promise<Invitation> => {
    const now = ts.enc(new Date(), db.kind);
    const row = one(
      await db.all(sql`
        INSERT INTO invitations (id, email, space_id, role, token_hash, invited_by, expires_at,
          created_at, updated_at)
        VALUES (${randomUUID()}, ${input.email}, ${input.spaceId}, ${input.role ?? "member"},
          ${input.tokenHash}, ${input.invitedBy}, ${ts.enc(input.expiresAt, db.kind)}, ${now}, ${now})
        RETURNING ${INVITATION_COLS}`),
      "insert invitations",
    );
    return toInvitation(row, db);
  },
);

export const getInvitationByTokenHash = landlordFn(
  async (db: Db, tokenHash: string): Promise<Invitation | null> => {
    const row = await db.one(
      sql`SELECT ${INVITATION_COLS} FROM invitations WHERE token_hash = ${tokenHash}`,
    );
    return row ? toInvitation(row, db) : null;
  },
);

/** Compare-and-set: only an unaccepted invitation. Null when already accepted or missing. */
export const markInvitationAccepted = landlordFn(
  async (db: Db, id: string): Promise<Invitation | null> => {
    const now = ts.enc(new Date(), db.kind);
    const row = await db.one(sql`
      UPDATE invitations SET accepted_at = ${now}, updated_at = ${now}
      WHERE id = ${id} AND accepted_at IS NULL RETURNING ${INVITATION_COLS}`);
    return row ? toInvitation(row, db) : null;
  },
);
