import { CREDENTIAL_PROXY_DEFAULTS, PROXY_ROUTE_WILDCARD_MIN_SEGMENTS } from "@polvo/base";
import { z } from "zod";

import { isoDate } from "./common.js";

export {
  CREDENTIAL_PROXY_DEFAULTS,
  CREDENTIAL_PROXY_PROVIDERS,
  CREDENTIAL_PROXY_SPECS,
  matchCredentialProxyProvider,
} from "@polvo/base";
export type { CredentialProxyProvider, CredentialProxySpec } from "@polvo/base";

/**
 * Credentials (Settings › Credentials). A trimmed port of ref-a `credentials.ts`: the DTO carries
 * metadata only, never a secret value. Secrets go in on create/update and never come back out.
 *
 * PROVISIONAL (frozen at `contract-freeze`): the type list and the `pluginId` link.
 */

export const CREDENTIAL_TYPES = ["api_key", "bearer", "basic", "oauth"] as const;
export const credentialType = z.enum(CREDENTIAL_TYPES);
export type CredentialType = z.infer<typeof credentialType>;

/** Hostname, optionally with a leading `*.` wildcard. */
const hostPattern = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/, "hostname like api.example.com");

/**
 * `/v1/x`, plain segments only (no `.`/`..`, no escapes), and at most one `*`, as the last segment
 * after two named ones or more (`/v1/models/*`, not `/v1/*`).
 */
const routePath = /^(\/[A-Za-z0-9._-]+)+(\/\*)?$/;
const wildcardDeepEnough = (path: string) =>
  !path.endsWith("/*") ||
  path.split("/").filter(Boolean).length - 1 >= PROXY_ROUTE_WILDCARD_MIN_SEGMENTS;

/**
 * A route a proxied key may be used on: `METHOD /path`, or `METHOD /prefix/*` for anything below
 * a prefix of two segments or more. The proxy also refuses the provider's account paths whatever a key lists (`@polvo/base`).
 */
export const proxyRoutePattern = z
  .string()
  .trim()
  .max(200)
  .refine((r) => {
    const m = /^(GET|POST|PUT|PATCH|DELETE) (\S+)$/.exec(r);
    return (
      !!m &&
      routePath.test(m[2]!) &&
      wildcardDeepEnough(m[2]!) &&
      !m[2]!.split("/").some((s) => s === "." || s === "..")
    );
  }, "a route like POST /v1/chat/completions, or GET /v1/models/* (two segments before a *)");

const { maxRequestsPerRunCeiling, maxRequestsPerMinuteCeiling, maxRunSpendMicrousdCeiling } =
  CREDENTIAL_PROXY_DEFAULTS;

/**
 * How a saved key may be used through the host-side proxy (#330), stored in the credential's
 * `config.proxy`. Every field is optional: unset routes are the provider's defaults, unset caps are
 * `CREDENTIAL_PROXY_DEFAULTS`, and an unset or null spend cap is no cap.
 */
export const credentialProxyConfigSchema = z.strictObject({
  allowedRoutes: z.array(proxyRoutePattern).min(1).max(30).optional(),
  maxRequestsPerRun: z.number().int().min(1).max(maxRequestsPerRunCeiling).optional(),
  maxRequestsPerMinute: z.number().int().min(1).max(maxRequestsPerMinuteCeiling).optional(),
  maxRunSpendMicrousd: z
    .number()
    .int()
    .min(1)
    .max(maxRunSpendMicrousdCeiling)
    .nullable()
    .optional(),
});
export type CredentialProxyConfig = z.infer<typeof credentialProxyConfigSchema>;

export const credentialCreateInput = z.strictObject({
  name: z.string().trim().min(1).max(80),
  type: credentialType,
  allowedHosts: z.array(hostPattern).min(1).max(20),
  /** Plugin that uses it (`slack`, `research`). Null = available to agents' tools. */
  pluginId: z.string().nullable().default(null),
  /** Write-only. Never echoed, logged or stored in client caches. */
  secret: z.string().min(1).max(10_000),
  /** Proxy settings for a key agents use without holding it. Null or absent: none. */
  proxy: credentialProxyConfigSchema.nullable().optional(),
});
export type CredentialCreateInput = z.input<typeof credentialCreateInput>;

export const credentialUpdateInput = z.strictObject({
  name: z.string().trim().min(1).max(80).optional(),
  allowedHosts: z.array(hostPattern).min(1).max(20).optional(),
  secret: z.string().min(1).max(10_000).optional(),
  /** Replaces the proxy settings; null removes them; absent leaves them. */
  proxy: credentialProxyConfigSchema.nullable().optional(),
});
export type CredentialUpdateInput = z.input<typeof credentialUpdateInput>;

export const credentialSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  type: credentialType,
  allowedHosts: z.array(z.string()),
  pluginId: z.string().nullable(),
  proxy: credentialProxyConfigSchema.nullable().default(null),
  lastUsedAt: isoDate.nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type CredentialDto = z.infer<typeof credentialSchema>;
