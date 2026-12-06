import {
  MAIN_AGENT_REF,
  applyUpdateInput,
  automationInput,
  automationPatch,
  automationGraphSchema,
  describeSchedule,
  installBundledInput,
  nextScheduleSlot,
  runNowInput,
  stepDecisionInput,
  type AutomationDto,
  type AutomationEdge,
  type AutomationNode,
  type AutomationNodeInput,
  type AutomationNodeType,
  type AutomationSource,
  type AutomationUpdatePreview,
  type BundledAutomationDto,
  type EditorCatalog,
  type GraphIssue,
} from "@polvo/shared";

import { bundledAgents, bundledAutomations } from "../fixtures/automations-bundled";
import { fullEditorCatalog } from "../fixtures/automations-catalog";
import { researchDigestBundle } from "../fixtures/automations";
import { githubNodeTypes } from "../fixtures/github";
import { AUTOMATION, OWNER } from "../fixtures/ids";
import { coreNodeTypes, pluginManifests } from "../fixtures/plugins";
import { HttpError, invalid, notFound, parse, route, type MockContext } from "../http";
import {
  strip,
  T,
  type AgentRow,
  type AutomationRow,
  type AutomationRunRow,
  type ThreadRow,
  type WorkspaceRow,
} from "../types";
import { cancelRun, decide, settleOrphans, startRun } from "./automations-run";
import { isRunnable, validateGraph } from "./automations-validate";
import { enabledPlugins } from "./plugins";
import { mainAgentForRoutine } from "./market";
import { byNewest, getInSpace, inSpace } from "./util";

// ---------- the catalog this space sees ----------

/** The time zone schedules run in: the space's on the server, the browser's in the mock. */
export const mockTimeZone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};

/** The editor catalog with only the step types and tools of plugins switched on in this space. */
export function catalogFor(ctx: MockContext): EditorCatalog {
  const on = enabledPlugins(ctx);
  // Core and the starter catalog are always on; the Research and Slack plugins per space.
  const has = (pluginId: string) => pluginId === "core" || on.has(pluginId);
  const tools = fullEditorCatalog.tools.filter((t) => has(t.pluginId));
  return {
    ...fullEditorCatalog,
    timeZone: mockTimeZone(),
    unavailable: pluginManifests
      .filter((m) => m.provides.includes("automation_node") && !on.has(m.id))
      .map((m) => ({
        pluginId: m.id,
        pluginName: m.name,
        reason: `Switch ${m.name} on in Settings, under Plugins, to use its steps.`,
      })),
    // GitHub's step types come from the shared schemas (`fixtures/github.ts`), not the generator.
    nodeTypes: [...fullEditorCatalog.nodeTypes, ...githubNodeTypes()].filter((n) =>
      has(n.pluginId),
    ),
    tools,
    presets: fullEditorCatalog.presets.filter(
      (p) => p.type !== "core.call_tool" || tools.some((t) => t.name === p.config.tool),
    ),
  };
}

function validationEnv(ctx: MockContext) {
  const space = ctx.space();
  const agents = new Set(inSpace<AgentRow>(ctx, T.agents).map((a) => a.id));
  const workspaces = new Set(
    ctx.db
      .table<WorkspaceRow>(T.workspaces)
      .where((w) => w.spaceId === space)
      .map((w) => w.id),
  );
  return {
    catalog: catalogFor(ctx),
    pluginName: (id: string) => pluginManifests.find((m) => m.id === id)?.name,
    agentExists: (id: string) => agents.has(id),
    workspaceExists: (id: string) => workspaces.has(id),
  };
}

const issuesOf = (ctx: MockContext, g: { nodes: unknown[]; edges: unknown[] }): GraphIssue[] =>
  validateGraph({ nodes: g.nodes, edges: g.edges }, validationEnv(ctx));

// ---------- where an installed automation came from ----------

/** The original a plugin shipped, kept per installed copy (a table of its own, made on first use). */
interface SourceRow {
  id: string; // the automation's id
  spaceId: string;
  plugin: string;
  key: string;
  installedVersion: number;
  name: string;
  nodes: AutomationNode[];
  edges: AutomationEdge[];
}
const SOURCES = "automationSources";

/** The graph without what does not count as an edit (where steps sit on the canvas). */
const content = (g: { name: string; nodes: AutomationNode[]; edges: AutomationEdge[] }) =>
  JSON.stringify({
    name: g.name,
    nodes: g.nodes.map(({ position: _p, kind: _k, ...n }) => n),
    edges: g.edges.map((e) => ({ s: e.source, p: e.sourcePort ?? "out", t: e.target })),
  });

function sourceRow(ctx: MockContext, row: AutomationRow): SourceRow | null {
  const table = ctx.db.table<SourceRow>(SOURCES);
  const found = table.get(row.id);
  if (found) return found;
  // The fixture digest was installed before this table existed: record its original lazily.
  if (row.id === AUTOMATION.digest) {
    const agentId = row.nodes.find((n) => n.type === "core.prompt_agent")?.config.agentId;
    const g = researchDigestBundle.graph(typeof agentId === "string" ? agentId : "");
    return table.insert({
      id: row.id,
      spaceId: row.spaceId,
      plugin: researchDigestBundle.pluginId,
      key: researchDigestBundle.key,
      installedVersion: 1,
      name: researchDigestBundle.name,
      nodes: g.nodes,
      edges: g.edges,
    });
  }
  return null;
}

function latestVersion(ctx: MockContext, src: SourceRow): number | null {
  if (src.plugin === "research")
    return enabledPlugins(ctx).has("research") ? researchDigestBundle.version : null;
  return bundledAutomations.find((b) => b.key === src.key)?.version ?? null;
}

function sourceOf(ctx: MockContext, row: AutomationRow): AutomationSource | null {
  const src = sourceRow(ctx, row);
  if (!src) return null;
  const latest = latestVersion(ctx, src);
  return {
    plugin: src.plugin,
    key: src.key,
    installedVersion: src.installedVersion,
    latestVersion: latest,
    edited: content(row) !== content(src),
    updateAvailable: latest !== null && latest > src.installedVersion,
  };
}

// ---------- the view (AutomationView, flat) ----------

function triggerSummary(row: Pick<AutomationRow, "nodes">, catalog: EditorCatalog): string {
  const trigger = row.nodes.find(
    (n) => catalog.nodeTypes.find((t) => t.type === n.type)?.kind === "trigger",
  );
  if (!trigger) return "No trigger yet";
  const c = trigger.config;
  switch (trigger.type) {
    case "core.schedule":
      return typeof c.at === "string" ? describeSchedule(c.at) : "Schedule";
    case "core.manual":
      return "Runs when started by hand";
    case "slack.message":
      return [
        "Message on Slack",
        typeof c.place === "string" && c.place ? `in ${c.place}` : "",
        typeof c.contains === "string" && c.contains ? `containing "${c.contains}"` : "",
      ]
        .filter(Boolean)
        .join(" ");
    default:
      return catalog.nodeTypes.find((t) => t.type === trigger.type)?.label ?? "Trigger";
  }
}

const cutLine = (text: string, max = 90) => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

/** One line on how a run went: why it stopped, what it waits for, or what it came to. */
function runSummary(run: AutomationRunRow): string | null {
  if (run.missedReason) return run.missedReason;
  const failed = run.nodes.find((n) => n.status === "failed" && n.error);
  if (failed?.error) return cutLine(failed.error);
  if (run.nodes.some((n) => n.status === "waiting" && n.waitingFor === "approval"))
    return "Waiting for your OK";
  if (run.status === "running") return "Working on it";
  const done = [...run.nodes].reverse().filter((n) => n.status === "succeeded");
  const withSummary = done.find((n) => n.summary);
  if (withSummary?.summary) return cutLine(withSummary.summary);
  const text = done
    .map((n) => (n.output as { text?: unknown } | undefined)?.text)
    .find((t): t is string => typeof t === "string" && t !== "");
  return text ? cutLine(text.split("\n")[0] ?? text) : null;
}

/** Why it cannot run, if it cannot: a plugin that is off, or errors to fix. */
function disabledReason(
  ctx: MockContext,
  row: AutomationRow,
  issues: GraphIssue[],
  catalog: EditorCatalog,
): AutomationDto["disabledReason"] {
  const errors = issues.filter((i) => i.severity === "error");
  if (errors.length === 0) return null;
  for (const n of row.nodes) {
    if (catalog.nodeTypes.some((t) => t.type === n.type)) continue;
    const pluginId = n.type.split(".")[0] ?? "";
    const name = pluginManifests.find((m) => m.id === pluginId)?.name;
    if (name && !enabledPlugins(ctx).has(pluginId))
      return {
        kind: "needs_plugin",
        text: `Needs ${name} turned on`,
        pluginId,
        pluginName: name,
        fixes: errors.length,
      };
  }
  return {
    kind: "needs_fix",
    text: errors.length === 1 ? "1 thing to fix" : `${errors.length} things to fix`,
    fixes: errors.length,
  };
}

function view(ctx: MockContext, row: AutomationRow): AutomationDto {
  const issues = issuesOf(ctx, row);
  const mine = ctx.db
    .table<AutomationRunRow>(T.automationRuns)
    .where((r) => r.automationId === row.id)
    .sort((x, y) => y.startedAt.localeCompare(x.startedAt));
  const waiting = mine.find(
    (r) =>
      r.status === "running" &&
      r.nodes.some((n) => n.status === "waiting" && n.waitingFor === "approval"),
  );
  const thread = ctx.db.table<ThreadRow>(T.threads).where((t) => t.automationId === row.id)[0];
  const catalog = catalogFor(ctx);
  const schedule = row.nodes.find((n) => n.type === "core.schedule");
  const next =
    row.enabled && schedule && typeof schedule.config.at === "string"
      ? nextScheduleSlot(schedule.config.at, new Date())
      : null;
  return {
    ...strip(row),
    dailyCapMicrousd: row.dailyCapMicrousd ?? null,
    version: row.version ?? 1,
    issues,
    runnable: isRunnable(issues),
    triggerSummary: triggerSummary(row, catalog),
    nextRunAt: next ? next.toISOString() : null,
    timeZone: mockTimeZone(),
    source: sourceOf(ctx, row),
    disabledReason: disabledReason(ctx, row, issues, catalog),
    offReason: null,
    threadId: thread?.id ?? null,
    lastRunId: mine[0]?.id ?? null,
    lastRunSummary: mine[0] ? runSummary(mine[0]) : null,
    waitingRunId: waiting?.id ?? null,
  };
}

/** Refuses a graph with errors where the save rule says so. */
function refuse(issues: GraphIssue[], message: string): never {
  throw invalid(message, { reason: "invalid_graph", issues });
}

const SWITCH_ON_REFUSED =
  "It cannot be switched on while it has problems. Fix what is marked, or save it switched off for now.";

/** Fills `kind` from the catalog (whatever was sent), as the API does on the way out. */
function withKinds(
  ctx: MockContext,
  nodes: (AutomationNode | AutomationNodeInput)[],
): AutomationNode[] {
  const catalog = catalogFor(ctx);
  return nodes.map((n) => ({
    ...n,
    label: n.label ?? "",
    kind: catalog.nodeTypes.find((t) => t.type === n.type)?.kind ?? n.kind ?? "action",
  }));
}

// ---------- ready-made automations ----------

function bundledList(ctx: MockContext): BundledAutomationDto[] {
  const space = ctx.space();
  const installed = ctx.db.table<SourceRow>(SOURCES).where((s) => s.spaceId === space);
  const autos = new Set(inSpace<AutomationRow>(ctx, T.automations).map((a) => a.id));
  const idOf = (key: string) => installed.find((s) => s.key === key && autos.has(s.id))?.id ?? null;
  const out: BundledAutomationDto[] = bundledAutomations.map((b) => ({
    pluginId: "bundles",
    key: b.key,
    version: b.version,
    name: b.name,
    summary: b.summary,
    whenOn: b.whenOn,
    installedId: idOf(b.key),
    needsSetup: false,
    nodes: b.graph.nodes,
    edges: b.graph.edges,
  }));
  if (enabledPlugins(ctx).has("research")) {
    const g = researchDigestBundle.graph(researchDigestBundle.agentKey);
    out.push({
      pluginId: researchDigestBundle.pluginId,
      key: researchDigestBundle.key,
      version: researchDigestBundle.version,
      name: researchDigestBundle.name,
      summary: researchDigestBundle.summary,
      whenOn: researchDigestBundle.whenOn,
      installedId:
        idOf(researchDigestBundle.key) ?? (autos.has(AUTOMATION.digest) ? AUTOMATION.digest : null),
      needsSetup: false,
      nodes: g.nodes,
      edges: g.edges,
    });
  }
  if (enabledPlugins(ctx).has("github")) {
    out.push({
      pluginId: "github",
      key: "github/review-resolve-prs",
      version: 1,
      name: "Review and fix issues",
      summary: "Reads new issues on a repository and opens a fix for the small ones.",
      whenOn: "When an issue is opened on the repository, the Fixer reads it and opens a pull request.",
      installedId: null,
      needsSetup: true,
      nodes: [
        {
          id: "when",
          type: "core.manual",
          label: "Run",
          config: { repo: { $param: "repo" } },
          position: { x: 0, y: 0 },
          kind: "trigger",
        },
      ],
      edges: [],
    });
  }
  return out;
}

/** The agent a bundled key stands for in this space; installing adds it when it is missing. */
function agentForKey(ctx: MockContext, key: string): string {
  const space = ctx.space();
  const agents = inSpace<AgentRow>(ctx, T.agents);
  if (key === researchDigestBundle.agentKey) {
    const researcher = agents.find((a) => a.name === "Researcher");
    if (researcher) return researcher.id;
  }
  const bundled = bundledAgents.find((a) => a.key === key);
  const name = bundled?.name ?? key.split("/").pop() ?? "Helper";
  const existing = agents.find((a) => a.name.toLowerCase() === name.toLowerCase());
  if (existing) return existing.id;
  const now = ctx.now();
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return ctx.db.table<AgentRow>(T.agents).insert({
    id: ctx.uuid(),
    spaceId: space,
    name,
    slug,
    job: bundled?.summary ?? "A ready-made teammate",
    instructions: `You are ${name}. ${bundled?.summary ?? ""}`.trim(),
    harness: null,
    model: null,
    defaultWorkspaceId: null,
    allowedTools: [],
    skills: [],
    avatarSeed: bundled?.avatarSeed ?? slug,
    directChat: true,
    traits: [],
    credentialIds: [],
    perRunLimitUsd: null,
    weeklyLimitUsd: null,
    isBundled: true,
    bundledVersion: "1",
    createdByKind: "user",
    createdById: OWNER.id,
    createdAt: now,
    updatedAt: now,
  }).id;
}

function install(ctx: MockContext, key: string): AutomationRow {
  const entry = bundledList(ctx).find((b) => b.key === key);
  if (!entry) throw notFound("Ready-made automation");
  // A step that asks the main agent keeps the reference. As the API's `bundleDeps`, the same
  // steps as an add from the Market: a space with none gets the lead, made the main agent (Can
  // lead on), and the main agent gets the routine's skills.
  if (
    entry.nodes.some((n) => n.type === "core.prompt_agent" && n.config.agentId === MAIN_AGENT_REF)
  )
    mainAgentForRoutine(ctx, entry.key);
  const map = (nodes: AutomationNode[]) =>
    nodes.map((n) =>
      n.type === "core.prompt_agent" &&
      typeof n.config.agentId === "string" &&
      n.config.agentId !== MAIN_AGENT_REF
        ? { ...n, config: { ...n.config, agentId: agentForKey(ctx, n.config.agentId) } }
        : n,
    );
  const nodes = withKinds(ctx, map(entry.nodes));
  const now = ctx.now();
  const row = ctx.db.table<AutomationRow>(T.automations).insert({
    id: ctx.uuid(),
    spaceId: ctx.space(),
    name: entry.name,
    description: entry.summary,
    // Installed switched off (AUTO-19): the owner switches it on.
    enabled: false,
    nodes,
    edges: entry.edges,
    installedBy: entry.pluginId,
    marketEntryId: null,
    lastRunAt: null,
    lastRunStatus: null,
    createdAt: now,
    updatedAt: now,
    dailyCapMicrousd: null,
    version: 1,
  });
  ctx.db.table<SourceRow>(SOURCES).insert({
    id: row.id,
    spaceId: row.spaceId,
    plugin: entry.pluginId,
    key: entry.key,
    installedVersion: entry.version,
    name: entry.name,
    nodes,
    edges: entry.edges,
  });
  return row;
}

// ---------- routes ----------

const get = (ctx: MockContext) =>
  getInSpace<AutomationRow>(ctx, T.automations, ctx.params.id ?? "", "Automation");

const sameGraph = (
  a: Pick<AutomationRow, "nodes" | "edges">,
  b: Pick<AutomationRow, "nodes" | "edges">,
) =>
  JSON.stringify({ n: a.nodes.map(({ position: _p, ...n }) => n), e: a.edges }) ===
  JSON.stringify({ n: b.nodes.map(({ position: _p, ...n }) => n), e: b.edges });

export const routes = [
  route("GET", "/automations", (ctx) => ({
    items: inSpace<AutomationRow>(ctx, T.automations)
      .sort(byNewest)
      .map((r) => view(ctx, r)),
  })),

  /** Older, simpler list of step types (kept for screens that read it). */
  route("GET", "/automations/node-types", (ctx) => {
    const on = enabledPlugins(ctx);
    const types: AutomationNodeType[] = [...coreNodeTypes];
    for (const m of pluginManifests) if (on.has(m.id)) types.push(...m.contributes.automationNodes);
    return { items: types };
  }),

  /** `EditorCatalog`: what the editor draws its steps, forms and reference picker from. */
  route("GET", "/automations/catalog", (ctx) => catalogFor(ctx)),

  /** Checks a graph without saving it. */
  route("POST", "/automations/validate", (ctx) => {
    const g = parse(automationGraphSchema, ctx.body);
    return { issues: issuesOf(ctx, g) };
  }),

  route("GET", "/automations/bundled", (ctx) => ({ items: bundledList(ctx) })),

  route(
    "POST",
    "/automations/bundled/install",
    (ctx) => {
      const { key, pluginId } = parse(installBundledInput, ctx.body);
      const entry = bundledList(ctx).find(
        (b) => b.key === key && (pluginId === undefined || b.pluginId === pluginId),
      );
      if (entry?.needsSetup)
        throw new HttpError(
          "conflict",
          "This one is set up per repository. Switch it on for a repository in the plugin's settings.",
        );
      if (entry?.installedId) {
        const row = ctx.db.table<AutomationRow>(T.automations).get(entry.installedId);
        if (row) return view(ctx, row);
      }
      return view(ctx, install(ctx, key));
    },
    201,
  ),

  route("GET", "/automations/:id", (ctx) => view(ctx, get(ctx))),

  route("GET", "/automations/:id/update-preview", (ctx): AutomationUpdatePreview => {
    const row = get(ctx);
    const src = sourceRow(ctx, row);
    const source = sourceOf(ctx, row);
    if (!src || !source) throw notFound("Original");
    const before = new Map(
      src.nodes.map((n) => [n.id, content({ name: "", nodes: [n], edges: [] })]),
    );
    const after = new Map(
      row.nodes.map((n) => [n.id, content({ name: "", nodes: [n], edges: [] })]),
    );
    return {
      source,
      current: { name: row.name, description: row.description, nodes: row.nodes, edges: row.edges },
      incoming: { name: src.name, description: "", nodes: src.nodes, edges: src.edges },
      // Read as "from the original to now": what the owner added, removed and changed.
      diff: {
        added: [...after.keys()].filter((id) => !before.has(id)),
        removed: [...before.keys()].filter((id) => !after.has(id)),
        changed: [...after.keys()].filter(
          (id) => before.has(id) && before.get(id) !== after.get(id),
        ),
        edgesChanged:
          content({ name: "", nodes: [], edges: src.edges }) !==
          content({ name: "", nodes: [], edges: row.edges }),
      },
    };
  }),

  route(
    "POST",
    "/automations",
    (ctx) => {
      const v = parse(automationInput, ctx.body);
      const nodes = withKinds(ctx, v.nodes);
      const issues = issuesOf(ctx, { nodes, edges: v.edges });
      if (v.enabled && !isRunnable(issues)) refuse(issues, SWITCH_ON_REFUSED);
      const now = ctx.now();
      const row = ctx.db.table<AutomationRow>(T.automations).insert({
        ...v,
        nodes,
        id: ctx.uuid(),
        spaceId: ctx.space(),
        installedBy: null,
        marketEntryId: null,
        lastRunAt: null,
        lastRunStatus: null,
        createdAt: now,
        updatedAt: now,
        dailyCapMicrousd: v.dailyCapMicrousd ?? null,
        version: 1,
      });
      return view(ctx, row);
    },
    201,
  ),

  route("PATCH", "/automations/:id", (ctx) => {
    const a = get(ctx);
    const { nodes: sent, ...v } = parse(automationPatch, ctx.body);
    const next: AutomationRow = {
      ...a,
      ...v,
      ...(sent ? { nodes: withKinds(ctx, sent) } : {}),
    };
    // Save rule: errors may be saved while off (a draft); never switched on, never while on.
    if (next.enabled) {
      const issues = issuesOf(ctx, next);
      if (!isRunnable(issues))
        refuse(
          issues,
          a.enabled && v.enabled !== true
            ? "It is switched on, so it can only be saved without problems. Fix what is marked, or switch it off first."
            : SWITCH_ON_REFUSED,
        );
    }
    const changedGraph = !sameGraph(a, next);
    const row = ctx.db.table<AutomationRow>(T.automations).update(a.id, {
      ...v,
      ...(sent ? { nodes: next.nodes } : {}),
      ...(changedGraph ? { version: (a.version ?? 1) + 1 } : {}),
      updatedAt: ctx.now(),
    });
    return view(ctx, row ?? a);
  }),

  route("DELETE", "/automations/:id", (ctx) => {
    const a = get(ctx);
    for (const r of ctx.db
      .table<AutomationRunRow>(T.automationRuns)
      .where((r) => r.automationId === a.id))
      cancelRun(ctx, r.id);
    ctx.db.table<AutomationRow>(T.automations).remove(a.id);
    ctx.db.table<AutomationRunRow>(T.automationRuns).removeWhere((r) => r.automationId === a.id);
    ctx.db.table<SourceRow>(SOURCES).remove(a.id);
    return undefined;
  }),

  /** A copy, switched off, made by hand. */
  route(
    "POST",
    "/automations/:id/duplicate",
    (ctx) => {
      const a = get(ctx);
      const now = ctx.now();
      const row = ctx.db.table<AutomationRow>(T.automations).insert({
        ...a,
        id: ctx.uuid(),
        name: `${a.name} (copy)`.slice(0, 120),
        enabled: false,
        installedBy: null,
        marketEntryId: null,
        lastRunAt: null,
        lastRunStatus: null,
        createdAt: now,
        updatedAt: now,
        version: 1,
      });
      return view(ctx, row);
    },
    201,
  ),

  /** Takes the plugin's version (the mock keeps one version: the original). */
  route("POST", "/automations/:id/update", (ctx) => {
    const a = get(ctx);
    const { force } = parse(applyUpdateInput, ctx.body ?? {});
    const src = sourceRow(ctx, a);
    const source = sourceOf(ctx, a);
    if (!src || !source) throw notFound("Original");
    if (source.edited && !force)
      throw new HttpError(
        "conflict",
        `"${a.name}" was changed after it was installed. Updating replaces those changes with the plugin's version. Look at the difference first, then update on purpose.`,
        { reason: "edited" },
      );
    const row = ctx.db.table<AutomationRow>(T.automations).update(a.id, {
      name: src.name,
      nodes: src.nodes,
      edges: src.edges,
      version: (a.version ?? 1) + 1,
      updatedAt: ctx.now(),
    });
    if (source.latestVersion !== null)
      ctx.db.table<SourceRow>(SOURCES).update(a.id, { installedVersion: source.latestVersion });
    return view(ctx, row ?? a);
  }),

  route(
    "POST",
    "/automations/:id/run",
    (ctx) => {
      const a = get(ctx);
      const { note } = parse(runNowInput, ctx.body ?? {});
      settleOrphans(ctx, a.id);
      const issues = issuesOf(ctx, a);
      if (!isRunnable(issues))
        refuse(
          issues,
          "It cannot run while it has problems. Fix what is marked, save, then try again.",
        );
      const busy = ctx.db
        .table<AutomationRunRow>(T.automationRuns)
        .where((r) => r.automationId === a.id && (r.status === "running" || r.status === "queued"));
      if (busy.length > 0)
        throw new HttpError(
          "conflict",
          "It is already running. Wait for that run to finish, or stop it.",
        );
      return strip(
        startRun(ctx, a, catalogFor(ctx), { name: OWNER.name, ...(note ? { note } : {}) }),
      );
    },
    201,
  ),

  route("GET", "/automations/:id/runs", (ctx) => {
    const a = get(ctx);
    settleOrphans(ctx, a.id);
    return {
      items: inSpace<AutomationRunRow>(ctx, T.automationRuns)
        .filter((r) => r.automationId === a.id)
        .sort((x, y) => y.startedAt.localeCompare(x.startedAt))
        .map(strip),
    };
  }),

  route("GET", "/automation-runs/:id", (ctx) => {
    const run = getInSpace<AutomationRunRow>(
      ctx,
      T.automationRuns,
      ctx.params.id ?? "",
      "Automation run",
    );
    settleOrphans(ctx, run.automationId);
    return strip(ctx.db.table<AutomationRunRow>(T.automationRuns).get(run.id) ?? run);
  }),

  /** The owner's yes or no to a step that waits ("Wait for my OK", or a step that goes out). */
  route("POST", "/automation-runs/:id/steps/:nodeId/decision", (ctx) => {
    const run = getInSpace<AutomationRunRow>(
      ctx,
      T.automationRuns,
      ctx.params.id ?? "",
      "Automation run",
    );
    const { decision } = parse(stepDecisionInput, ctx.body);
    const a = ctx.db.table<AutomationRow>(T.automations).get(run.automationId);
    if (!a) throw notFound("Automation");
    if (!decide(ctx, run.id, ctx.params.nodeId ?? "", decision, catalogFor(ctx)))
      throw new HttpError("conflict", "That step is not waiting for you any more.");
    return strip(ctx.db.table<AutomationRunRow>(T.automationRuns).get(run.id) ?? run);
  }),

  /** A new run of the automation as it is now (the mock does not keep earlier results). */
  route(
    "POST",
    "/automation-runs/:id/retry",
    (ctx) => {
      const old = getInSpace<AutomationRunRow>(
        ctx,
        T.automationRuns,
        ctx.params.id ?? "",
        "Automation run",
      );
      if (old.status === "running" || old.status === "queued" || old.status === "succeeded")
        throw new HttpError(
          "conflict",
          "Only a run that failed or was stopped can be retried. Use Run it now for a fresh run.",
        );
      const a = ctx.db.table<AutomationRow>(T.automations).get(old.automationId);
      if (!a) throw notFound("Automation");
      const issues = issuesOf(ctx, a);
      if (!isRunnable(issues))
        refuse(issues, `"${a.name}" cannot run as it is now. Fix what is marked, then try again.`);
      const fresh = startRun(ctx, a, catalogFor(ctx), { name: OWNER.name });
      ctx.db.table<AutomationRunRow>(T.automationRuns).update(fresh.id, { retryOf: old.id });
      return strip(ctx.db.table<AutomationRunRow>(T.automationRuns).get(fresh.id) ?? fresh);
    },
    201,
  ),

  route("POST", "/automation-runs/:id/cancel", (ctx) => {
    const run = getInSpace<AutomationRunRow>(
      ctx,
      T.automationRuns,
      ctx.params.id ?? "",
      "Automation run",
    );
    cancelRun(ctx, run.id);
    return strip(ctx.db.table<AutomationRunRow>(T.automationRuns).get(run.id) ?? run);
  }),
];
