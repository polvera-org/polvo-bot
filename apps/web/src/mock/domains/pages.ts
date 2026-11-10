import { pageDeleteInput } from "@polvo/shared";

import { conflict, invalid, notFound, parse, route, type MockContext } from "../http";
import { strip, T, type PageRow } from "../types";
import { byNewest, inSpace } from "./util";

function byName(ctx: MockContext): PageRow {
  const page = inSpace<PageRow>(ctx, T.pages).find((p) => p.name === ctx.params.name);
  if (!page) throw notFound("Page");
  return page;
}

export const routes = [
  route("GET", "/pages", (ctx) => ({
    items: inSpace<PageRow>(ctx, T.pages)
      .sort(byNewest)
      .map((p) => {
        const { deploys: _d, ...page } = strip(p);
        return page;
      }),
  })),

  route("GET", "/pages/:name", (ctx) => strip(byName(ctx))),

  route("POST", "/pages/:name/deploys/:version/publish", (ctx) => {
    const page = byName(ctx);
    const version = Number(ctx.params.version);
    const deploy = page.deploys.find((d) => d.version === version);
    if (!deploy) throw notFound("Deploy");
    if (deploy.status !== "ready") throw conflict("Only a ready deploy can go live");
    const now = ctx.now();
    const next = ctx.db.table<PageRow>(T.pages).update(page.id, {
      status: "live",
      liveVersion: version,
      liveUrl: page.target.url,
      publishedAt: now,
      updatedAt: now,
      deploys: page.deploys.map((d) => ({ ...d, live: d.version === version })),
    });
    return strip(next ?? page);
  }),

  route("POST", "/pages/:name/unpublish", (ctx) => {
    const page = byName(ctx);
    const next = ctx.db.table<PageRow>(T.pages).update(page.id, {
      status: "unpublished",
      liveVersion: null,
      liveUrl: null,
      updatedAt: ctx.now(),
      deploys: page.deploys.map((d) => ({ ...d, live: false })),
    });
    return strip(next ?? page);
  }),

  route("DELETE", "/pages/:name", (ctx) => {
    const page = byName(ctx);
    const { confirmName } = parse(pageDeleteInput, ctx.body);
    if (confirmName !== page.name) throw invalid("Type the page name to confirm");
    ctx.db.table<PageRow>(T.pages).remove(page.id);
    return undefined;
  }),
];
