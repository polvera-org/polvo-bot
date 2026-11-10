/**
 * The pages HTTP surface on the API (PAGE-9, PAGE-10), as a Fastify plugin `apps/api` mounts
 * under its prefix, e.g. `app.register(pagesRoutes, { prefix: "/api/pages", ... })`.
 *
 * The API owns authentication: `resolve(req)` returns the space and the owner, or throws.
 * Every URL in a response (live, preview) is built here, never by the client.
 *
 * | Method | Path | Does |
 * | --- | --- | --- |
 * | GET | `/` | `{ pages: PageView[] }` |
 * | GET | `/:name` | `{ page, deployments }` (newest first) |
 * | POST | `/:name/deployments` | Upload a built site as a tar or tar.gz body; `?title=` optional. `201 DeployResult`, or `422 { error, issues }` |
 * | POST | `/:name/deployments/:version/preview` | A fresh preview link: `{ previewUrl, previewExpiresAt }` |
 * | POST | `/:name/publish` | `{ version?, approvalId? }`. Without `approvalId`: raises the approval, `202 { status: "needs_approval", approvalId }`. With it, after approval: `200 { status: "ok", liveUrl, version }` |
 * | POST | `/:name/unpublish` | Takes it offline, keeps the versions. `{ page }` |
 * | DELETE | `/:name` | Deletes the page and every version. `204` |
 *
 * Errors: `{ error: { code, message } }` with the status of `PagesError`.
 */
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import type { SpaceRef, ToolInvoker, ToolOutcome } from "@polvo/kernel";
import { z } from "zod";

import { DeployRejected, PagesError } from "./errors.js";
import { completeOwnerPublish, requestOwnerPublish } from "./host.js";
import { PAGE_NAME_RE, type DeploymentView, type PagesService } from "./service.js";

export interface PagesRoutesOptions {
  service: PagesService;
  /** The caller's space and user id; throws (with a `statusCode`) when not signed in. */
  resolve(req: FastifyRequest): Promise<{ space: SpaceRef; userId: string }>;
  /** The engine's `Tools` invoker (the kernel's `Tools` key). */
  tools(): ToolInvoker;
  /** The space's approvals, to read the binding on completion (the kernel's `Approvals` key). */
  approvalBinding?(space: SpaceRef, approvalId: string): Promise<unknown>;
  /**
   * Which agent (and which chat of theirs) each run belongs to, so a version can say who made it.
   * Runs that are unknown are left out. Without this, `madeBy` is simply absent.
   */
  makers?(space: SpaceRef, runIds: string[]): Promise<Map<string, PageMaker>>;
}

/** Who made a version, as sent to the screens. */
export interface PageMaker {
  agentId: string;
  threadId: string | null;
}

const nameParam = z.strictObject({ name: z.string().regex(PAGE_NAME_RE) });
const versionParam = z.strictObject({ name: z.string().regex(PAGE_NAME_RE), version: z.coerce.number().int().positive() });
const publishBody = z.strictObject({
  version: z.number().int().positive().optional(),
  approvalId: z.string().min(1).max(100).optional(),
});

function parse<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const r = schema.safeParse(value ?? {});
  if (!r.success) throw new PagesError("invalid", `Invalid ${what}: ${r.error.issues[0]?.message ?? "bad value"}.`);
  return r.data;
}

function outcomeReply(reply: FastifyReply, outcome: ToolOutcome) {
  switch (outcome.status) {
    case "needs_approval":
      return reply.code(202).send({ status: "needs_approval", approvalId: outcome.approvalId });
    case "ok": {
      const out = outcome.output as { liveUrl: string; version: number; name: string };
      return reply.send({ status: "ok", name: out.name, version: out.version, liveUrl: out.liveUrl });
    }
    case "refused":
      return reply.code(outcome.reason === "blocked" ? 409 : 403).send({ error: { code: outcome.reason, message: outcome.message } });
    case "error":
      return reply.code(500).send({ error: { code: "error", message: outcome.message } });
  }
}

const ARCHIVE_TYPES = ["application/x-tar", "application/gzip", "application/x-gzip", "application/octet-stream"];

export const pagesRoutes: FastifyPluginAsync<PagesRoutesOptions> = (app, opts) => {
  const { service } = opts;

  // Archive uploads arrive as a raw stream; validation reads it with its own caps.
  app.addContentTypeParser(ARCHIVE_TYPES, (_req, payload, done) => done(null, payload));

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof DeployRejected) {
      return reply.code(422).send({ error: { code: err.code, message: err.message }, issues: err.issues });
    }
    if (err instanceof PagesError) return reply.code(err.status).send({ error: { code: err.code, message: err.message } });
    const status = (err as { statusCode?: number }).statusCode;
    if (typeof status === "number" && status >= 400 && status < 500) {
      return reply.code(status).send({ error: { code: "request", message: (err as Error).message } });
    }
    app.log.error(err);
    return reply.code(500).send({ error: { code: "internal", message: "Something went wrong." } });
  });

  /** Adds `madeBy` (from the run that deployed each version) and drops the internal run id. */
  async function withMakers(space: SpaceRef, deployments: DeploymentView[]) {
    const ids = [...new Set(deployments.map((d) => d.runId).filter((id): id is string => id !== null))];
    const makers = ids.length > 0 && opts.makers ? await opts.makers(space, ids) : new Map<string, PageMaker>();
    return deployments.map(({ runId, ...d }) => {
      const madeBy = runId ? makers.get(runId) : undefined;
      return { ...d, ...(madeBy ? { madeBy } : {}) };
    });
  }

  app.get("/", async (req) => {
    const { space } = await opts.resolve(req);
    const pages = await service.list(space);
    // The newest version's maker, per page, in one lookup.
    const newest = await Promise.all(
      pages.map(async (p) => (p.latestVersion === null ? null : (await service.get(space, p.name)).deployments[0] ?? null)),
    );
    const made = await withMakers(space, newest.filter((d): d is DeploymentView => d !== null));
    const byVersion = new Map(made.map((d) => [d.id, d.madeBy]));
    return {
      pages: pages.map((p, i) => {
        const madeBy = newest[i] ? byVersion.get(newest[i].id) : undefined;
        return { ...p, ...(madeBy ? { madeBy } : {}) };
      }),
    };
  });

  app.get("/:name", async (req) => {
    const { space } = await opts.resolve(req);
    const { name } = parse(nameParam, req.params, "page name");
    const { page, deployments } = await service.get(space, name);
    const out = await withMakers(space, deployments);
    const madeBy = out[0]?.madeBy;
    return { page: { ...page, ...(madeBy ? { madeBy } : {}) }, deployments: out };
  });

  app.post("/:name/deployments", { bodyLimit: 60 * 1024 * 1024 }, async (req, reply) => {
    const { space } = await opts.resolve(req);
    const { name } = parse(nameParam, req.params, "page name");
    const query = parse(z.object({ title: z.string().min(1).max(120).optional() }), req.query, "query");
    const body = req.body as AsyncIterable<Uint8Array> | null;
    if (!body || typeof (body as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] !== "function") {
      throw new PagesError("invalid", "Send the built site as a tar or tar.gz body (Content-Type: application/x-tar or application/gzip).");
    }
    const result = await service.deploy(space, { name, ...(query.title ? { title: query.title } : {}), source: { kind: "archive", stream: body } });
    return reply.code(201).send(result);
  });

  app.post("/:name/deployments/:version/preview", async (req) => {
    const { space } = await opts.resolve(req);
    const { name, version } = parse(versionParam, req.params, "version");
    return service.issuePreview(space, name, version);
  });

  app.post("/:name/publish", async (req, reply) => {
    const { space, userId } = await opts.resolve(req);
    const { name } = parse(nameParam, req.params, "page name");
    const body = parse(publishBody, req.body, "request");
    const tools = opts.tools();
    if (!body.approvalId) {
      return outcomeReply(reply, await requestOwnerPublish(tools, space, { name, ...(body.version ? { version: body.version } : {}) }, userId));
    }
    const binding = (await opts.approvalBinding?.(space, body.approvalId)) as { name?: string; version?: number } | undefined;
    const version = binding?.version ?? body.version;
    if (binding?.name !== undefined && binding.name !== name) throw new PagesError("invalid", "That approval is for another page.");
    if (version === undefined) throw new PagesError("invalid", "Say which version the approval was for.");
    return outcomeReply(reply, await completeOwnerPublish(tools, space, { name, version }, userId, body.approvalId));
  });

  app.post("/:name/unpublish", async (req) => {
    const { space } = await opts.resolve(req);
    const { name } = parse(nameParam, req.params, "page name");
    return { page: await service.unpublish(space, name) };
  });

  app.delete("/:name", async (req, reply) => {
    const { space } = await opts.resolve(req);
    const { name } = parse(nameParam, req.params, "page name");
    await service.remove(space, name);
    return reply.code(204).send();
  });
  return Promise.resolve();
};
