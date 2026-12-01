import { z } from "zod";

/** Building blocks shared by every DTO module. Same validation approach as ref-a: zod schemas, types inferred. */

export const isoDate = z.iso.datetime({ offset: true });

export const actorKind = z.enum(["user", "agent"]);
export type ActorKind = z.infer<typeof actorKind>;

export const actorSchema = z.object({ kind: actorKind, id: z.string() });
export type Actor = z.infer<typeof actorSchema>;

/** Lowercase slug: letters, digits, single hyphens (agents, pages, plugins). */
export const SLUG_RE = /^[a-z][a-z0-9-]{0,38}[a-z0-9]$/;

/** List envelope used by every collection endpoint. */
export const pageOf = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), nextCursor: z.string().nullable() });

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

/** `GET /health`: the process and its database. 503 when the database is unavailable. */
export const healthSchema = z.object({
  status: z.enum(["ok", "degraded"]),
  version: z.string(),
  database: z.enum(["ok", "unavailable"]),
});
export type HealthDto = z.infer<typeof healthSchema>;
