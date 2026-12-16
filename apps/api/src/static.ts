// Serves the built web app (`apps/web/dist`) with history fallback: a GET for a page route the
// client router owns answers `index.html`; `/api/*` and asset misses stay JSON 404s.
import { existsSync } from "node:fs";
import path from "node:path";

import fastifyStatic from "@fastify/static";
import type { FastifyInstance } from "fastify";

import { errorBody } from "./http/errors.js";

// Client routes whose last segment is a file name (`/folders/space/page.html`): their dot does not
// make them an asset, so they get the app shell like any other page route.
const FILE_ROUTE_PREFIX = "/folders/";

export async function registerStatic(app: FastifyInstance, root: string): Promise<void> {
  const dir = path.resolve(root);
  if (!existsSync(path.join(dir, "index.html")))
    app.log.warn({ dir }, "POLVO_WEB_DIST has no index.html; the web app will not load");
  await app.register(fastifyStatic, {
    root: dir,
    wildcard: false,
    index: false,
    // Hashed assets can be cached forever; index.html and the service worker are always checked;
    // version.json (which build is out, read by an open app to notice an update) is never stored.
    setHeaders(reply, file) {
      const name = path.basename(file);
      if (name === "version.json") reply.header("cache-control", "no-store");
      else if (file.endsWith(".html") || name === "sw.js" || name === "manifest.webmanifest")
        reply.header("cache-control", "no-cache");
      else if (file.includes(`${path.sep}assets${path.sep}`))
        reply.header("cache-control", "public, max-age=31536000, immutable");
    },
  });
  // `wildcard: false` registers one GET route per file found now; everything else lands here.
  app.setNotFoundHandler((req, reply) => {
    const url = req.url.split("?")[0] ?? "/";
    const isApi = url === "/api" || url.startsWith("/api/") || url === "/health";
    const looksLikeFile = path.extname(url) !== "" && !url.startsWith(FILE_ROUTE_PREFIX);
    if (req.method === "GET" && !isApi && !looksLikeFile)
      return reply.header("cache-control", "no-cache").sendFile("index.html");
    return reply.code(404).send(errorBody("not_found", `No route for ${req.method} ${url}.`));
  });
}
