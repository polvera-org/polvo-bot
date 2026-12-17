import {
  ORCHESTRATION_DEFAULTS,
  spaceSettingsPatch,
  budgetPatch,
  CREDENTIAL_PROXY_PROVIDERS,
  CREDENTIAL_PROXY_SPECS,
  credentialCreateInput,
  credentialUpdateInput,
  matchCredentialProxyProvider,
  readGithubAddress,
  workspaceCreateInput,
  workspacePatchInput,
  type AboutDto,
  type IsolationReportDto,
  type TrustedHostsDto,
  type BudgetDto,
  type CredentialProxyConfig,
  type HarnessCheck,
  type SpaceSettingsDto,
  type WorkspaceBranchesDto,
} from "@polvo/shared";

import { K } from "../fixtures/ids";
import { monthlySpendUsd, spaceTimezones } from "../fixtures/settings";
import { fid } from "../ids";
import { conflict, HttpError, invalid, notFound, parse, route, type MockContext } from "../http";
import {
  strip,
  T,
  type AgentRow,
  type BudgetRow,
  type CredentialRow,
  type RunRow,
  type SpaceRow,
  type WorkspaceRow,
} from "../types";
import { byNewest, getInSpace, inSpace, items } from "./util";

/** The demo's one folder that is not a git repository: it has no branches. */
const PLAIN_FOLDERS = new Set([fid(K.workspace, 202)]);
export const isPlainFolder = (ws: Pick<WorkspaceRow, "id">) => PLAIN_FOLDERS.has(ws.id);

/** The branches every demo repository has, besides its default. */
const DEMO_BRANCHES = ["main", "dev", "staging", "release/0.3"];

/**
 * How far a demo folder is from a base: level with its default, and a fixed few commits behind
 * any other (so picking another base shows a count).
 */
export function behindOf(ws: Pick<WorkspaceRow, "defaultBranch">, base: string | null): number {
  if (!base || base === ws.defaultBranch) return 0;
  return [...base].reduce((n, c) => n + c.charCodeAt(0), 0) % 40 + 1;
}

function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const PROXIED_PROVIDERS = CREDENTIAL_PROXY_PROVIDERS.map(
  (p) => CREDENTIAL_PROXY_SPECS[p].label,
).join(" or ");

/**
 * The real API's refusals of proxy settings (#330, #406, `settings.routes.ts`), in its words: none
 * on a plugin's key or a key of no provider, and no route that manages a provider account (whole
 * segments, any case). `kept`: the settings are the stored ones.
 */
function proxyRefusal(
  key: Pick<CredentialRow, "pluginId" | "type" | "allowedHosts">,
  proxy: CredentialProxyConfig | null | undefined,
  o: { kept?: boolean } = {},
): void {
  if (!proxy) return;
  if (key.pluginId !== null)
    throw invalid("A plugin's key is used by its plugin only, so it takes no proxy settings.");
  const provider = matchCredentialProxyProvider(key);
  if (!provider)
    throw invalid(
      `Only a key for ${PROXIED_PROVIDERS} goes through polvo's proxy, and this key's type or domains are not one: ` +
        (o.kept ? "remove its proxy settings first (proxy: null)." : "it takes no proxy settings."),
    );
  const spec = CREDENTIAL_PROXY_SPECS[provider];
  const blocked = (proxy.allowedRoutes ?? []).filter((r) => {
    const path = r
      .slice(r.indexOf(" ") + 1)
      .toLowerCase()
      .replace(/\/{2,}/g, "/");
    return spec.blockedPathPrefixes.some((raw) => {
      const prefix = raw.toLowerCase();
      return path === prefix || path.startsWith(`${prefix}/`);
    });
  });
  if (blocked.length > 0)
    throw invalid(
      `Routes that manage the account or its billing cannot be enabled on a ${spec.label} key: ${blocked.join(", ")}.`,
    );
}

/** Limits are stored; the month's spend is added up from the runs. */
function budgetOf(ctx: MockContext): BudgetDto {
  const spaceId = ctx.space();
  const row = ctx.db.table<BudgetRow>(T.budgets).get(spaceId);
  const month = ctx.now().slice(0, 7);
  const runs = inSpace<RunRow>(ctx, T.runs).filter((r) => r.createdAt.startsWith(month));
  const perAgent = new Map<string, number>();
  for (const a of inSpace<AgentRow>(ctx, T.agents)) {
    if (monthlySpendUsd[a.id]) perAgent.set(a.id, monthlySpendUsd[a.id] ?? 0);
  }
  for (const r of runs) perAgent.set(r.agentId, (perAgent.get(r.agentId) ?? 0) + (r.costUsd ?? 0));
  const round = (n: number) => Math.round(n * 100) / 100;
  const byAgent = [...perAgent]
    .map(([agentId, usd]) => ({ agentId, spentUsd: round(usd) }))
    .sort((a, b) => b.spentUsd - a.spentUsd);
  return {
    monthlyLimitUsd: row?.monthlyLimitUsd ?? null,
    perRunLimitUsd: row?.perRunLimitUsd ?? null,
    spentThisMonthUsd: round(byAgent.reduce((sum, a) => sum + a.spentUsd, 0)),
    estimated: runs.some((r) => r.costUsd === null),
    byAgent,
  };
}

/** Claude Code ready, Cursor installed but signed out: the sample install. */
const DEMO_PROGRAMS: HarnessCheck[] = [
  { id: "claude", name: "Claude Code", installed: true, version: "2.4.1", ready: true, hint: null },
  {
    id: "cursor",
    name: "Cursor CLI",
    installed: true,
    version: "1.9.0",
    ready: false,
    hint: "Run cursor-agent login in a terminal, then check again.",
  },
];

/** The orchestration numbers are absent on rows saved before them: the defaults apply. */
type SpaceSettingsRow = {
  id: string;
  spaceId: string;
  timezone: string;
  /** The stored main agent (`default_agent_id`); read through `mainAgentIdOf`. */
  mainAgentId?: string | null;
} & Partial<Limits>;
const SPACE_SETTINGS = "space-settings";

type Limits = Required<Omit<SpaceSettingsDto, "timezone" | "mainAgentId">>;
const LIMIT_DEFAULTS: Limits = { ...ORCHESTRATION_DEFAULTS, protectProduction: true };

/** The space's merge limits and child cap, with their defaults. */
export function orchestrationLimits(ctx: MockContext): Limits {
  const row = ctx.db.table<SpaceSettingsRow>(SPACE_SETTINGS).get(ctx.space());
  return {
    mergeMaxLines: row?.mergeMaxLines ?? LIMIT_DEFAULTS.mergeMaxLines,
    mergeMaxFiles: row?.mergeMaxFiles ?? LIMIT_DEFAULTS.mergeMaxFiles,
    mergeMaxConflictFiles: row?.mergeMaxConflictFiles ?? LIMIT_DEFAULTS.mergeMaxConflictFiles,
    maxChildren: row?.maxChildren ?? LIMIT_DEFAULTS.maxChildren,
    protectProduction: row?.protectProduction ?? LIMIT_DEFAULTS.protectProduction,
  };
}

/**
 * As the API's `getMainAgent`: the stored agent while the space has it with direct chat on, else
 * the oldest agent with Can lead and direct chat, else null.
 */
export function mainAgentIdOf(ctx: MockContext): string | null {
  const stored = ctx.db.table<SpaceSettingsRow>(SPACE_SETTINGS).get(ctx.space())?.mainAgentId;
  const agents = inSpace<AgentRow>(ctx, T.agents);
  if (stored && agents.some((a) => a.id === stored && a.directChat)) return stored;
  const leads = agents
    .filter((a) => a.canLead && a.directChat)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  return leads[0]?.id ?? null;
}

/** Stores the space's main agent, as `POST /agents/:id/main` and setup do. */
export function storeMainAgent(ctx: MockContext, agentId: string): void {
  const spaceId = ctx.space();
  const table = ctx.db.table<SpaceSettingsRow>(SPACE_SETTINGS);
  const row = table.get(spaceId);
  table.insert({
    id: spaceId,
    spaceId,
    timezone: spaceTimezones[spaceId] ?? "UTC",
    ...row,
    mainAgentId: agentId,
  });
}

function spaceSettingsOf(ctx: MockContext): SpaceSettingsDto {
  const spaceId = ctx.space();
  const row = ctx.db.table<SpaceSettingsRow>(SPACE_SETTINGS).get(spaceId);
  return {
    timezone: row?.timezone ?? spaceTimezones[spaceId] ?? "UTC",
    ...orchestrationLimits(ctx),
    mainAgentId: mainAgentIdOf(ctx),
  };
}

/** Workspaces, credentials, the budget and "about": the Settings domain. */
export const routes = [
  route("GET", "/budget", (ctx) => budgetOf(ctx)),

  route("PATCH", "/budget", (ctx) => {
    const v = parse(budgetPatch, ctx.body);
    const spaceId = ctx.space();
    const table = ctx.db.table<BudgetRow>(T.budgets);
    const row = table.get(spaceId) ?? {
      id: spaceId,
      spaceId,
      monthlyLimitUsd: null,
      perRunLimitUsd: null,
    };
    table.insert({ ...row, ...v });
    return budgetOf(ctx);
  }),

  route("GET", "/space/settings", (ctx) => spaceSettingsOf(ctx)),

  route("PATCH", "/space/settings", (ctx) => {
    const spaceId = ctx.space();
    const v = parse(spaceSettingsPatch, ctx.body);
    if (v.timezone && !isTimeZone(v.timezone)) throw invalid("That time zone is not known.");
    const current = spaceSettingsOf(ctx);
    const table = ctx.db.table<SpaceSettingsRow>(SPACE_SETTINGS);
    // The resolved main agent is not stored: only `storeMainAgent` writes it.
    const mainAgentId = table.get(spaceId)?.mainAgentId ?? null;
    table.insert({
      id: spaceId,
      spaceId,
      ...current,
      ...v,
      timezone: v.timezone ?? current.timezone,
      mainAgentId,
    });
    return spaceSettingsOf(ctx);
  }),

  // Host-level: archive a space. The last one cannot go.
  route("POST", "/spaces/:id/archive", (ctx) => {
    const spaces = ctx.db.table<SpaceRow>(T.spaces);
    const space = spaces.get(ctx.params.id ?? "");
    if (!space) throw notFound("Space");
    if (spaces.all().length < 2) throw conflict("You need at least one space.");
    spaces.remove(space.id);
    return undefined;
  }),

  route("POST", "/workspaces/:id/check", (ctx) => {
    const ws = getInSpace<WorkspaceRow>(ctx, T.workspaces, ctx.params.id ?? "", "Workspace");
    const where = ws.source.kind === "path" ? ws.source.path : ws.source.url;
    if (ws.status === "ready") return { ok: true, message: null, fix: null };
    if (ws.status === "cloning")
      return {
        ok: false,
        message: "polvo is still copying it over.",
        fix: "Give it a minute and check again.",
      };
    return {
      ok: false,
      message: ws.source.kind === "path" ? `There is no folder at ${where}.` : `Couldn't reach ${where}.`,
      fix:
        ws.source.kind === "path"
          ? "Check the folder is still there, or remove this workspace."
          : "Check the address and your connection, or remove this workspace.",
    };
  }),

  // Host-level: the programs the pretend machine has (the sample install's pair). "Check again"
  // finds the same; the first-run screens play the other machines (`/__mock/fresh-install`).
  route("GET", "/programs", () => ({ items: DEMO_PROGRAMS })),

  // Host-level: the same for every space.
  route("GET", "/about", (): AboutDto => ({
    version: "0.1.0-demo",
    build: null,
    isolation: "none",
    host: "This browser",
    demo: true,
  })),

  // Host-level: the demo has no walls to test and no computer to give, so it says so.
  route("GET", "/instance/isolation", (): IsolationReportDto => ({
    status: "not_applicable",
    ran: false,
    ranAt: null,
    passed: false,
    probeUid: null,
    reason: "The demo runs in your browser: there are no walls to test.",
    lines: [],
    computerLines: [],
    computerOn: false,
  })),

  // Host-level: the demo's configuration names no trusted host.
  route("GET", "/instance/trusted-hosts", (): TrustedHostsDto => ({ items: [] })),

  route("GET", "/workspaces", (ctx) =>
    items(inSpace<WorkspaceRow>(ctx, T.workspaces).sort((a, b) => a.name.localeCompare(b.name))),
  ),

  route(
    "POST",
    "/workspaces",
    (ctx) => {
      const v = parse(workspaceCreateInput, ctx.body);
      if (v.source.kind === "path" && ctx.db.table<SpaceRow>(T.spaces).get(ctx.space())?.role === "member")
        throw new HttpError("forbidden", "Only the space's owner can add a folder from this computer.");
      // Like the API (#627): a GitHub address clones over HTTPS; one that names no repository is refused.
      const github = v.source.kind === "clone" ? readGithubAddress(v.source.url) : null;
      if (github && "problem" in github) throw invalid(github.problem);
      const now = ctx.now();
      const row = ctx.db.table<WorkspaceRow>(T.workspaces).insert({
        ...v,
        ...(github ? { source: { kind: "clone" as const, url: github.cloneUrl } } : {}),
        id: ctx.uuid(),
        spaceId: ctx.space(),
        status: v.source.kind === "clone" ? "cloning" : "ready",
        createdAt: now,
        updatedAt: now,
      });
      if (row.status === "cloning")
        ctx.later(2500, () =>
          ctx.db
            .table<WorkspaceRow>(T.workspaces)
            .update(row.id, { status: "ready", updatedAt: ctx.now() }),
        );
      return strip(row);
    },
    201,
  ),

  /** A folder's branches, its default first. Never an agent's own (`agent/*`). */
  route("GET", "/workspaces/:id/branches", (ctx): WorkspaceBranchesDto => {
    const ws = getInSpace<WorkspaceRow>(ctx, T.workspaces, ctx.params.id ?? "", "Workspace");
    if (isPlainFolder(ws)) throw new HttpError("conflict", "This folder is not a git repository", { reason: "not_git" });
    if (ws.status === "cloning") throw new HttpError("conflict", "This folder is still being copied", { reason: "not_ready" });
    const q = ctx.query.get("q") ?? "";
    const limit = Number(ctx.query.get("limit") ?? 50) || 50;
    const names = [...new Set([ws.defaultBranch, ...DEMO_BRANCHES])].filter((b) => b.startsWith(q));
    return {
      defaultBranch: ws.defaultBranch,
      items: names.slice(0, limit).map((name, i) => ({
        name,
        sha: `${ws.id}:${name}`.replace(/[^0-9a-f]/g, "").padEnd(40, "0").slice(0, 40),
        committedAt: new Date(Date.parse(ws.updatedAt) - i * 86_400_000).toISOString(),
      })),
      fetchedAt: ctx.now(),
    };
  }),

  route("PATCH", "/workspaces/:id", (ctx) => {
    const ws = getInSpace<WorkspaceRow>(ctx, T.workspaces, ctx.params.id ?? "", "Workspace");
    const v = parse(workspacePatchInput, ctx.body);
    // As the API: a git folder's target branch must be one its remote has (#227).
    const branch = v.defaultBranch;
    const checked = branch !== undefined && branch !== ws.defaultBranch && !isPlainFolder(ws) && ws.status === "ready";
    if (checked && !DEMO_BRANCHES.includes(branch))
      throw new HttpError(
        "validation_error",
        `"${ws.name}" has no branch "${branch}" on its remote. Make the branch there first, or pick one it has.`,
        { reason: "branch_not_found" },
      );
    // An empty check command is saved as none, as the API does.
    const checkCommand = v.checkCommand === undefined ? {} : { checkCommand: v.checkCommand || null };
    return {
      ...strip(
        ctx.db
          .table<WorkspaceRow>(T.workspaces)
          .update(ws.id, { ...v, ...checkCommand, updatedAt: ctx.now() }) ?? ws,
      ),
      warning: null,
    };
  }),

  route("DELETE", "/workspaces/:id", (ctx) => {
    const ws = getInSpace<WorkspaceRow>(ctx, T.workspaces, ctx.params.id ?? "", "Workspace");
    ctx.db.table<WorkspaceRow>(T.workspaces).remove(ws.id);
    const agents = ctx.db.table<AgentRow>(T.agents);
    for (const a of inSpace<AgentRow>(ctx, T.agents))
      if (a.defaultWorkspaceId === ws.id) agents.update(a.id, { defaultWorkspaceId: null });
    return undefined;
  }),

  route("GET", "/credentials", (ctx) =>
    items(inSpace<CredentialRow>(ctx, T.credentials).sort(byNewest)),
  ),

  route(
    "POST",
    "/credentials",
    (ctx) => {
      // The secret is validated like the real API, then dropped: the mock never keeps it.
      const { secret: _secret, ...v } = parse(credentialCreateInput, ctx.body);
      proxyRefusal(v, v.proxy);
      const now = ctx.now();
      return strip(
        ctx.db.table<CredentialRow>(T.credentials).insert({
          ...v,
          proxy: v.proxy ?? null,
          id: ctx.uuid(),
          spaceId: ctx.space(),
          lastUsedAt: null,
          createdAt: now,
          updatedAt: now,
        }),
      );
    },
    201,
  ),

  route("PATCH", "/credentials/:id", (ctx) => {
    const cred = getInSpace<CredentialRow>(ctx, T.credentials, ctx.params.id ?? "", "Credential");
    const { secret: _secret, ...v } = parse(credentialUpdateInput, ctx.body);
    // As the API: domains and settings are checked together, so moving a key onto a provider's
    // domains checks the routes it already lists.
    if (v.allowedHosts !== undefined || v.proxy !== undefined)
      proxyRefusal(
        { ...cred, allowedHosts: v.allowedHosts ?? cred.allowedHosts },
        v.proxy !== undefined ? v.proxy : cred.proxy,
        { kept: v.proxy === undefined },
      );
    return strip(
      ctx.db.table<CredentialRow>(T.credentials).update(cred.id, { ...v, updatedAt: ctx.now() }) ??
        cred,
    );
  }),

  route("DELETE", "/credentials/:id", (ctx) => {
    const cred = getInSpace<CredentialRow>(ctx, T.credentials, ctx.params.id ?? "", "Credential");
    ctx.db.table<CredentialRow>(T.credentials).remove(cred.id);
    return undefined;
  }),
];
