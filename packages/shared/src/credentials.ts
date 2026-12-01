import { z } from "zod";

import { isoDate } from "./common.js";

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

export const credentialCreateInput = z.strictObject({
  name: z.string().trim().min(1).max(80),
  type: credentialType,
  allowedHosts: z.array(hostPattern).min(1).max(20),
  /** Plugin that uses it (`slack`, `research`). Null = available to agents' tools. */
  pluginId: z.string().nullable().default(null),
  /** Write-only. Never echoed, logged or stored in client caches. */
  secret: z.string().min(1).max(10_000),
});
export type CredentialCreateInput = z.input<typeof credentialCreateInput>;

export const credentialUpdateInput = z.strictObject({
  name: z.string().trim().min(1).max(80).optional(),
  allowedHosts: z.array(hostPattern).min(1).max(20).optional(),
  secret: z.string().min(1).max(10_000).optional(),
});
export type CredentialUpdateInput = z.input<typeof credentialUpdateInput>;

export const credentialSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  type: credentialType,
  allowedHosts: z.array(z.string()),
  pluginId: z.string().nullable(),
  lastUsedAt: isoDate.nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type CredentialDto = z.infer<typeof credentialSchema>;
