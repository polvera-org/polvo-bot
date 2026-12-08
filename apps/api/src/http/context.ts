// What the guard puts on a request, and the small helpers every route uses to read it.
import { getBootstrap, getMembership } from "@polvo/db";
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
    /**
     * `"redirect"`: a browser navigation, not a fetch. Without a session the guard answers 302 to
     * the web app (`/`, whose door leads to sign-in) instead of a 401 body.
     */
    signedOut?: "redirect";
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

/**
 * Refuses (403) unless the signed-in person owns the request's space: `space_members.role` is
 * `owner`, the same test as archiving a space. Decisions a child's work waits for (merge, stop,
 * review) are the owner's, not any member's (orchestration review m3).
 */
export async function requireSpaceOwner(req: FastifyRequest, message: string): Promise<void> {
  if (!(await isSpaceOwner(req))) throw new ApiError("forbidden", message);
}

/** Whether the signed-in person owns the request's space: the test `requireSpaceOwner` makes. */
export async function isSpaceOwner(req: FastifyRequest): Promise<boolean> {
  const user = userOf(req);
  const member = await getMembership(spaceOf(req).id, user.id);
  return member?.role === "owner";
}

/**
 * Refuses (403) unless the signed-in person owns this install: the account first-run setup made
 * (the bootstrap row's owner), whoever that is. Host-level acts (updating the server, its walls'
 * report) are the install owner's, not a space owner's.
 */
export async function requireInstanceOwner(req: FastifyRequest, message: string): Promise<void> {
  const user = userOf(req);
  const claim = await getBootstrap();
  if (!claim?.ownerUserId || claim.ownerUserId !== user.id) throw new ApiError("forbidden", message);
}
