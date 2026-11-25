/**
 * The pages listener (architecture 13.3): a second HTTP server, `127.0.0.1:4430` (published on
 * the tailnet as :8443), that serves deployed files. A page is code an agent wrote, so it never
 * runs in the app's origin:
 *
 * - Every response carries `Content-Security-Policy: sandbox allow-scripts allow-forms
 *   allow-popups`, which gives the page an opaque origin (its scripts can't read the app's
 *   cookies or call the API with them), plus `X-Content-Type-Options: nosniff`,
 *   `Referrer-Policy: no-referrer` and `Cache-Control: private`.
 * - Files also carry `Access-Control-Allow-Origin: *`. An opaque-origin document fetches module
 *   scripts and fonts in CORS mode; without it a hydrating page or a web font would not load.
 *   No cookie is ever read under the token prefixes, so this exposes nothing a token holder
 *   could not fetch anyway.
 *
 * URLs:
 * - `/<space-slug>/<page>/…`: the live entry. The owner's session cookie is checked here
 *   (`verifySession`, from `apps/api`), then a redirect to `/_v/<token>/<space-slug>/<page>/…`
 *   with a 12-hour HMAC token. Assets load by relative path under that prefix (site-kit emits
 *   relative paths). When the pages host is not the app's host, the app's `__Host-` cookies never
 *   reach it: without a session the entry hands off to the app (`APP_OPEN_PATH`), which checks
 *   the session on its own host and redirects back with the token.
 * - `/_p/<previewToken>/…`: a deployment's preview, opened from the app.
 *
 * `current` is resolved once per request, so a request is answered from one version only.
 * Only GET and HEAD. Private by default: nothing is served without a session or a token.
 */
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Logger } from "@polvo/kernel";

import { CONTENT_TYPES, extensionOf } from "./content.js";
import type { PagesService } from "./service.js";
import type { DeployKey } from "./store.js";
import { LIVE_TOKEN_RE, PREVIEW_TOKEN_RE, mintLiveToken, verifyLiveToken } from "./tokens.js";

export interface PagesServerOptions {
  service: PagesService;
  /**
   * True when the request carries a valid session (cookie) and, with `spaceId`, that user is a
   * member of the space. `apps/api` passes its BetterAuth check. Called on live entry requests
   * only: with the page's space once the page is resolved, and without one to tell a missing or
   * foreign page (404) from no session (401 or the hand-off).
   */
  verifySession(req: IncomingMessage, spaceId?: string): Promise<boolean>;
  /** HMAC key for live tokens. Default: random per process (tokens die with a restart). */
  secret?: Buffer;
  /** Where the sign-in link on the 401 page points, and where the sign-in hand-off goes. */
  appUrl?: string;
  /**
   * This listener's public address. When its origin is not `appUrl`'s, a live entry without a
   * session is redirected to `${appUrl}${APP_OPEN_PATH}/<slug>/<page>/…` instead of the 401 page.
   */
  pagesUrl?: string;
  /** Seconds a resolved live page is cached. Default 5. */
  cacheSeconds?: number;
  /**
   * Host names the `Host` header may carry (DNS rebinding, S-04). Loopback names are always
   * allowed. Default: the host of `appUrl` (same host, another port); with neither, any host.
   */
  allowedHosts?: readonly string[];
  /** Where a request that failed with a 500 is logged. */
  log?: Logger;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** The host name of a `Host` header, lower case, port dropped; null when it is not one. */
export function hostNameOf(header: string | undefined): string | null {
  if (!header) return null;
  const h = header.trim().toLowerCase();
  if (h.startsWith("[")) {
    const end = h.indexOf("]");
    if (end < 0) return null;
    const rest = h.slice(end + 1);
    if (rest !== "" && !/^:\d{1,5}$/.test(rest)) return null;
    return h.slice(0, end + 1);
  }
  const m = /^([a-z0-9.-]+)(?::\d{1,5})?$/.exec(h);
  return m ? m[1]!.replace(/\.$/, "") : null;
}

/**
 * True when the `Host` header names this server: a loopback literal (any port) or one of
 * `allowed`. A rebinding page sends its own name, which is never in the list.
 */
export function isAllowedHost(header: string | undefined, allowed: readonly string[]): boolean {
  const name = hostNameOf(header);
  if (name === null) return false;
  if (LOOPBACK_HOSTS.has(name) || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(name)) return true;
  return allowed.some((a) => a.toLowerCase() === name);
}

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "content-security-policy": "sandbox allow-scripts allow-forms allow-popups",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cache-control": "private",
};

/** The app's route that checks the session on the app host and sends the browser back with a live token. */
export const APP_OPEN_PATH = "/api/pages/open";

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The short HTML page the listener (and the app's hand-off) answers with; `body` is trusted HTML. */
export function messageHtml(title: string, body: string): string {
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<title>${escapeHtml(title)}</title></head><body><main><h1>${escapeHtml(title)}</h1><p>${body}</p></main></body></html>\n`
  );
}

function message(res: ServerResponse, status: number, title: string, body: string, head: boolean): void {
  const html = messageHtml(title, body);
  res.writeHead(status, { ...SECURITY_HEADERS, "cache-control": "private, no-store", "content-type": "text/html; charset=utf-8", "content-length": Buffer.byteLength(html) });
  res.end(head ? undefined : html);
}

/**
 * Decoded path segments of a raw (still encoded) path; null when one is unusable (traversal, NUL,
 * backslash, dotfile, an empty segment that is not the last).
 */
export function segmentsOf(pathname: string): string[] | null {
  const raw = pathname.split("/").slice(1);
  const out: string[] = [];
  for (const [i, part] of raw.entries()) {
    if (part === "" && i === raw.length - 1) {
      out.push("");
      continue;
    }
    let s: string;
    try {
      s = decodeURIComponent(part);
    } catch {
      // ignore: not a valid escape, so not a path we serve
      return null;
    }
    // eslint-disable-next-line no-control-regex
    if (s === "" || s === "." || s === ".." || /[\u0000-\u001f\u007f\\/]/.test(s)) return null;
    if (s.startsWith(".") && s !== ".well-known") return null;
    out.push(s);
  }
  return out;
}

/** What {@link liveTokenPath} signs and where it points. */
export interface LiveTokenTarget {
  spaceId: string;
  pageId: string;
  slug: string;
  name: string;
  /** Decoded segments after the page; `[""]` is the page's root. */
  rest: readonly string[];
  /** `?…` or empty. */
  search: string;
}

/**
 * The signed path of a live page: `/_v/<token>/<slug>/<page>/<rest>` plus the query, with a token
 * minted now. The live entry and the app's hand-off route both build it here, so their links are
 * the same.
 */
export function liveTokenPath(secret: Buffer, t: LiveTokenTarget): string {
  const token = mintLiveToken(secret, t.spaceId, t.pageId);
  return `/_v/${token}/${encodeURIComponent(t.slug)}/${encodeURIComponent(t.name)}/${t.rest.map(encodeURIComponent).join("/")}${t.search}`;
}

/** The app's origin when the hand-off applies (both addresses parse and their origins differ), else null. */
function handOffOrigin(appUrl: string | undefined, pagesUrl: string | undefined): string | null {
  if (!appUrl || !pagesUrl) return null;
  try {
    const app = new URL(appUrl).origin;
    return app !== new URL(pagesUrl).origin ? app : null;
  } catch {
    // ignore: an address that does not parse gets the 401 page, as before the hand-off
    return null;
  }
}

interface Resolved {
  key: DeployKey;
  expires: number;
}

export function createPagesHandler(o: PagesServerOptions): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const secret = o.secret ?? randomBytes(32);
  const ttl = (o.cacheSeconds ?? 5) * 1000;
  const cache = new Map<string, Resolved | null>();
  let allowedHosts: readonly string[] | null = o.allowedHosts ?? null;
  if (!allowedHosts && o.appUrl) {
    try {
      allowedHosts = [new URL(o.appUrl).hostname.toLowerCase()];
    } catch {
      // ignore: an unparsable appUrl names no host, so only loopback is allowed
      allowedHosts = [];
    }
  }
  const appOrigin = handOffOrigin(o.appUrl, o.pagesUrl);
  const signIn = o.appUrl ? `<a href="${escapeHtml(o.appUrl)}" target="_blank" rel="noreferrer">Sign in to polvo</a>, then open the link again.` : "Sign in to polvo, then open the link again.";

  /** `fresh` skips the short cache (the entry URL, where a stale answer would mint a token). */
  async function live(slug: string, name: string, fresh = false): Promise<{ key: DeployKey } | null> {
    const ck = `${slug}/${name}`;
    const hit = cache.get(ck);
    if (!fresh && hit && hit.expires > Date.now()) return hit;
    const found = await o.service.resolveLive(slug, name);
    if (!found) {
      cache.delete(ck);
      return null;
    }
    const entry = { key: { spaceId: found.space.id, pageId: found.pageId, deploymentId: found.deploymentId }, expires: Date.now() + ttl };
    cache.set(ck, entry);
    return entry;
  }

  /** Serves `rest` from the deploy `current` points at now (or `fixed` for previews). */
  async function serveFrom(req: IncomingMessage, res: ServerResponse, page: { spaceId: string; pageId: string }, fixed: string | null, prefix: string, rest: string[], head: boolean) {
    const deploymentId = fixed ?? (await o.service.store.current(page));
    if (!deploymentId) return message(res, 404, "Not published", "This page is not published.", head);
    const key: DeployKey = { ...page, deploymentId };
    const trailing = rest.length === 0 || rest[rest.length - 1] === "";
    const parts = rest.filter((s) => s !== "");
    let rel = trailing ? [...parts, "index.html"].join("/") : parts.join("/");
    let opened = await o.service.store.openFile(key, rel);
    if (!opened && !trailing && (await o.service.store.isDir(key, rel))) {
      const url = new URL(req.url ?? "/", "http://x");
      res.writeHead(301, { ...SECURITY_HEADERS, location: `${prefix}/${parts.map(encodeURIComponent).join("/")}/${url.search}` });
      return void res.end();
    }
    let status = 200;
    if (!opened) {
      status = 404;
      rel = "404.html";
      opened = await o.service.store.openFile(key, rel);
      if (!opened) return message(res, 404, "Not found", "There is nothing at this address.", head);
    }
    const ext = extensionOf(rel) ?? "";
    const headers: Record<string, string | number> = {
      ...SECURITY_HEADERS,
      "access-control-allow-origin": "*",
      "content-type": CONTENT_TYPES[ext] ?? "application/octet-stream",
      "content-length": opened.size,
      "cache-control": rel.startsWith("assets/") ? "private, max-age=3600" : "private, no-cache",
    };
    res.writeHead(status, headers);
    if (head) {
      await opened.fh.close();
      return void res.end();
    }
    const stream = opened.fh.createReadStream();
    await new Promise<void>((resolve) => {
      stream.on("error", () => {
        res.destroy();
        resolve();
      });
      res.on("close", () => {
        stream.destroy();
        resolve();
      });
      stream.pipe(res);
    });
  }

  return async (req, res) => {
    const head = req.method === "HEAD";
    try {
      if (allowedHosts && !isAllowedHost(req.headers.host, allowedHosts))
        return message(res, 421, "Wrong address", "This server does not answer for that address.", head);
      if (req.method !== "GET" && !head) {
        res.writeHead(405, { ...SECURITY_HEADERS, allow: "GET, HEAD" });
        return void res.end();
      }
      const target = req.url ?? "/";
      if (!target.startsWith("/")) return message(res, 404, "Not found", "There is nothing at this address.", head);
      const url = new URL(target, "http://pages.invalid");
      // The raw path, not url.pathname: WHATWG parsing folds `..` and `%2e%2e` away, and
      // a request that needs folding is refused rather than reinterpreted.
      const q = target.indexOf("?");
      const segs = segmentsOf(q === -1 ? target : target.slice(0, q));
      if (!segs || segs.length === 0 || segs[0] === "") return message(res, 404, "Not found", "There is nothing at this address.", head);

      if (segs[0] === "_p") {
        const token = segs[1] ?? "";
        if (!PREVIEW_TOKEN_RE.test(token)) return message(res, 404, "Not found", "This preview link is not valid.", head);
        const found = await o.service.resolvePreview(token);
        if (!found) return message(res, 410, "Preview expired", "This preview link has expired or was replaced. Open the page again from polvo.", head);
        if (segs.length === 2) {
          res.writeHead(301, { ...SECURITY_HEADERS, location: `/_p/${token}/${url.search}` });
          return void res.end();
        }
        return await serveFrom(req, res, found, found.deploymentId, `/_p/${token}`, segs.slice(2), head);
      }

      if (segs[0] === "_v") {
        const [, token = "", slug = "", name = ""] = segs;
        if (!LIVE_TOKEN_RE.test(token) || !slug || !name) return message(res, 404, "Not found", "There is nothing at this address.", head);
        const signs = (f: { key: DeployKey } | null) => f !== null && verifyLiveToken(secret, token, f.key.spaceId, f.key.pageId);
        let found = await live(slug, name);
        // The short cache may still hold a page deleted and made again under the same name, whose
        // fresh token would then never match: look once more past the cache before giving up.
        if (!signs(found)) found = await live(slug, name, true);
        if (!found || !signs(found)) {
          // Expired or for another version of the name: start again at the entry URL.
          res.writeHead(302, { ...SECURITY_HEADERS, location: `/${encodeURIComponent(slug)}/${encodeURIComponent(name)}/` });
          return void res.end();
        }
        if (segs.length === 4) {
          res.writeHead(301, { ...SECURITY_HEADERS, location: `/_v/${token}/${encodeURIComponent(slug)}/${encodeURIComponent(name)}/${url.search}` });
          return void res.end();
        }
        const prefix = `/_v/${token}/${encodeURIComponent(slug)}/${encodeURIComponent(name)}`;
        return await serveFrom(req, res, found.key, null, prefix, segs.slice(4), head);
      }

      // Live entry: /<slug>/<name>/...
      const [slug = "", name = ""] = segs;
      if (!name) return message(res, 404, "Not found", "There is nothing at this address.", head);
      const rest = segs.length === 2 ? [""] : segs.slice(2);
      // Resolve first, then check the session against the page's space: a page in a space the
      // caller is not a member of answers exactly as a missing one.
      const found = await live(slug, name, true);
      if (!found || !(await o.verifySession(req, found.key.spaceId))) {
        // Signed in (here, on the app's host): missing or foreign is 404. Otherwise no session
        // reached this host: the 401 page, or the hand-off when the app has another origin.
        if (await o.verifySession(req)) return message(res, 404, "Not published", "This page is not published.", head);
        if (!appOrigin) return message(res, 401, "Sign in to see this page", signIn, head);
        const location = `${appOrigin}${APP_OPEN_PATH}/${[slug, name, ...rest].map(encodeURIComponent).join("/")}${url.search}`;
        res.writeHead(302, { ...SECURITY_HEADERS, location, "cache-control": "private, no-store" });
        return void res.end();
      }
      const location = liveTokenPath(secret, { spaceId: found.key.spaceId, pageId: found.key.pageId, slug, name, rest, search: url.search });
      res.writeHead(302, { ...SECURITY_HEADERS, location, "cache-control": "private, no-store" });
      res.end();
    } catch (err) {
      o.log?.error({ err }, "pages: request failed");
      if (!res.headersSent) message(res, 500, "Something went wrong", "The page could not be served.", head);
      else res.destroy();
    }
  };
}

export interface PagesServer {
  server: Server;
  /** Resolves with the bound port. Port 0 picks a free one. */
  listen(port: number, host?: string): Promise<number>;
  close(): Promise<void>;
}

export function createPagesServer(o: PagesServerOptions): PagesServer {
  const handler = createPagesHandler(o);
  const server = createServer((req, res) => void handler(req, res));
  return {
    server,
    listen: (port, host = "127.0.0.1") =>
      new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => resolve((server.address() as AddressInfo).port));
      }),
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
