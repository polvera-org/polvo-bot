// The signed-in user's own account, from Settings › Your account: change the password
// (`POST /api/account/password`), and the hard deletes of one space (`DELETE /api/spaces/:id`) or
// the whole account with every space (`DELETE /api/account`). Each needs a session (the guard), a
// same-origin request (the guard's CSRF check) and the user's password; a delete also needs the
// phrase `sudo delete <space name>`. All are checked here whatever the client did. Tries are
// limited per address, as sign-in is, and wrong passwords per user; each limit says which it is.
import { getBootstrap, getMembership, getSpace } from "@polvo/db";
import type { Space } from "@polvo/db";
import {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  accountDeleteInput,
  deletePhrase,
  deleteResult,
  matchesDeletePhrase,
  passwordChangeInput,
  spaceDeleteInput,
} from "@polvo/shared";
import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

import type { RouteContext, ZApp } from "../../app.js";
import { authHeaders } from "../../auth.js";
import { DEFAULT_AUTH_RATE_LIMIT } from "../../config.js";
import { userOf } from "../../http/context.js";
import type { AuthUser } from "../../http/context.js";
import { ApiError, notFound } from "../../http/errors.js";
import {
  ACCOUNT_FAILURE_LIMIT,
  ACCOUNT_FAILURE_WINDOW_MS,
  TOO_MANY_TRIES,
  accountLocked,
  createFailureLimiter,
  createRateLimiter,
} from "../../http/rate-limit.js";
import { deleteInstall, deleteSpace } from "../../purge.js";

const idParam = z.object({ id: z.uuid() });

export const WRONG_PASSWORD = "That password isn't right.";
const NEW_PASSWORD_LENGTH = `Use ${MIN_PASSWORD_LENGTH} to ${MAX_PASSWORD_LENGTH} characters for the new password. Nothing changed.`;

export function accountRoutes(app: ZApp, ctx: RouteContext): void {
  const { deps, auth } = ctx;
  const none = { space: "none" } as const;
  const limiter = createRateLimiter({ limit: deps.config.authRateLimit ?? DEFAULT_AUTH_RATE_LIMIT, windowMs: 60_000 });

  // Wrong passwords per signed-in user, whatever the address (S-07).
  const failures = createFailureLimiter({
    limit: deps.config.authRateLimit === 0 ? 0 : ACCOUNT_FAILURE_LIMIT,
    windowMs: ACCOUNT_FAILURE_WINDOW_MS,
  });

  const limitTries = (req: FastifyRequest, reply: FastifyReply, bucket: "delete" | "password" = "delete"): void => {
    const hit = limiter.hit(`${bucket} ${req.ip}`);
    const user = req.authUser ? failures.check(req.authUser.id) : ({ ok: true } as const);
    if (!user.ok) {
      // The user's lock (up to 15 minutes, on every address) outlasts the address's minute: say it.
      const waitS = Math.max(user.retryAfterS, hit.ok ? 0 : hit.retryAfterS);
      void reply.header("retry-after", String(waitS));
      throw new ApiError("rate_limited", accountLocked(waitS));
    }
    if (hit.ok) return;
    void reply.header("retry-after", String(hit.retryAfterS));
    throw new ApiError("rate_limited", TOO_MANY_TRIES);
  };

  /** The space, when the signed-in user owns it. */
  const ownedSpace = async (user: AuthUser, spaceId: string): Promise<Space> => {
    const member = await getMembership(spaceId, user.id);
    const space = member ? await getSpace(spaceId) : null;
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

  // BetterAuth's change-password, behind the limits: it checks the current password against the
  // session's own user, then drops every session of that user and opens a fresh one for this
  // device. Its own route under /api/auth is closed (instance.routes.ts), so this is the only way.
  app.post("/api/account/password", { config: none, schema: { body: passwordChangeInput } }, async (req, reply) => {
    limitTries(req, reply, "password");
    const user = userOf(req);
    const { currentPassword, newPassword } = req.body;
    let res: Response;
    try {
      res = await auth.api.changePassword({
        body: { currentPassword, newPassword, revokeOtherSessions: true },
        headers: authHeaders(req),
        asResponse: true,
      });
    } catch (err) {
      req.log.error({ err: errorKind(err) }, "password change failed in BetterAuth");
      throw new ApiError("internal", "Couldn't change the password. Nothing changed. Try again.");
    }
    if (res.status === 400) {
      const code = await errorCodeOf(res);
      if (code === "INVALID_PASSWORD") {
        failures.fail(user.id);
        throw new ApiError("forbidden", WRONG_PASSWORD, { reason: "password" });
      }
      // The schema holds the same limits; this keeps a drift between them a 400, not a 500.
      if (code === "PASSWORD_TOO_SHORT" || code === "PASSWORD_TOO_LONG") throw new ApiError("validation_error", NEW_PASSWORD_LENGTH);
    }
    if (res.status === 401) throw new ApiError("unauthenticated", "Sign in first.");
    if (!res.ok) {
      req.log.warn({ status: res.status }, "password change refused by BetterAuth");
      throw new ApiError("internal", "Couldn't change the password. Nothing changed. Try again.");
    }
    failures.reset(user.id);
    const cookies = res.headers.getSetCookie();
    if (cookies.length) void reply.header("set-cookie", cookies);
    req.log.info("password changed, other sessions signed out");
    return reply.code(204).send();
  });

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
      const claim = await getBootstrap();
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
        // ignore: nothing to sign out of any more: the cookies no longer open anything either
      }
      return { leftovers };
    },
  );
}

/** BetterAuth's error code from a refused answer (`{ code }`), or null. Never the request body. */
async function errorCodeOf(res: Response): Promise<string | null> {
  try {
    const body = (await res.json()) as { code?: unknown };
    return typeof body.code === "string" ? body.code : null;
  } catch {
    // ignore: an answer with no JSON body has no code
    return null;
  }
}

/** What went wrong, by name only: BetterAuth's errors may carry the request they failed on. */
const errorKind = (err: unknown): string => (err instanceof Error ? err.name : typeof err);
