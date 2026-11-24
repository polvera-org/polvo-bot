import { randomUUID } from "node:crypto";

import { and, asc, eq, isNull, lt, sql } from "drizzle-orm";

import { createSpaceSchema, dropSpaceSchema } from "../pg/migrate.js";
import type { TenantSeed } from "../pg/migrate.js";
import { withLandlordDb, withLandlordDbTx } from "../pg/pool.js";
import type { LandlordDb } from "../pg/pool.js";
import {
  account,
  bootstrap,
  invitations,
  session,
  spaceMembers,
  spaces,
  user,
  verification,
} from "../schema/landlord.js";
import { SCHEMA_NAME_RE, schemaNameForSpace } from "../tenant.js";
import { defined, one } from "./util.js";

/**
 * Landlord repositories: users, the bootstrap claim, spaces, membership, invitations.
 * Plain functions taking a {@link LandlordDb}. BetterAuth writes `user`, `session`,
 * `account` and `verification` itself; here they are only read.
 */

export type User = typeof user.$inferSelect;
export type Space = typeof spaces.$inferSelect;
export type SpaceMember = typeof spaceMembers.$inferSelect;
export type Invitation = typeof invitations.$inferSelect;
export type Bootstrap = typeof bootstrap.$inferSelect;

// ── Users ──────────────────────────────────────────────────────────────────

export async function getUser(db: LandlordDb, id: string): Promise<User | null> {
  const [row] = await db.select().from(user).where(eq(user.id, id));
  return row ?? null;
}

export async function getUserByEmail(db: LandlordDb, email: string): Promise<User | null> {
  const [row] = await db.select().from(user).where(eq(user.email, email));
  return row ?? null;
}

// ── Bootstrap (AUTH-1) ─────────────────────────────────────────────────────

/** Claims the singleton. True for the one caller that won; false once claimed. */
export async function claimBootstrap(db: LandlordDb, userEmail: string): Promise<boolean> {
  const rows = await db
    .insert(bootstrap)
    .values({ id: 1, userEmail })
    .onConflictDoNothing()
    .returning({ id: bootstrap.id });
  return rows.length > 0;
}

export async function getBootstrap(db: LandlordDb): Promise<Bootstrap | null> {
  const [row] = await db.select().from(bootstrap).where(eq(bootstrap.id, 1));
  return row ?? null;
}

/**
 * Takes over an unfinished claim older than `olderThanMs` (its sign-up crashed), in one statement,
 * so two callers can never both take it over. True for the one caller that did.
 */
export async function takeOverStaleBootstrap(
  db: LandlordDb,
  userEmail: string,
  olderThanMs: number,
): Promise<boolean> {
  const cutoff = new Date(Date.now() - olderThanMs);
  const rows = await db
    .update(bootstrap)
    .set({ userEmail, claimedAt: new Date() })
    .where(and(eq(bootstrap.id, 1), isNull(bootstrap.ownerUserId), lt(bootstrap.claimedAt, cutoff)))
    .returning({ id: bootstrap.id });
  return rows.length > 0;
}

/**
 * Releases a claim whose sign-up failed, so setup can be retried. Only an unowned claim, and
 * with `userEmail`, only one made for that email (never a claim someone else holds now).
 */
export async function releaseBootstrap(db: LandlordDb, userEmail?: string): Promise<void> {
  await db
    .delete(bootstrap)
    .where(
      and(
        eq(bootstrap.id, 1),
        isNull(bootstrap.ownerUserId),
        ...(userEmail ? [eq(bootstrap.userEmail, userEmail)] : []),
      ),
    );
}

/**
 * Records the owner. An upsert: if the claim row is gone (released by a racing attempt), it is
 * written again, so a missing row can never leave setup open after an owner exists.
 */
export async function setBootstrapOwner(
  db: LandlordDb,
  ownerUserId: string,
  userEmail?: string,
): Promise<void> {
  const email =
    userEmail ??
    (await db.select({ email: user.email }).from(user).where(eq(user.id, ownerUserId)))[0]?.email;
  if (!email) throw new Error(`setBootstrapOwner: no user ${ownerUserId}`);
  await db
    .insert(bootstrap)
    .values({ id: 1, userEmail: email, ownerUserId })
    .onConflictDoUpdate({
      target: bootstrap.id,
      set: { ownerUserId, userEmail: email },
      where: isNull(bootstrap.ownerUserId),
    });
}

/** True once any account exists. Sign-up is closed except through setup, so that is an owner. */
export async function hasAnyUser(db: LandlordDb): Promise<boolean> {
  const rows = await db
    .select({ one: sql<number>`1` })
    .from(user)
    .limit(1);
  return rows.length > 0;
}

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

/**
 * Creates a space: the registry row and the owner's membership (one transaction), then its
 * schema, migrated, with the optional seed (architecture 11.4: same request). If the schema
 * step fails, the row and any partial schema are removed and the error is rethrown.
 * Unique violation (23505) on a taken slug.
 */
export async function provisionSpace(input: SpaceCreate, seed?: TenantSeed): Promise<Space> {
  const id = randomUUID();
  const schemaName = schemaNameForSpace(id);
  const space = await withLandlordDbTx(async (db) => {
    const row = one(
      await db
        .insert(spaces)
        .values({
          id,
          schemaName,
          name: input.name,
          slug: input.slug,
          ownerUserId: input.ownerUserId,
          timezone: input.timezone,
          harnessUid: input.harnessUid ?? null,
          harnessGid: input.harnessGid ?? null,
        })
        .returning(),
      "insert spaces",
    );
    await db.insert(spaceMembers).values({ spaceId: id, userId: input.ownerUserId, role: "owner" });
    return row;
  });
  try {
    await createSpaceSchema(id, seed);
  } catch (err) {
    await dropSpaceSchema(schemaName).catch(() => undefined);
    await withLandlordDb((db) => db.delete(spaces).where(eq(spaces.id, id))).catch(() => undefined);
    throw err;
  }
  return space;
}

/** Deletes a space and drops its schema. Irreversible; v1 archives instead. */
export async function destroySpace(id: string): Promise<void> {
  const schemaName = schemaNameForSpace(id);
  await dropSpaceSchema(schemaName);
  await withLandlordDb((db) => db.delete(spaces).where(eq(spaces.id, id)));
}

/** `DROP SCHEMA … CASCADE` inside the caller's transaction, for a name that is a space's. */
async function dropSchemaIn(db: LandlordDb, schemaName: string): Promise<void> {
  if (!SCHEMA_NAME_RE.test(schemaName)) throw new Error(`invalid tenant schema name: ${schemaName}`);
  await db.execute(sql.raw(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`));
}

/**
 * Hard-deletes one space in a single transaction: its schema (every table in it: chats, agents,
 * automations, pages, keys, research), its invitations, membership and registry row. Nothing is
 * kept. Returns the row that was deleted, or null when there was no such space. Files on disk are
 * the caller's to remove.
 */
export async function purgeSpace(id: string): Promise<Space | null> {
  return withLandlordDbTx(async (db) => {
    const [row] = await db.select().from(spaces).where(eq(spaces.id, id)).for("update");
    if (!row) return null;
    await dropSchemaIn(db, row.schemaName);
    await db.delete(invitations).where(eq(invitations.spaceId, id));
    await db.delete(spaceMembers).where(eq(spaceMembers.spaceId, id));
    await db.delete(spaces).where(eq(spaces.id, id));
    return row;
  });
}

/**
 * Hard-deletes the whole install in a single transaction: every space's schema (archived ones and
 * any schema left without a row too), the registry, membership, invitations, every account,
 * sign-in and session, and the bootstrap claim, so the next visit runs first-run setup. Returns
 * the spaces that were deleted. Files on disk are the caller's to remove.
 */
export async function purgeInstance(): Promise<Space[]> {
  return withLandlordDbTx(async (db) => {
    const rows = await db.select().from(spaces).for("update");
    const orphans = await db.execute<{ schema_name: string }>(
      sql`select schema_name from information_schema.schemata where schema_name ~ '^space_[0-9a-f]{32}$'`,
    );
    const names = new Set([...rows.map((r) => r.schemaName), ...orphans.rows.map((r) => r.schema_name)]);
    for (const name of names) await dropSchemaIn(db, name);
    await db.delete(invitations).where(sql`true`);
    await db.delete(spaceMembers).where(sql`true`);
    await db.delete(spaces).where(sql`true`);
    await db.delete(bootstrap).where(sql`true`);
    await db.delete(verification).where(sql`true`);
    await db.delete(session).where(sql`true`);
    await db.delete(account).where(sql`true`);
    await db.delete(user).where(sql`true`);
    return rows;
  });
}

export async function getSpace(db: LandlordDb, id: string): Promise<Space | null> {
  const [row] = await db.select().from(spaces).where(eq(spaces.id, id));
  return row ?? null;
}

export async function getSpaceBySlug(db: LandlordDb, slug: string): Promise<Space | null> {
  const [row] = await db.select().from(spaces).where(eq(spaces.slug, slug));
  return row ?? null;
}

/** Oldest first. Archived spaces only when asked. */
export function listSpaces(
  db: LandlordDb,
  opts: { includeArchived?: boolean } = {},
): Promise<Space[]> {
  return db
    .select()
    .from(spaces)
    .where(opts.includeArchived ? undefined : isNull(spaces.archivedAt))
    .orderBy(asc(spaces.createdAt), asc(spaces.id));
}

/** Spaces the user is a member of (the owner is a member). Active only unless asked. */
export async function listSpacesForUser(
  db: LandlordDb,
  userId: string,
  opts: { includeArchived?: boolean } = {},
): Promise<Space[]> {
  const rows = await db
    .select({ space: spaces })
    .from(spaceMembers)
    .innerJoin(spaces, eq(spaces.id, spaceMembers.spaceId))
    .where(
      and(
        eq(spaceMembers.userId, userId),
        opts.includeArchived ? undefined : isNull(spaces.archivedAt),
      ),
    )
    .orderBy(asc(spaces.createdAt), asc(spaces.id));
  return rows.map((r) => r.space);
}

export async function updateSpace(
  db: LandlordDb,
  id: string,
  patch: SpacePatch,
): Promise<Space | null> {
  const [row] = await db
    .update(spaces)
    .set({ ...defined(patch), updatedAt: new Date() })
    .where(eq(spaces.id, id))
    .returning();
  return row ?? null;
}

/** Archives (`archived`) or restores a space. Its schema is kept. */
export async function setSpaceArchived(
  db: LandlordDb,
  id: string,
  archived: boolean,
): Promise<Space | null> {
  const [row] = await db
    .update(spaces)
    .set({ archivedAt: archived ? new Date() : null, updatedAt: new Date() })
    .where(eq(spaces.id, id))
    .returning();
  return row ?? null;
}

// ── Membership and invitations (AUTH-4: kept, unused by v1's UI) ───────────

export async function getMembership(
  db: LandlordDb,
  spaceId: string,
  userId: string,
): Promise<SpaceMember | null> {
  const [row] = await db
    .select()
    .from(spaceMembers)
    .where(and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.userId, userId)));
  return row ?? null;
}

export function listMembers(db: LandlordDb, spaceId: string): Promise<SpaceMember[]> {
  return db
    .select()
    .from(spaceMembers)
    .where(eq(spaceMembers.spaceId, spaceId))
    .orderBy(asc(spaceMembers.createdAt));
}

export async function addMember(
  db: LandlordDb,
  input: { spaceId: string; userId: string; role: "owner" | "member" },
): Promise<SpaceMember> {
  return one(
    await db
      .insert(spaceMembers)
      .values(input)
      .onConflictDoUpdate({
        target: [spaceMembers.spaceId, spaceMembers.userId],
        set: { role: input.role, updatedAt: new Date() },
      })
      .returning(),
    "upsert space_members",
  );
}

export async function createInvitation(
  db: LandlordDb,
  input: {
    spaceId: string;
    email: string;
    role?: "owner" | "member";
    tokenHash: string;
    invitedBy: string;
    expiresAt: Date;
  },
): Promise<Invitation> {
  return one(await db.insert(invitations).values(input).returning(), "insert invitations");
}

export async function getInvitationByTokenHash(
  db: LandlordDb,
  tokenHash: string,
): Promise<Invitation | null> {
  const [row] = await db.select().from(invitations).where(eq(invitations.tokenHash, tokenHash));
  return row ?? null;
}

/** Compare-and-set: only an unaccepted invitation. Null when already accepted or missing. */
export async function markInvitationAccepted(
  db: LandlordDb,
  id: string,
): Promise<Invitation | null> {
  const [row] = await db
    .update(invitations)
    .set({ acceptedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(invitations.id, id), isNull(invitations.acceptedAt)))
    .returning();
  return row ?? null;
}
