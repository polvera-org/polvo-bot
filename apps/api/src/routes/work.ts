// A chat's Work strip and the space's network log (agent-computer design 8.5, 10). Both are reads
// of what the host recorded: `session_work` as the work watcher last read it from GitHub, and
// `run_egress` as the egress proxy counted it (host names only). Open to any member of the
// space, like the proposals list; nothing here changes anything, so nothing is the owner's.
import { getThread, getWorkspace, listChildren, listSessionWork, listSpaceEgress, listThreadSegments } from "@polvo/db";
import { sessionWorkListSchema, spaceEgressListSchema, spaceEgressQuery } from "@polvo/shared";
import { z } from "zod";

import type { RouteContext, ZApp } from "../app.js";
import { sessionWorkDto, spaceEgressDto } from "../dto/map.js";
import { inSpace } from "../http/context.js";
import { notFound } from "../http/errors.js";

const idParam = z.object({ id: z.uuid() });
const DAY_MS = 24 * 60 * 60_000;

export function workRoutes(app: ZApp, _ctx: RouteContext): void {
  // The chat's rows, then its children's (a lead's strip lists them too): every segment's folders
  // with something pushed, something to push, or a pull request.
  app.get(
    "/api/threads/:id/work",
    { schema: { params: idParam, response: { 200: sessionWorkListSchema } } },
    async (req) =>
      inSpace(req, async (db) => {
        const thread = await getThread(db, req.params.id);
        if (!thread) throw notFound("That chat");
        const threadIds = [thread.id, ...(await listChildren(db, thread.id)).map((c) => c.childThreadId)];
        const sessionIds: string[] = [];
        const threadOf = new Map<string, string>();
        for (const id of threadIds)
          for (const s of await listThreadSegments(db, id)) {
            sessionIds.push(s.id);
            threadOf.set(s.id, id);
          }
        const order = new Map(sessionIds.map((id, i) => [id, i]));
        const rows = (await listSessionWork(db, sessionIds))
          .filter((w) => w.remoteBranch !== null || w.unpushed > 0 || w.prNumber !== null)
          .sort((a, b) => (order.get(a.sessionId) ?? 0) - (order.get(b.sessionId) ?? 0));
        const names = new Map<string, string | null>();
        for (const w of rows)
          if (!names.has(w.workspaceId)) names.set(w.workspaceId, (await getWorkspace(db, w.workspaceId))?.name ?? null);
        return { items: rows.map((w) =>
            sessionWorkDto(w, threadOf.get(w.sessionId) ?? thread.id, names.get(w.workspaceId) ?? null),
          ) };
      }),
  );

  // Settings › Security: the hosts the space's runs reached or were refused, the last `days` days
  // (7 by default, 30 at most: older rows are swept), most connections first.
  app.get(
    "/api/space/egress",
    { schema: { querystring: spaceEgressQuery, response: { 200: spaceEgressListSchema } } },
    async (req) => {
      const since = new Date(Date.now() - req.query.days * DAY_MS);
      const rows = await inSpace(req, (db) => listSpaceEgress(db, { since, refusedOnly: req.query.refused }));
      return { items: rows.map(spaceEgressDto) };
    },
  );
}
