import type { MarketEntryDto, MarketInstallResult } from "@polvo/shared";

import { OWNER } from "../fixtures";
import { marketCatalog, type MarketCatalogEntry } from "../fixtures/market";
import { conflict, notFound, route, type MockContext } from "../http";
import {
  T,
  type AgentRow,
  type AutomationRow,
  type MarketInstallRow,
  type SkillRow,
} from "../types";
import { inSpace, slugify } from "./util";

function toDto(entry: MarketCatalogEntry, installs: MarketInstallRow[]): MarketEntryDto {
  const { template: _t, ...dto } = entry;
  const hit = installs.find((i) => i.entryId === entry.id);
  return { ...dto, installed: !!hit, installedId: hit?.installedId ?? null };
}

/**
 * Copy a catalog entry into the active space as an ordinary record. Used by `POST
 * /market/:id/install` and by enabling a plugin (its bundles). Returns null when already there.
 */
export function installEntry(ctx: MockContext, entryId: string): MarketInstallResult | null {
  const entry = marketCatalog.find((e) => e.id === entryId);
  if (!entry) throw notFound("Market entry");
  const spaceId = ctx.space();
  const installs = ctx.db.table<MarketInstallRow>(T.marketInstalls);
  if (installs.get(`${spaceId}:${entryId}`)) return null;
  const now = ctx.now();
  const id = ctx.uuid();
  const by = {
    createdByKind: "user" as const,
    createdById: OWNER.id,
    createdAt: now,
    updatedAt: now,
  };
  const t = entry.template;
  if (t.kind === "agent") {
    const taken = new Set(inSpace<AgentRow>(ctx, T.agents).map((a) => a.slug));
    let slug = t.agent.slug;
    for (let n = 2; taken.has(slug); n++) slug = slugify(`${t.agent.slug}-${n}`);
    ctx.db.table<AgentRow>(T.agents).insert({
      id,
      spaceId,
      name: t.agent.name,
      slug,
      job: t.agent.job ?? "",
      instructions: t.agent.instructions ?? "",
      harness: null,
      model: null,
      defaultWorkspaceId: null,
      allowedTools: [],
      skills: [],
      avatarSeed: slug,
      directChat: true,
      isBundled: true,
      bundledVersion: entry.version,
      ...by,
    });
  } else if (t.kind === "skill") {
    ctx.db.table<SkillRow>(T.skills).insert({
      id,
      spaceId,
      ...t.skill,
      isBundled: true,
      bundledVersion: entry.version,
      ...by,
    });
  } else {
    ctx.db.table<AutomationRow>(T.automations).insert({
      id,
      spaceId,
      ...t.automation,
      enabled: false,
      installedBy: entry.pluginId ?? "market",
      marketEntryId: entry.id,
      lastRunAt: null,
      lastRunStatus: null,
      createdAt: now,
      updatedAt: now,
    });
  }
  installs.insert({ id: `${spaceId}:${entryId}`, spaceId, entryId, installedId: id });
  return {
    entry: toDto(
      entry,
      installs.where((i) => i.spaceId === spaceId),
    ),
    kind: entry.kind,
    id,
  };
}

export const routes = [
  route("GET", "/market", (ctx) => {
    const installs = inSpace<MarketInstallRow>(ctx, T.marketInstalls);
    return { items: marketCatalog.map((e) => toDto(e, installs)) };
  }),

  route(
    "POST",
    "/market/:id/install",
    (ctx) => {
      const res = installEntry(ctx, ctx.params.id ?? "");
      if (!res) throw conflict("Already installed in this space");
      return res;
    },
    201,
  ),
];
