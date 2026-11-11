import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * Landlord schema: tables in `public`. BetterAuth's tables plus the space registry,
 * membership and invitations. drizzle-kit reads this file through
 * `drizzle-landlord.config.ts`; SQL lands in `drizzle/landlord`.
 *
 * Must NOT import from `./tenant.ts` or `./research.ts` (and vice versa): each folder is a
 * self-contained drizzle-kit target.
 */

const timestamps = () => ({
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ── BetterAuth (ported unchanged from dex) ─────────────────────────────────
// Column names match BetterAuth's Drizzle adapter defaults: text ids, camelCase keys mapped
// to snake_case columns.

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  ...timestamps(),
});

export const session = pgTable("session", {
  id: text("id").primaryKey(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  token: text("token").notNull().unique(),
  ...timestamps(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
});

export const account = pgTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
  scope: text("scope"),
  password: text("password"),
  ...timestamps(),
});

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  ...timestamps(),
});

/**
 * Singleton (id = 1) claimed by the first sign-up, so concurrent "first owner" sign-ups
 * cannot all pass an empty-table check. Once claimed, sign-up is closed (AUTH-1).
 * `user_email` is set at claim time (the user row may not exist yet);
 * `owner_user_id` is filled once the account is created.
 */
export const bootstrap = pgTable(
  "bootstrap",
  {
    id: smallint("id").primaryKey().default(1),
    userEmail: text("user_email").notNull(),
    ownerUserId: text("owner_user_id").references(() => user.id, { onDelete: "set null" }),
    claimedAt: timestamp("claimed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("bootstrap_singleton_check", sql`${t.id} = 1`)],
);

// ── Space registry ─────────────────────────────────────────────────────────

/**
 * One row per space. `schema_name` = `space_<32 hex>` (the id without dashes), derived by
 * the server. `harness_uid` / `harness_gid` come from the OS user pool (architecture 14.2);
 * null with `POLVO_ISOLATION=none`.
 */
export const spaces = pgTable(
  "spaces",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique(),
    schemaName: text("schema_name").notNull().unique(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id),
    timezone: text("timezone").notNull().default("America/Sao_Paulo"),
    harnessUid: integer("harness_uid").unique(),
    harnessGid: integer("harness_gid").unique(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    check("spaces_schema_name_check", sql`${t.schemaName} ~ '^space_[0-9a-f]{32}$'`),
    check("spaces_slug_check", sql`${t.slug} ~ '^[a-z0-9][a-z0-9-]{0,62}$'`),
  ],
);

/** Kept so teammates are a feature later, not a migration (AUTH-4). Unused by v1's UI. */
export const spaceMembers = pgTable(
  "space_members",
  {
    spaceId: uuid("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    // 'owner' | 'member'
    role: text("role").notNull(),
    ...timestamps(),
  },
  (t) => [
    primaryKey({ columns: [t.spaceId, t.userId] }),
    check("space_members_role_check", sql`${t.role} in ('owner', 'member')`),
    index("space_members_user_idx").on(t.userId),
  ],
);

/** Kept unused (AUTH-4): no v1 route creates an invitation. */
export const invitations = pgTable(
  "invitations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    spaceId: uuid("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    role: text("role").notNull().default("member"),
    // Hash of the one-time token; the plaintext only ever goes to the invitee.
    tokenHash: text("token_hash").notNull().unique(),
    invitedBy: text("invited_by")
      .notNull()
      .references(() => user.id),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    check("invitations_role_check", sql`${t.role} in ('owner', 'member')`),
    index("invitations_space_idx").on(t.spaceId),
  ],
);

// ── Web Push (step `web-push`, migration 0001_web_push) ────────────────────
// Per user, not per space: a phone is subscribed once and hears from every space its owner has.
// Both tables go with the user (`on delete cascade`).

/**
 * One browser's push subscription. `endpoint` is a capability URL and `p256dh` / `auth` encrypt
 * to the device: none of the three is ever sent back to a client or logged.
 */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    label: text("label").notNull(),
    lastSentAt: timestamp("last_sent_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [index("push_subscriptions_user_idx").on(t.userId)],
);

/** What may notify a user. No row: everything on (the defaults below). */
export const pushPrefs = pgTable("push_prefs", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  approvals: boolean("approvals").notNull().default(true),
  runs: boolean("runs").notNull().default(true),
  ...timestamps(),
});
