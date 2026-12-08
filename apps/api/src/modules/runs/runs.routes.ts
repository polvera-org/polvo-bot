// Runs and approvals. Approvals are a resource of their own: not every approval has a run (a pull
// request, a page publish). The first decision wins; a second one answers 409.
import { enginePaths, runTmpOf, type Engine } from "@polvo/engine";
import { getRun, getSession, listRunEgress, listSessionWorkspaces } from "@polvo/db";
import { APPROVAL_STATUSES, MAX_RUN_IMAGE_BYTES, approvalDecisionInput, approvalSchema, runEgressListSchema, runSchema } from "@polvo/shared";
import type { RunEvent } from "@polvo/shared";
import type { FastifyRequest } from "fastify";
import { z } from "zod";

import type { RouteContext, ZApp } from "../../app.js";
import { isVisibleEvent } from "../../dto/load.js";
import { approvalDto, runDto, runEgressDto } from "../../dto/map.js";
import { spaceOf, userOf } from "../../http/context.js";
import { ApiError, conflict, notFound } from "../../http/errors.js";
import { cursorOf, streamRun } from "../../http/sse.js";
import { openRunImage, picturesRead } from "./run-image.js";

const idParam = z.object({ id: z.uuid() });

/** A picture served from a run's folders: nothing loads, nothing runs, nothing frames it. */
const IMAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox; frame-ancestors 'none'";

/** The hub as the screen sees it: internal notices (`INTERNAL_NOTICE_CODES`) are left out. */
function visibleHub(hub: Engine["hub"]): Engine["hub"] {
  const view = Object.create(hub) as Engine["hub"];
  view.subscribe = (space, runId, after, sink) =>
    hub.subscribe(space, runId, after, {
      ...sink,
      send: (e) => {
        if (isVisibleEvent(e)) sink.send(e);
      },
    });
  return view;
}

export function runRoutes(app: ZApp, ctx: RouteContext): void {
  const { engine } = ctx.deps;
  const hub = visibleHub(engine.hub);

  const mustRun = async (req: FastifyRequest, id: string) => {
    const r = await getRun(spaceOf(req), id);
    if (!r) throw notFound("That run");
    return r;
  };

  app.get("/api/runs/:id", { schema: { params: idParam, response: { 200: runSchema } } }, async (req) =>
    runDto(await mustRun(req, req.params.id)),
  );

  // The run's "Network" section (agent-computer design 10): the hosts it reached or was refused,
  // most connections first. Host names only; the proxy never sees a path.
  app.get("/api/runs/:id/egress", { schema: { params: idParam, response: { 200: runEgressListSchema } } }, async (req) => {
    const run = await mustRun(req, req.params.id);
    return { items: (await listRunEgress(spaceOf(req), run.id)).map(runEgressDto) };
  });

  app.post("/api/runs/:id/cancel", { schema: { params: idParam, response: { 200: runSchema } } }, async (req) => {
    const run = await mustRun(req, req.params.id);
    await engine.runs.stop(spaceOf(req), run.id, { userId: userOf(req).id });
    return runDto(await mustRun(req, run.id));
  });

  app.get(
    "/api/runs/:id/events",
    {
      config: { sse: true },
      schema: {
        params: idParam,
        querystring: z.object({ after: z.coerce.number().int().nonnegative().optional(), space: z.string().optional() }),
      },
    },
    async (req, reply) => {
      const run = await mustRun(req, req.params.id);
      await streamRun(req, reply, hub, spaceOf(req), run.id, cursorOf(req, req.query.after), ctx.sseHeartbeatMs);
    },
  );

  // A picture the agent read, for its chat to show (#343): only a path a read call of this run
  // named and got (`picturesRead`, from the run's events), so no member can browse the run's
  // folders by naming files. From the run's folders only (its own, the checkouts of its extra
  // folders and its own TMPDIR), an image type only, never through a link. An SVG is served
  // sandboxed with no script: the chat draws it in an `<img>`, and opened on its own it still runs
  // nothing. `?space=` because an `<img>` sends no headers.
  app.get(
    "/api/runs/:id/image",
    {
      config: { spaceFromQuery: true },
      schema: { params: idParam, querystring: z.object({ path: z.string().min(1).max(4096), space: z.string().optional() }) },
    },
    async (req, reply) => {
      const space = spaceOf(req);
      const run = await mustRun(req, req.params.id);
      const events = (await engine.hub.read(space, run.id)) as unknown as RunEvent[];
      if (!picturesRead(events).has(req.query.path)) throw notFound("That picture");
      const session = await getSession(space, run.sessionId);
      const cwd = session?.checkoutPath;
      if (!session || !cwd) throw notFound("That picture");
      const extras = (await listSessionWorkspaces(space, session.id)).flatMap((w) => (w.checkoutPath ? [w.checkoutPath] : []));
      // The run's own TMPDIR (users isolation), where a screenshot with no path lands. Its parent,
      // the runDir, is the host's; where there is none (other isolation), `openRunImage` skips it.
      const runTmp = runTmpOf(enginePaths(ctx.deps.config.dataDir, space.schemaName.slice("space_".length)).runDir(run.id));
      const found = await openRunImage([cwd, ...extras, runTmp], cwd, req.query.path);
      if (!found) throw notFound("That picture");
      if (found.size > MAX_RUN_IMAGE_BYTES) {
        await found.fh.close();
        throw new ApiError("validation_error", "That picture is too large to show.", undefined, 413);
      }
      // Checked again on every view (an agent may take the same screenshot again): no-cache, with
      // an ETag of size and time so an unchanged picture is a 304.
      reply
        .header("cache-control", "private, no-cache")
        .header("etag", found.etag)
        .header("x-content-type-options", "nosniff")
        .header("content-security-policy", IMAGE_CSP);
      if (req.headers["if-none-match"] === found.etag) {
        await found.fh.close();
        return reply.code(304).send();
      }
      reply.header("content-type", found.mime).header("content-length", String(found.size));
      if (found.size === 0) {
        await found.fh.close();
        return reply.send(Buffer.alloc(0));
      }
      // Only the bytes measured: a file that grows meanwhile cannot pass the length or the cap.
      return reply.send(found.fh.createReadStream({ start: 0, end: found.size - 1 }));
    },
  );

  const decide = async (req: FastifyRequest, approvalId: string, body: z.infer<typeof approvalDecisionInput>, runId?: string) => {
    const space = spaceOf(req);
    const current = await engine.approvals.view(space, approvalId);
    if (runId !== undefined && current.runId !== runId) throw notFound("That approval");
    if (current.status !== "pending") throw conflict("That was answered already.", { status: current.status });
    await engine.approvals.decide(
      space,
      approvalId,
      body.decision,
      { userId: userOf(req).id, via: "app" },
      body.remember ? { remember: body.remember } : {},
    );
    return approvalDto(await engine.approvals.view(space, approvalId));
  };

  app.get(
    "/api/approvals",
    {
      schema: {
        querystring: z.object({ status: z.enum(APPROVAL_STATUSES).optional(), threadId: z.uuid().optional() }),
        response: { 200: z.object({ items: z.array(approvalSchema) }) },
      },
    },
    async (req) => {
      const list = await engine.approvals.list(spaceOf(req), {
        ...(req.query.status ? { status: req.query.status } : {}),
        ...(req.query.threadId ? { threadId: req.query.threadId } : {}),
        limit: 200,
      });
      return { items: list.map(approvalDto) };
    },
  );

  app.get("/api/approvals/:id", { schema: { params: idParam, response: { 200: approvalSchema } } }, async (req) =>
    approvalDto(await engine.approvals.view(spaceOf(req), req.params.id)),
  );

  app.post(
    "/api/approvals/:id/decision",
    { schema: { params: idParam, body: approvalDecisionInput, response: { 200: approvalSchema } } },
    (req) => decide(req, req.params.id, req.body),
  );

  app.post(
    "/api/runs/:id/approvals/:approvalId",
    { schema: { params: z.object({ id: z.uuid(), approvalId: z.uuid() }), body: approvalDecisionInput, response: { 200: approvalSchema } } },
    (req) => decide(req, req.params.approvalId, req.body, req.params.id),
  );
}
