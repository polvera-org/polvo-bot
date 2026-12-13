// The generic evals address (#602, step 5): a subject is `:rubric/:source/:subjectRef`, with the
// ref percent-encoded so a canonical ref such as `acme/app#12` stays one path segment. The pull
// request address `/api/quality/prs/:owner/:repo/:number` is a thin alias onto the same service;
// each pair of routes calls one shared handler, so the call logic is not duplicated.
import { evalStaticUploadSchema, staticDeltaSchema } from "@polvo/shared";
import type { FastifyRequest } from "fastify";
import { z } from "zod";

import type { RouteContext, ZApp } from "../../app.js";
import type { EvalTarget } from "../../evals/service.js";
import { requireSpaceOwner, spaceOf } from "../../http/context.js";
import { ApiError } from "../../http/errors.js";

const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
const genericParams = z.object({ rubric: slug, source: slug, subjectRef: z.string().min(1).max(300) });
const prParams = z.object({
  owner: z.string().max(39),
  repo: z.string().max(100),
  number: z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).pipe(z.number().int().max(2_147_483_647)),
});
const force = z.strictObject({ force: z.boolean().optional() }).nullish();
const prStatic = z.strictObject({
  baseSha: z.string().regex(/^[a-f0-9]{40}$/),
  mergeSha: z.string().regex(/^[a-f0-9]{40}$/),
  staticDelta: staticDeltaSchema,
});
const genericRoute = "/api/evals/:rubric/:source/:subjectRef";
const prRoute = "/api/quality/prs/:owner/:repo/:number";
const genericTarget = (p: z.infer<typeof genericParams>): EvalTarget => ({
  rubricId: p.rubric,
  source: p.source,
  ref: p.subjectRef,
});
const prTarget = (p: z.infer<typeof prParams>): EvalTarget => ({
  rubricId: "pr-quality",
  source: "github",
  ref: `${p.owner}/${p.repo}#${p.number}`,
});

export function evalsRoutes(app: ZApp, ctx: RouteContext) {
  function evals() {
    if (!ctx.deps.evals) throw new ApiError("service_unavailable", "Evals are unavailable.");
    return ctx.deps.evals;
  }
  function read(req: FastifyRequest, target: EvalTarget) {
    return evals().read(spaceOf(req), target);
  }
  async function score(
    req: FastifyRequest,
    target: EvalTarget,
    ownerMessage: string,
    body: z.infer<typeof force>,
  ) {
    await requireSpaceOwner(req, ownerMessage);
    const row = await evals().score(spaceOf(req), target, { force: body?.force ?? false });
    return row ?? { state: "skipped", skipReason: "not_ready" };
  }
  async function upload(req: FastifyRequest, target: EvalTarget, body: z.infer<typeof evalStaticUploadSchema>) {
    await requireSpaceOwner(req, "Only the space owner can upload static results.");
    return evals().upload(spaceOf(req), target, body);
  }

  app.get(genericRoute, { schema: { params: genericParams } }, (req) => read(req, genericTarget(req.params)));
  app.post(`${genericRoute}/score`, { schema: { params: genericParams, body: force } }, (req) =>
    score(req, genericTarget(req.params), "Only the space owner can score an eval subject.", req.body),
  );
  app.post(`${genericRoute}/static`, { bodyLimit: 256 * 1024, schema: { params: genericParams, body: evalStaticUploadSchema } }, (req) =>
    upload(req, genericTarget(req.params), req.body),
  );

  app.get(prRoute, { schema: { params: prParams } }, (req) => read(req, prTarget(req.params)));
  app.post(`${prRoute}/score`, { schema: { params: prParams, body: force } }, (req) =>
    score(req, prTarget(req.params), "Only the space owner can score a pull request.", req.body),
  );
  app.post(`${prRoute}/static`, { bodyLimit: 256 * 1024, schema: { params: prParams, body: prStatic } }, (req) => {
    const { baseSha, mergeSha, staticDelta } = req.body;
    return upload(req, prTarget(req.params), { subjectVersion: mergeSha, baseVersion: baseSha, staticDelta });
  });
}
