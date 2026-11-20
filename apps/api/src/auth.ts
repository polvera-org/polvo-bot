// BetterAuth over the landlord tables (AUTH-1 to AUTH-7). Ported from dex `auth.ts`, cut down to
// one owner: no invitations, no bearer tokens. Sign-up is closed at the source: a user row can
// only be created for the email that `POST /api/setup` has just claimed in the bootstrap
// singleton, and only while that claim has no owner yet.
import { account, bootstrap, session, user, verification } from "@polvo/db";
import { SESSION_DAYS } from "@polvo/shared";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { and, eq, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type pg from "pg";

import type { ApiConfig } from "./config.js";

export const SIGNUP_CLOSED_MESSAGE = "This app has an owner already. Sign in instead.";

const authSchema = { user, session, account, verification };

/** Every cookie BetterAuth can set; all carry the `__Host-` prefix in production. */
const COOKIE_KEYS = ["session_token", "session_data", "account_data", "dont_remember"] as const;

/**
 * Production: `__Host-` cookies (Secure, Path=/, no Domain), so a page served on a sibling host
 * cannot toss a cookie over the session. Development over http keeps BetterAuth's defaults.
 */
function cookieAdvanced(production: boolean) {
  if (!production) return {};
  return {
    useSecureCookies: false,
    defaultCookieAttributes: { secure: true, httpOnly: true, sameSite: "lax", path: "/" } as const,
    cookies: Object.fromEntries(COOKIE_KEYS.map((k) => [k, { name: `__Host-polvo.${k}` }])),
  };
}

/**
 * How passwords are hashed and checked. Absent (every real host): BetterAuth's scrypt. Only test
 * code passes one, in code, to skip scrypt's cost on suites that set up many owners; there is no
 * env var or config key for it, so a deployed process cannot be switched to it.
 */
export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(data: { hash: string; password: string }): Promise<boolean>;
}

export function createAuth(
  pool: pg.Pool,
  config: Pick<ApiConfig, "publicUrl" | "publicOrigin" | "authSecret" | "production">,
  opts: { password?: PasswordHasher } = {},
) {
  if (opts.password && config.production) throw new Error("a custom password hasher is for tests only");
  const db = drizzle(pool, { schema: authSchema });
  return betterAuth({
    database: drizzleAdapter(db, { provider: "pg", schema: authSchema }),
    baseURL: config.publicUrl,
    basePath: "/api/auth",
    secret: config.authSecret,
    trustedOrigins: [config.publicOrigin],
    logger: { level: "error" },
    emailAndPassword: {
      enabled: true,
      autoSignIn: true,
      minPasswordLength: 8,
      ...(opts.password ? { password: opts.password } : {}),
    },
    advanced: {
      crossSubDomainCookies: { enabled: false },
      // Never `X-Forwarded-For` straight from the request: the client writes it (S-07).
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
      ...cookieAdvanced(config.production),
    },
    session: { expiresIn: 60 * 60 * 24 * SESSION_DAYS, updateAge: 60 * 60 * 24 },
    databaseHooks: {
      user: {
        create: {
          before: async (newUser) => {
            const [claim] = await db
              .select({ id: bootstrap.id })
              .from(bootstrap)
              .where(
                and(
                  eq(bootstrap.id, 1),
                  isNull(bootstrap.ownerUserId),
                  sql`lower(${bootstrap.userEmail}) = lower(${newUser.email})`,
                ),
              );
            if (!claim) throw new APIError("FORBIDDEN", { message: SIGNUP_CLOSED_MESSAGE });
          },
        },
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;

/**
 * The header BetterAuth reads the client address from (S-07). Only the API sets it, from
 * Fastify's `req.ip` (which trusts `X-Forwarded-For` from `POLVO_TRUSTED_PROXY` only); a value the
 * client sent is always dropped by {@link toHeaders}.
 */
export const CLIENT_IP_HEADER = "x-polvo-client-ip";

/** Node's incoming headers as a fetch `Headers`, for BetterAuth's server API. */
export function toHeaders(raw: Record<string, string | string[] | undefined>): Headers {
  const headers = new Headers();
  for (const [k, v] of Object.entries(raw)) {
    if (k.toLowerCase() === CLIENT_IP_HEADER) continue;
    if (typeof v === "string") headers.set(k, v);
    else if (Array.isArray(v)) for (const item of v) headers.append(k, item);
  }
  return headers;
}

/** {@link toHeaders} plus the client address Fastify resolved, for BetterAuth's limiter. */
export function authHeaders(req: { headers: Record<string, string | string[] | undefined>; ip: string }): Headers {
  const headers = toHeaders(req.headers);
  if (req.ip) headers.set(CLIENT_IP_HEADER, req.ip);
  return headers;
}
