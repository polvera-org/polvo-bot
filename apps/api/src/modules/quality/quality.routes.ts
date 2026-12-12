import { githubFullName, prStaticUploadSchema } from "@polvo/shared";
import { z } from "zod";

import type { RouteContext, ZApp } from "../../app.js";
import { requireSpaceOwner, spaceOf } from "../../http/context.js";
import { ApiError, invalid } from "../../http/errors.js";
import { maxPrNumber } from "../../quality/provenance.js";

const params = z.object({
  owner: z.string().max(39),
  repo: z.string().max(100),
  number: z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).pipe(z.number().int().max(maxPrNumber)),
});
const route = "/api/quality/prs/:owner/:repo/:number";
function repository(p: { owner: string; repo: string }) {
  const fullName = `${p.owner}/${p.repo}`.toLowerCase();
  if (!githubFullName.safeParse(fullName).success)
    throw invalid("Supply a GitHub owner and repository.");
  return fullName;
}

export function qualityRoutes(app: ZApp, ctx: RouteContext) {
  function quality() {
    if (!ctx.deps.quality) throw new ApiError("service_unavailable", "PR quality is unavailable.");
    return ctx.deps.quality;
  }
  app.get(route, { schema: { params } }, (req) =>
    quality().read(spaceOf(req), repository(req.params), req.params.number),
  );
  app.post(`${route}/score`, { schema: { params, body: z.strictObject({ force: z.boolean().optional() }).nullish() } }, async (req) => {
    await requireSpaceOwner(req, "Only the space owner can score a pull request.");
    const row = await quality().score(spaceOf(req), repository(req.params), req.params.number, { force: req.body?.force ?? false });
    return row ?? { state: "skipped", skipReason: "not_merged" };
  });
  app.post(`${route}/static`, { bodyLimit: 256 * 1024, schema: { params, body: prStaticUploadSchema } }, async (req) => {
    await requireSpaceOwner(req, "Only the space owner can upload static results.");
    return quality().upload(spaceOf(req), repository(req.params), req.params.number, req.body.mergeSha, req.body.staticDelta);
  });
}
