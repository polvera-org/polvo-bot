// `GET /api/pages/open/<slug>/<page>/…`: the sign-in hand-off for published pages. When the pages
// listener has its own host (POLVO_PAGES_URL), the app's `__Host-` session cookies never reach it,
// so its live entry sends a browser without a session here. The guard checks the session on the
// app's host (and, without one, sends the browser to the web app's door instead of a 401); this
// route mints the same 12-hour live token the listener would and redirects back to the listener
// under `/_v/<token>/…`, rest of the path and query kept. Nothing new leaves the app host: the
// token is the one the listener puts in the address bar anyway.
//
// The redirect only ever goes to the configured pages address. A page that is not live, or is in
// a space the caller is not a member of, is the same 404: the listener's HTML "Not published"
// page, not a JSON body, since only a browser tab ever lands here.
import { getMemberSpace } from "@polvo/db";
import { APP_OPEN_PATH, liveTokenPath, messageHtml, segmentsOf } from "@polvo/pages";
import type { FastifyReply } from "fastify";

import type { RouteContext, ZApp } from "../../app.js";
import { userOf } from "../../http/context.js";

const NOT_PUBLISHED = messageHtml("Not published", "This page is not published.");

const notPublished = (reply: FastifyReply) =>
  reply
    .code(404)
    .header("content-type", "text/html; charset=utf-8")
    .header("cache-control", "private, no-store")
    .send(NOT_PUBLISHED);

export function pagesOpenRoutes(app: ZApp, ctx: RouteContext): void {
  const { pages } = ctx.deps;

  app.get(`${APP_OPEN_PATH}/*`, { config: { space: "none", signedOut: "redirect" } }, async (req, reply) => {
    const user = userOf(req);
    const live = pages.live;
    if (!live) return notPublished(reply);
    // The raw target, as the listener reads it: segments are decoded and checked one by one.
    const target = req.raw.url ?? req.url;
    const q = target.indexOf("?");
    const rawPath = q === -1 ? target : target.slice(0, q);
    const { search } = new URL(target, "http://app.invalid");
    const segs = segmentsOf(rawPath.slice(APP_OPEN_PATH.length));
    const [slug = "", name = ""] = segs ?? [];
    if (!segs || !slug || !name) return notPublished(reply);
    const found = await pages.service.resolveLive(slug, name);
    if (!found || !(await getMemberSpace(found.space.id, user.id))) return notPublished(reply);
    const rest = segs.length === 2 ? [""] : segs.slice(2);
    const location = `${live.baseUrl}${liveTokenPath(live.secret, { spaceId: found.space.id, pageId: found.pageId, slug, name, rest, search })}`;
    return reply.code(302).header("location", location).header("cache-control", "private, no-store").send();
  });
}
