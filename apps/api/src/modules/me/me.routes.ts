// `/api/me/nav-prefs`: the signed-in user's sidebar order and dropdowns, for the active space only
// (contract: docs/plans/ui-qol-pass-nav.contract.md). User and space come from the session and the
// guard, never from the body. Agent ids are space rows the landlord cannot reference, so they are
// filtered against the space's live agents here.
import { getNavPrefs, listAgents, putNavPrefs } from "@polvo/db";
import type { NavPrefs } from "@polvo/db";
import { NAV_SECTION_IDS, navPrefsPutSchema, navPrefsSchema } from "@polvo/shared";
import type { NavPrefsDto, NavSectionId } from "@polvo/shared";

import type { RouteContext, ZApp } from "../../app.js";
import { spaceOf, userOf } from "../../http/context.js";

const SECTIONS: ReadonlySet<string> = new Set(NAV_SECTION_IDS);

export function meRoutes(app: ZApp, _ctx: RouteContext): void {
  const liveAgentIds = async (req: Parameters<typeof spaceOf>[0]): Promise<Set<string>> =>
    new Set((await listAgents(spaceOf(req))).map((a) => a.id));

  const dto = (p: NavPrefs, live: Set<string>): NavPrefsDto => ({
    sectionOrder: p.sectionOrder.filter((s): s is NavSectionId => SECTIONS.has(s)),
    agentOrder: p.agentOrder.filter((id) => live.has(id)),
    agentOpen: p.agentOpen.filter((e) => live.has(e.agentId)),
    updatedAt: p.updatedAt ? p.updatedAt.toISOString() : null,
  });

  app.get("/api/me/nav-prefs", { schema: { response: { 200: navPrefsSchema } } }, async (req) =>
    dto(await getNavPrefs(userOf(req).id, spaceOf(req).id), await liveAgentIds(req)),
  );

  app.put(
    "/api/me/nav-prefs",
    { schema: { body: navPrefsPutSchema, response: { 200: navPrefsSchema } } },
    async (req) => {
      const live = await liveAgentIds(req);
      const { sectionOrder, agentOrder, agentOpen } = req.body;
      const saved = await putNavPrefs(userOf(req).id, spaceOf(req).id, {
        ...(sectionOrder !== undefined ? { sectionOrder } : {}),
        ...(agentOrder !== undefined ? { agentOrder: agentOrder.filter((id) => live.has(id)) } : {}),
        ...(agentOpen !== undefined ? { agentOpen: agentOpen.filter((e) => live.has(e.agentId)) } : {}),
      });
      return dto(saved, live);
    },
  );
}
