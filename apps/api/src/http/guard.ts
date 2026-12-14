// The global `onRequest` guard (architecture 12.1). Ported from ref-a `plugins/api-guard.ts`:
// normal-form path check, public list on the decoded path, CSRF by origin, session, then the
// `x-space-id` rule. Ref-a's bearer tokens and `?access_token=` are dropped (one cookie client).
import { getMemberSpace } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import type { FastifyReply, FastifyRequest } from "fastify";

import type { Auth } from "../auth.js";
import { authHeaders } from "../auth.js";
import { errorBody } from "./errors.js";
import { isAllowedHost } from "./host-name.js";

/**
 * Router options the guard relies on. They pin Fastify 5's defaults on purpose: the guard judges
 * the decoded, normalized path, so the router must not match a path the guard reads differently.
 */
export const API_ROUTER_OPTIONS = {
  caseSensitive: true,
  ignoreTrailingSlash: false,
  ignoreDuplicateSlashes: false,
  useSemicolonDelimiter: false,
} as const;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Routes whose last segment is an opaque id that may hold an encoded `/`: market keys such as
 * `core/juno`, and the evals subject ref such as `acme%2Fapp%231` (`acme/app#1`). The first two
 * evals segments are slugs, so they never carry a `%`: an encoded `/` before the subject ref is
 * still refused. The router hands the decoded value to the route as one parameter; the guard still
 * requires a session for them, so the decoded path cannot slip into a public prefix.
 */
const ENCODED_SLASH_OK =
  /^\/api\/market\/[^/]+(\/(install|undo|update))?$|^\/api\/evals\/[^/%]+\/[^/%]+\/[^/]+(\/(score|static))?$/;

/** True when the raw request path is already in normal form (no dot segments, no encoded slashes). */
export function isNormalizedRequestPath(rawUrl: string): boolean {
  const rawPath = rawUrl.split("?")[0] ?? "";
  if (/%5c/i.test(rawPath)) return false;
  if (/%2f/i.test(rawPath) && !ENCODED_SLASH_OK.test(rawPath)) return false;
  try {
    return new URL(rawUrl, "http://placeholder").pathname === rawPath;
  } catch {
    // ignore: a path no URL parser takes is not canonical
    return false;
  }
}

/**
 * Reachable without a session: health, setup, sign-in and sign-out, BetterAuth's own surface
 * (sign-up there is refused by the auth hook and by the route), and everything outside `/api`
 * (the web app's static files).
 */
export function isPublicPath(path: string): boolean {
  if (path === "/health") return true;
  if (path !== "/api" && !path.startsWith("/api/")) return true;
  return path === "/api/setup" || path === "/api/auth" || path.startsWith("/api/auth/");
}

const STATE_CHANGING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function sameOrigin(request: FastifyRequest, origin: string): boolean {
  const sent = request.headers.origin;
  if (sent !== undefined) return sent === origin;
  return request.headers["sec-fetch-site"] === "same-origin";
}

const firstString = (v: string | string[] | undefined): string | undefined =>
  Array.isArray(v) ? v[0] : v;

/** Same answer for a missing, malformed, unknown or foreign space: no existence leak. */
export const SPACE_FORBIDDEN = "No access to this space.";

export const WRONG_HOST = "This server does not answer for that address.";

export function createGuard(auth: Auth, opts: { publicOrigin: string; allowedHosts?: readonly string[] }) {
  const allowedHosts = opts.allowedHosts ?? [];
  return async function guard(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    request.authUser = null;
    request.space = null;

    // DNS rebinding (S-04): a page that rebinds its own name to this machine still sends that
    // name as Host. Only our own names (and loopback literals) are answered, on every path.
    if (!isAllowedHost(request.headers.host, allowedHosts)) {
      return void (await reply.code(403).send(errorBody("forbidden", WRONG_HOST)));
    }

    const rawUrl = request.raw.url ?? request.url;
    if (!isNormalizedRequestPath(rawUrl)) {
      return void (await reply.code(400).send(errorBody("validation_error", "Request path is not in normal form.")));
    }
    const parsed = new URL(rawUrl, "http://placeholder");
    let path: string;
    try {
      path = decodeURIComponent(parsed.pathname);
    } catch {
      // ignore: malformed percent-encoding is answered as a bad request
      return void (await reply.code(400).send(errorBody("validation_error", "Malformed request path.")));
    }

    // CSRF: a cookie-carrying state change must come from the app's own origin. Applies to the
    // public auth routes too (a forged sign-out or setup is still a forged request).
    if (
      STATE_CHANGING.has(request.method) &&
      request.headers.cookie !== undefined &&
      !sameOrigin(request, opts.publicOrigin)
    ) {
      return void (await reply.code(403).send(errorBody("csrf_forbidden", "Cross-site request refused.")));
    }

    if (isPublicPath(path)) return;

    const result = await auth.api.getSession({ headers: authHeaders(request) });
    if (!result) {
      if (request.routeOptions.config.signedOut === "redirect") {
        return void (await reply.code(302).header("location", "/").header("cache-control", "private, no-store").send());
      }
      return void (await reply.code(401).send(errorBody("unauthenticated", "Sign in first.")));
    }
    request.authUser = { id: result.user.id, name: result.user.name, email: result.user.email };

    const config = request.routeOptions.config;
    if (config.space === "none") return;

    const safeMethod = request.method === "GET" || request.method === "HEAD";
    const queryScope = (config.sse === true || config.spaceFromQuery === true) && safeMethod;
    const rawSpace =
      firstString(request.headers["x-space-id"]) ??
      (queryScope ? parsed.searchParams.get("space") : null);
    const deny = () => reply.code(403).send(errorBody("space_forbidden", SPACE_FORBIDDEN));
    if (!rawSpace || !UUID_RE.test(rawSpace)) return void (await deny());
    const spaceId = rawSpace.toLowerCase();

    const row = await getMemberSpace(spaceId, result.user.id);
    if (!row) return void (await deny());

    const space: SpaceRef = {
      id: row.id,
      schemaName: row.schemaName,
      slug: row.slug,
      timezone: row.timezone,
    };
    request.space = space;
    request.log = request.log.child({ spaceId: space.id });
  };
}
