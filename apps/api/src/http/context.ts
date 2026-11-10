// What the guard puts on a request, and the small helpers every route uses to read it.
import { withSpaceDb, withSpaceTx } from "@polvo/db";
import type { TenantDb } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import type { FastifyRequest } from "fastify";

import { ApiError } from "./errors.js";

export interface AuthUser {
  id: string;
  name: string;
  email: string;
}

declare module "fastify" {
  interface FastifyRequest {
    /** Set by the guard on every authenticated request. */
    authUser: AuthUser | null;
    /** Set by the guard unless the route opts out with `config: { space: "none" }`. */
    space: SpaceRef | null;
  }
  interface FastifyContextConfig {
    /** `"none"`: the route works without `x-space-id` (host-level routes). */
    space?: "none";
    /** SSE route: `?space=` is accepted in place of the header (EventSource sets no headers). */
    sse?: boolean;
    /** GET/HEAD only: `?space=` is accepted in place of the header (an `<img src>` URL). */
    spaceFromQuery?: boolean;
  }
}

export function userOf(req: FastifyRequest): AuthUser {
  if (!req.authUser) throw new ApiError("unauthenticated", "Sign in first.");
  return req.authUser;
}

export function spaceOf(req: FastifyRequest): SpaceRef {
  if (!req.space) throw new ApiError("space_forbidden", "Pick a space first.");
  return req.space;
}

const tenant = (space: SpaceRef) => ({ spaceId: space.id, schemaName: space.schemaName });

/** Runs `fn` on the request's space schema. */
export function inSpace<T>(req: FastifyRequest, fn: (db: TenantDb) => Promise<T>): Promise<T> {
  return withSpaceDb(tenant(spaceOf(req)), fn);
}

/** Runs `fn` in one transaction on the request's space schema. */
export function inSpaceTx<T>(req: FastifyRequest, fn: (db: TenantDb) => Promise<T>): Promise<T> {
  return withSpaceTx(tenant(spaceOf(req)), fn);
}

/** The same for a space that is not the request's (setup, a new space). */
export function onSpace<T>(space: SpaceRef, fn: (db: TenantDb) => Promise<T>): Promise<T> {
  return withSpaceDb(tenant(space), fn);
}
