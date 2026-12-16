// `/api/static/<id>/…`: the static folder a plugin provides through the kernel's `staticFolderKey`
// (#621), read with `services.maybe` on each request. Absent, the address answers 404, so the route
// is there whatever plugins are on and a publishing service needs no core change to appear.
//
// Behind the session like every `/api` route, and in no space (the folder is the plugin's). The
// files are served from the app's own origin, so their CSP runs no script, loads nothing from
// another origin and cannot be framed: a page here can never act with the signed-in owner's
// session. A service that needs scripts serves from its own origin.
import { STATIC_FOLDER_ID_RE, staticFolderKey } from "@polvo/kernel";
import type { FastifyReply, FastifyRequest } from "fastify";

import type { RouteContext, ZApp } from "../../app.js";
import { PLAIN_NOT_FOUND, errorBody } from "../../http/errors.js";
import { lookupStaticFile } from "../../http/static-folder.js";

const PREFIX = "/api/static/";
const ALLOW = "GET, HEAD";

/** On every file served: nothing runs, nothing comes from elsewhere, nothing frames it. */
export const STATIC_FOLDER_CSP = [
  "default-src 'self'",
  "script-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const notFound = (reply: FastifyReply) => reply.code(404).send(errorBody("not_found", PLAIN_NOT_FOUND));

export function staticFolderRoutes(app: ZApp, ctx: RouteContext): void {
  const { deps } = ctx;
  const none = { space: "none" } as const;

  async function serve(req: FastifyRequest, reply: FastifyReply) {
    // The raw path, so nothing is decoded before the segments are checked.
    const url = (req.raw.url ?? req.url).split("?")[0]!;
    const rest = url.slice(PREFIX.length);
    const slash = rest.indexOf("/");
    const id = rest.slice(0, slash);
    if (slash < 0 || !STATIC_FOLDER_ID_RE.test(id)) return notFound(reply);
    const folder = deps.kernel.services.maybe(staticFolderKey(id));
    if (!folder) return notFound(reply);

    const found = await lookupStaticFile(folder.root, rest.slice(slash + 1));
    if (found.kind === "missing") return notFound(reply);
    if (found.kind === "slash") return reply.code(308).header("location", `${url}/`).send();
    void reply
      .header("content-type", found.type)
      .header("content-length", String(found.size))
      .header("x-content-type-options", "nosniff")
      .header("content-security-policy", STATIC_FOLDER_CSP)
      .header("cache-control", "no-cache");
    if (req.method === "HEAD") {
      await found.handle.close();
      return reply.send();
    }
    return reply.send(found.handle.createReadStream());
  }

  app.route({ method: ["GET", "HEAD"], url: `${PREFIX}:folder/*`, config: none, handler: serve });
  app.route({
    method: ["POST", "PUT", "PATCH", "DELETE"],
    url: `${PREFIX}:folder/*`,
    config: none,
    handler: (_req, reply) =>
      reply
        .code(405)
        .header("allow", ALLOW)
        .send(errorBody("method_not_allowed", "A static folder takes GET and HEAD only.")),
  });
}
