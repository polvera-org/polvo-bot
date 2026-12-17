// A chat's Work strip and the space's network log (agent-computer design 8.5, 10). Both are reads
// of what the host recorded: `session_work` as the work watcher last read it from GitHub, and
// `run_egress` as the egress proxy counted it (host names only). Open to any member of the
// space; nothing here changes anything, so nothing is the owner's.
import {
  getSession,
  getSessionWork,
  getSessionWorkspace,
  getThread,
  getWorkspace,
  listChildren,
  listSessionWork,
  listSpaceEgress,
  listThreadSegments,
} from "@polvo/db";
import {
  sessionWorkListSchema,
  spaceEgressListSchema,
  spaceEgressQuery,
  trustedHostsSchema,
  workDiffQuery,
  workDiffSchema,
} from "@polvo/shared";
import type { DiffFile, TrustedHostsDto } from "@polvo/shared";
import { z } from "zod";

import type { RouteContext, ZApp } from "../../app.js";
import { sessionWorkDto, spaceEgressDto } from "../../dto/map.js";
import { requireSpaceOwner, spaceOf } from "../../http/context.js";
import { notFound } from "../../http/errors.js";

const idParam = z.object({ id: z.uuid() });
const DAY_MS = 24 * 60 * 60_000;
const STATUS: Record<string, DiffFile["status"]> = { A: "added", M: "modified", D: "deleted", T: "modified" };

export function workRoutes(app: ZApp, ctx: RouteContext): void {
  const { engine } = ctx.deps;

  // The chat's rows, then its children's (a lead's strip lists them too): every segment's folders
  // with something pushed, something to push, or a pull request.
  app.get(
    "/api/threads/:id/work",
    { schema: { params: idParam, response: { 200: sessionWorkListSchema } } },
    async (req) => {
      const space = spaceOf(req);
      const thread = await getThread(space, req.params.id);
      if (!thread) throw notFound("That chat");
      const threadIds = [thread.id, ...(await listChildren(space, thread.id)).map((c) => c.childThreadId)];
      const sessionIds: string[] = [];
      const threadOf = new Map<string, string>();
      for (const id of threadIds)
        for (const s of await listThreadSegments(space, id)) {
          sessionIds.push(s.id);
          threadOf.set(s.id, id);
        }
      const order = new Map(sessionIds.map((id, i) => [id, i]));
      const rows = (await listSessionWork(space, sessionIds))
        .filter((w) => w.remoteBranch !== null || w.unpushed > 0 || w.prNumber !== null)
        .sort((a, b) => (order.get(a.sessionId) ?? 0) - (order.get(b.sessionId) ?? 0));
      const names = new Map<string, string | null>();
      for (const w of rows)
        if (!names.has(w.workspaceId)) names.set(w.workspaceId, (await getWorkspace(space, w.workspaceId))?.name ?? null);
      return {
        items: rows.map((w) => sessionWorkDto(w, threadOf.get(w.sessionId) ?? thread.id, names.get(w.workspaceId) ?? null)),
      };
    },
  );

  // A Work row's "View changes": the folder's branch base..tip, read from the host's mirror (not
  // the agent's checkout), redacted and capped like a session's diff. Committed work only.
  app.get(
    "/api/sessions/:id/work/diff",
    { schema: { params: idParam, querystring: workDiffQuery, response: { 200: workDiffSchema } } },
    async (req) => {
      const wsId = req.query.workspaceId;
      const found = await (async () => {
        const space = spaceOf(req);
        const s = await getSession(space, req.params.id);
        if (!s) return null;
        const work = await getSessionWork(space, s.id, wsId);
        const extra = s.workspaceId === wsId ? null : await getSessionWorkspace(space, s.id, wsId);
        if (!work || (s.workspaceId !== wsId && !extra)) return null;
        const folder = extra ?? s;
        return { s, work, folder, workspace: await getWorkspace(space, wsId) };
      })();
      if (!found) throw notFound("That folder's work");
      const { s, work, folder, workspace } = found;
      const base = folder.baseSha;
      const tip = work.tipSha ?? folder.tipSha;
      if (!base || !tip) throw notFound("That folder's work");
      const d = await engine.sessions.rangeDiff(spaceOf(req), {
        workspaceId: wsId,
        base,
        tip,
        checkoutPath: folder.checkoutPath,
      });
      const patches = new Map(d.patches.map((x) => [x.path, x.patch]));
      return {
        sessionId: s.id,
        workspaceId: wsId,
        branch: work.remoteBranch ?? folder.branch ?? "",
        base: workspace?.baseBranch ?? "main",
        baseSha: base,
        tipSha: tip,
        files: d.stat.files.map((f) => ({
          path: f.path,
          status: STATUS[f.status] ?? "modified",
          additions: f.ins,
          deletions: f.del,
          hidden: f.hidden,
          patch: f.hidden ? "" : (patches.get(f.path) ?? ""),
        })),
        additions: d.stat.ins,
        deletions: d.stat.del,
        truncated: d.truncated,
      };
    },
  );

  // Settings › Security: the hosts the space's runs reached or were refused, the last `days` days
  // (7 by default, 30 at most: older rows are swept), most connections first.
  app.get(
    "/api/space/egress",
    { schema: { querystring: spaceEgressQuery, response: { 200: spaceEgressListSchema } } },
    async (req) => {
      const since = new Date(Date.now() - req.query.days * DAY_MS);
      const rows = await listSpaceEgress(spaceOf(req), { since, refusedOnly: req.query.refused });
      return { items: rows.map(spaceEgressDto) };
    },
  );

  // Settings › Security: `POLVO_EGRESS_TRUSTED_HOSTS` (#761), read-only, set in the host's
  // configuration only. The space owner only: it names hosts on the owner's own network.
  app.get(
    "/api/space/trusted-hosts",
    { schema: { response: { 200: trustedHostsSchema } } },
    async (req): Promise<TrustedHostsDto> => {
      await requireSpaceOwner(req, "Only the space's owner can see the trusted hosts.");
      return { items: ctx.deps.config.egressTrusted.map(({ host, port }) => ({ host, port })) };
    },
  );
}
