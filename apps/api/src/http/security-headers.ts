// Security headers on every response of the app's own site (API and the web app's files), set by
// the app so a Caddy, nginx or Tailscale install needs no proxy rule for them.
//
// - `X-Frame-Options: DENY` and CSP `frame-ancestors 'none'`: no site may frame the app, so a
//   signed-in owner cannot be clickjacked. Nothing frames the app's own origin.
// - `X-Content-Type-Options: nosniff`: a file is only ever what its content type says.
// - `Referrer-Policy: same-origin`: app URLs carry space, thread and run ids; a link out (GitHub,
//   a pull request) sends no `Referer`. Same-origin requests keep it, and CORS and
//   same-origin requests keep their `Origin`, which the guard's CSRF check reads.
// - `Strict-Transport-Security`: only for the public name of an https POLVO_PUBLIC_URL (see
//   `hstsHostOf`).
//
// No `script-src` policy yet: only the frame rule is in the CSP.
//
// The headers go on the raw response in the first `onRequest` hook, before the guard, so they
// reach the guard's refusals, the 404s, and the event streams that write their own head.
import { isIP } from "node:net";

import type { FastifyReply, FastifyRequest, HookHandlerDoneFunction } from "fastify";

import { hostNameOf } from "./host-name.js";

export const APP_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "x-frame-options": "DENY",
  "content-security-policy": "frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
};

/**
 * One year, and no `includeSubDomains`: a sibling or child name may be one the owner serves
 * another way.
 */
export const HSTS_VALUE = "max-age=31536000";

/**
 * Names HSTS must not pin for a year: a single label (no dot, `localhost` too), or a private-use
 * suffix. Other services on the owner's network may share them over plain http, on any port.
 */
const PRIVATE_SUFFIXES = [".lan", ".local", ".home.arpa", ".internal", ".localhost"];
const isPrivateName = (host: string): boolean =>
  !host.includes(".") || PRIVATE_SUFFIXES.some((suffix) => host.endsWith(suffix));

/** Browsers ignore HSTS on an IP address (RFC 6797 8.1); loopback addresses are among them. */
const isIpLiteral = (host: string): boolean => host.startsWith("[") || isIP(host) !== 0;

/**
 * The host name that gets HSTS, or null for none. Only an https public URL on a public name (not an
 * IP address, a single label or a private-use suffix).
 */
export function hstsHostOf(publicUrl: string): string | null {
  let pub: URL;
  try {
    pub = new URL(publicUrl);
  } catch {
    // ignore: config refuses a public URL that is not a URL; without one there is no HSTS
    return null;
  }
  if (pub.protocol !== "https:") return null;
  const host = pub.hostname.toLowerCase().replace(/\.$/, "");
  if (isIpLiteral(host) || isPrivateName(host)) return null;
  return host;
}

/**
 * The `onRequest` hook that sets the headers. HSTS goes out only when the request's `Host` names
 * the public URL's host: that is the name the proxy serves over https. A request on a loopback
 * name or another allowed host may be plain http and gets none.
 */
export function securityHeaders(opts: { publicUrl: string }) {
  const hstsHost = hstsHostOf(opts.publicUrl);
  return function setSecurityHeaders(request: FastifyRequest, reply: FastifyReply, done: HookHandlerDoneFunction): void {
    for (const [name, value] of Object.entries(APP_SECURITY_HEADERS)) reply.raw.setHeader(name, value);
    if (hstsHost !== null && hostNameOf(request.headers.host) === hstsHost)
      reply.raw.setHeader("strict-transport-security", HSTS_VALUE);
    done();
  };
}
