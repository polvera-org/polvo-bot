import { staticDeltaSchema } from "@polvo/shared";
import { z } from "zod";

import type { RouteContext, ZApp } from "../../app.js";
import { requireSpaceOwner, spaceOf } from "../../http/context.js";
import { ApiError } from "../../http/errors.js";

// The pull request alias of the generic evals service; step 5 replaces this file.
const params = z.object({
  owner: z.string().max(39),
  repo: z.string().max(100),
  number: z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).pipe(z.number().int().max(2_147_483_647)),
});
const staticUpload = z.strictObject({
  baseSha: z.string().regex(/^[a-f0-9]{40}$/),
  mergeSha: z.string().regex(/^[a-f0-9]{40}$/),
  staticDelta: staticDeltaSchema,
});
const route = "/api/quality/prs/:owner/:repo/:number";
const target = (p: z.infer<typeof params>) => ({
  rubricId: "pr-quality",
  source: "github",
  ref: `${p.owner}/${p.repo}#${p.number}`,
});

export function qualityRoutes(app: ZApp, ctx: RouteContext) {
  function evals() {
    if (!ctx.deps.evals) throw new ApiError("service_unavailable", "Evals are unavailable.");
    return ctx.deps.evals;
  }
  app.get(route, { schema: { params } }, (req) => evals().read(spaceOf(req), target(req.params)));
  app.post(`${route}/score`, { schema: { params, body: z.strictObject({ force: z.boolean().optional() }).nullish() } }, async (req) => {
    await requireSpaceOwner(req, "Only the space owner can score a pull request.");
    const row = await evals().score(spaceOf(req), target(req.params), { force: req.body?.force ?? false });
    return row ?? { state: "skipped", skipReason: "not_merged" };
  });
  app.post(`${route}/static`, { bodyLimit: 256 * 1024, schema: { params, body: staticUpload } }, async (req) => {
    await requireSpaceOwner(req, "Only the space owner can upload static results.");
    const { baseSha, mergeSha, staticDelta } = req.body;
    return evals().upload(spaceOf(req), target(req.params), { subjectVersion: mergeSha, baseVersion: baseSha, staticDelta });
  });
}
