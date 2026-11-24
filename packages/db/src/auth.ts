import { getPool } from "./pg/pool.js";

/**
 * What BetterAuth's `database` option takes. Opaque here: Postgres hands over the process pool
 * (BetterAuth picks its Kysely dialect from it); SQLite (once its adapter registers through
 * {@link useAuthDatabase}) a Kysely instance that shares the landlord's mutex and transactions
 * (`sqlite/auth.ts`). The only handle that leaves this package, and only for BetterAuth.
 */
export interface AuthDatabase {
  readonly __authDatabase: unique symbol;
}

let provider: () => unknown = getPool;

/** Swaps where {@link authDatabase} comes from. The SQLite backend calls it when it opens. */
export function useAuthDatabase(next: () => unknown): void {
  provider = next;
}

/** The value for BetterAuth's `database` option, on the open backend. */
export function authDatabase(): AuthDatabase {
  return provider() as AuthDatabase;
}

/**
 * BetterAuth's field names mapped to the landlord's snake_case columns. Spread into the
 * `betterAuth({ … })` options next to `database`: the Kysely path uses field names as columns.
 */
export const AUTH_SCHEMA = {
  user: {
    fields: { emailVerified: "email_verified", createdAt: "created_at", updatedAt: "updated_at" },
  },
  session: {
    fields: {
      expiresAt: "expires_at",
      ipAddress: "ip_address",
      userAgent: "user_agent",
      userId: "user_id",
      createdAt: "created_at",
      updatedAt: "updated_at",
    },
  },
  account: {
    fields: {
      accountId: "account_id",
      providerId: "provider_id",
      userId: "user_id",
      accessToken: "access_token",
      refreshToken: "refresh_token",
      idToken: "id_token",
      accessTokenExpiresAt: "access_token_expires_at",
      refreshTokenExpiresAt: "refresh_token_expires_at",
      createdAt: "created_at",
      updatedAt: "updated_at",
    },
  },
  verification: {
    fields: { expiresAt: "expires_at", createdAt: "created_at", updatedAt: "updated_at" },
  },
} as const;
