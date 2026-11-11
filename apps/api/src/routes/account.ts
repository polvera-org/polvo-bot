// Hard delete, from Settings › About: one space (`DELETE /api/spaces/:id`) or the whole account
// with every space (`DELETE /api/account`). Both need the owner's session (the guard), a same-origin
// request (the guard's CSRF check), the phrase `sudo delete <space name>` and the owner's password,
// all checked here whatever the client did. Tries are limited per address, as sign-in is.
import { getBootstrap, getMembership, getSpace, withLandlordDb } from "@polvo/db";
import type { Space } from "@polvo/db";
import { accountDeleteInput, deletePhrase, deleteResult, matchesDeletePhrase, spaceDeleteInput } from "@polvo/shared";
import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

import type { RouteContext, ZApp } from "../app.js";
import { authHeaders } from "../auth.js";
import { DEFAULT_AUTH_RATE_LIMIT } from "../config.js";
import { userOf } from "../http/context.js";
import type { AuthUser } from "../http/context.js";
import { ApiError, notFound } from "../http/errors.js";
import {
  ACCOUNT_FAILURE_LIMIT,
  ACCOUNT_FAILURE_WINDOW_MS,
  createFailureLimiter,
  createRateLimiter,
} from "../http/rate-limit.js";
import { deleteInstall, deleteSpace } from "../purge.js";

const idParam = z.object({ id: z.uuid() });

export const WRONG_PASSWORD = "That password isn't right.";
const TOO_MANY_TRIES = "Too many tries from this address. Wait a minute and try again.";

export function accountRoutes(app: ZApp, ctx: RouteContext): void {
  const { deps, auth } = ctx;
  const none = { space: "none" } as const;
  const limiter = createRateLimiter({ limit: deps.config.authRateLimit ?? DEFAULT_AUTH_RATE_LIMIT, windowMs: 60_000 });

  // Wrong passwords per signed-in user, whatever the address (S-07).
  const failures = createFailureLimiter({
    limit: deps.config.authRateLimit === 0 ? 0 : ACCOUNT_FAILURE_LIMIT,
    windowMs: ACCOUNT_FAILURE_WINDOW_MS,
  });

  const limitTries = (req: FastifyRequest, reply: FastifyReply): void => {
    const hit = limiter.hit(`delete ${req.ip}`);
    const user = req.authUser ? failures.check(req.authUser.id) : ({ ok: true } as const);
    if (hit.ok && user.ok) return;
    void reply.header("retry-after", String(hit.ok ? (user.ok ? 1 : user.retryAfterS) : hit.retryAfterS));
    throw new ApiError("rate_limited", TOO_MANY_TRIES);
  };

  /** The space, when the signed-in user owns it. */
  const ownedSpace = async (user: AuthUser, spaceId: string): Promise<Space> => {
    const member = await withLandlordDb((db) => getMembership(db, spaceId, user.id));
    const space = member ? await withLandlordDb((db) => getSpace(db, spaceId)) : null;
    if (!member || !space) throw notFound("That space");
    if (member.role !== "owner" || space.ownerUserId !== user.id)
      throw new ApiError("forbidden", "Only the space's owner can delete it.");
    return space;
  };

  const checkPhrase = (typed: string, space: Space): void => {
    if (!matchesDeletePhrase(typed, space.name))
      throw new ApiError("validation_error", `To confirm, type ${deletePhrase(space.name)} exactly.`, { reason: "phrase" });
  };

  /** BetterAuth checks the password against the session's own user. */
  const checkPassword = async (req: FastifyRequest, password: string): Promise<void> => {
    try {
      await auth.api.verifyPassword({ body: { password }, headers: authHeaders(req) });
    } catch {
      if (req.authUser) failures.fail(req.authUser.id);
      throw new ApiError("forbidden", WRONG_PASSWORD, { reason: "password" });
    }
  };

  app.delete(
    "/api/spaces/:id",
    { config: none, schema: { params: idParam, body: spaceDeleteInput, response: { 200: deleteResult } } },
    async (req, reply) => {
      limitTries(req, reply);
      const user = userOf(req);
      const space = await ownedSpace(user, req.params.id);
      checkPhrase(req.body.confirm, space);
      await checkPassword(req, req.body.password);
      req.log.warn({ spaceId: space.id }, "delete: a space is being deleted for good");
      const leftovers = await deleteSpace(deps, space, req.log);
      return { leftovers };
    },
  );

  app.delete(
    "/api/account",
    { config: none, schema: { body: accountDeleteInput, response: { 200: deleteResult } } },
    async (req, reply) => {
      limitTries(req, reply);
      const user = userOf(req);
      const claim = await withLandlordDb((db) => getBootstrap(db));
      if (claim?.ownerUserId !== user.id) throw new ApiError("forbidden", "Only the owner can delete this account.");
      const space = await ownedSpace(user, req.body.spaceId);
      checkPhrase(req.body.confirm, space);
      await checkPassword(req, req.body.password);
      req.log.warn("delete: the account and every space are being deleted for good");
      const leftovers = await deleteInstall(deps, req.log);
      // The session row went with the account; this clears the browser's cookies.
      try {
        const res = await auth.api.signOut({ headers: authHeaders(req), asResponse: true });
        const cookies = res.headers.getSetCookie();
        if (cookies.length) void reply.header("set-cookie", cookies);
      } catch {
        // Nothing to sign out of any more: the cookies no longer open anything either.
      }
      return { leftovers };
    },
  );
}
