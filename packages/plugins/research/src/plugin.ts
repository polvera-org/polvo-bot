// The research plugin: the pipeline stages as tools and automation steps, settings and keys as
// data, health, a free "try the sources" action, and the bundled digest routine.
import {
  definePlugin,
  type Plugin,
  type PluginFacts,
  type PluginHealth,
  type SpaceContext,
} from "@polvo/kernel";

import { bundle, listings } from "./bundle/index.js";
import { httpClients } from "./clients/http.js";
import type { ClientFactory } from "./clients/types.js";
import { parseConfig, settings, SLOTS } from "./config.js";
import { newsSearchUrl } from "./stages/sources.js";
import { errorText } from "./stages/env.js";
import { spaceStore, type Store } from "./store/db.js";
import { buildContributions } from "./tools.js";

export const PLUGIN_ID = "research";

/** Never called: the definitions are read for their names and words only. */
const inert = (): never => {
  throw new Error("not available while the plugin is switched off");
};

/** What the plugins page says about Research, also while it is off. */
export const RESEARCH_FACTS: PluginFacts = {
  abilities: [
    "Search the web and read recent news.",
    "Follow feeds, news and web searches for the topics you choose.",
    "Write a short, sourced digest of what is new, every morning.",
  ],
  needs: [
    "The topics you follow and the sources to read, below.",
    "Optional: an OpenRouter key for summaries and dossiers, and a DeepAPI key for web and social searches.",
  ],
  contributes() {
    const c = buildContributions({
      config: parseConfig({}),
      clients: inert,
      store: inert as unknown as Store,
      now: () => new Date(),
    });
    return {
      harnesses: [],
      channels: [],
      tools: c.tools
        .filter((t) => !t.surface || t.surface.includes("agent"))
        .map((t) => ({ name: t.name, label: t.title, description: t.description })),
      automationNodes: c.nodes.map((n) => ({
        type: n.type,
        kind: n.kind,
        label: n.label,
        description: n.description,
      })),
      bundles: [
        ...(bundle.automations ?? []),
        ...(bundle.agents ?? []),
        ...(bundle.skills ?? []),
      ].map((e) => e.key),
    };
  },
  listings,
};

export interface ResearchPluginOptions {
  /** Outside services. Default: the real HTTP clients. Tests pass fakes. */
  clients?: ClientFactory;
  /** Database access. Default: the space's schema through the shared pool. */
  store?: Store;
  now?: () => Date;
}

const PROBE_LIMIT = 3;

export function createResearchPlugin(o: ResearchPluginOptions = {}): Plugin {
  const clients = o.clients ?? httpClients();
  const store = o.store ?? spaceStore;
  const now = o.now ?? (() => new Date());

  async function health(ctx: SpaceContext): Promise<PluginHealth> {
    const config = parseConfig(ctx.config);
    const [openrouter, deepapi] = await Promise.all([
      ctx.secrets.has(SLOTS.openrouter),
      ctx.secrets.has(SLOTS.deepapi),
    ]);
    const free = config.sources.filter((s) => s.kind === "rss" || s.kind === "gnews").length;
    const web = config.sources.filter((s) => s.kind === "sonar").length;
    const social = config.sources.filter((s) => s.kind === "deepapi").length;
    const detail: Record<string, string> = {
      topics: String(config.topics.length),
      "free sources": String(free),
      "web searches": web ? `${web}${openrouter ? "" : " (skipped: no OpenRouter key)"}` : "0",
      "social searches": social ? `${social}${deepapi ? "" : " (skipped: no DeepAPI key)"}` : "0",
      summaries: openrouter ? "model" : "basic (no OpenRouter key)",
      dossiers: openrouter ? "daily" : "off (no OpenRouter key)",
      thoroughness: config.thoroughness,
    };
    const problems = [...config.problems];
    try {
      const failing = await store.run(ctx.space, ({ sql }) =>
        sql<{ source_key: string; last_error: string }>(
          `select source_key, last_error from rs_sources
            where last_error is not null and (last_ok_at is null or last_ok_at < now() - interval '2 days')
            order by source_key limit 5`,
        ),
      );
      for (const f of failing)
        problems.push(`Source ${f.source_key} has been failing: ${f.last_error.slice(0, 120)}`);
    } catch (err) {
      detail["source status"] = `unknown (${errorText(err).slice(0, 80)})`;
    }
    if (!config.sources.length)
      return {
        status: "unavailable",
        message: "No sources yet. Add feeds or news searches in the settings.",
        detail,
      };
    if (problems.length) return { status: "degraded", message: problems.join(" "), detail };
    return { status: "ok", message: `${config.sources.length} sources configured.`, detail };
  }

  /** Free checks only: a few feeds and news searches, and the DeepAPI balance. No model is called. */
  async function trySources(ctx: SpaceContext): Promise<{ ok: boolean; message: string }> {
    const config = parseConfig(ctx.config);
    const c = await clients({ secrets: ctx.secrets, config, log: ctx.log });
    const signal = AbortSignal.timeout(30_000);
    const lines: string[] = [];
    let failed = 0;
    const probes = config.sources
      .filter((s) => s.kind === "rss" || s.kind === "gnews")
      .slice(0, PROBE_LIMIT);
    for (const s of probes) {
      const url = s.kind === "rss" ? s.url : newsSearchUrl(s.q, config.language, "when:1d");
      try {
        const r = await c.web.get(url, {
          signal,
          maxBytes: 2_000_000,
          accept: "application/rss+xml, application/xml, text/xml",
        });
        if (r.status >= 400) throw new Error(`HTTP ${r.status}`);
        lines.push(`${s.key}: reachable.`);
      } catch (err) {
        failed++;
        lines.push(`${s.key}: ${errorText(err).slice(0, 120)}.`);
      }
    }
    if (!probes.length) lines.push("No free sources to try.");
    if (c.deepapi) {
      try {
        const balance = await c.deepapi.balance(signal);
        lines.push(
          balance === null
            ? "DeepAPI: key set, balance unknown."
            : `DeepAPI: key works, balance $${(balance / 1e6).toFixed(2)}.`,
        );
      } catch (err) {
        failed++;
        lines.push(`DeepAPI: ${errorText(err).slice(0, 120)}.`);
      }
    }
    lines.push(
      c.chat
        ? "OpenRouter: key set (not called by this check)."
        : "OpenRouter: no key; summaries are basic and dossiers are off.",
    );
    return { ok: failed === 0, message: lines.join(" ") };
  }

  return definePlugin({
    manifest: {
      id: PLUGIN_ID,
      name: "Research",
      version: "0.1.0",
      apiVersion: 1,
      icon: "binoculars",
      uses: {
        services: [],
        secrets: [SLOTS.openrouter, SLOTS.deepapi],
        // Plus the hosts of the feeds the owner adds.
        hosts: ["openrouter.ai", "deepapi.co", "news.google.com"],
      },
      summary: "Reads your sources every day and finds the stories that matter for your topics.",
      description:
        "A research pipeline as automation steps: collect from feeds, news and (with keys) web and social searches; summarise; group into stories; find other outlets; score; and once a day write cited dossiers. Comes with the Research digest routine, installed switched off, and Iris, who writes the digest.",
      provides: ["tool_provider", "automation_node", "bundled_content", "ui"],
      settings,
    },
    bundle,
    facts: RESEARCH_FACTS,
    enable(ctx) {
      const config = parseConfig(ctx.config);
      const { tools, nodes } = buildContributions({ config, clients, store, now });
      for (const t of tools) ctx.register.tool(t);
      for (const n of nodes) ctx.register.node(n);
    },
    health,
    async action(ctx, id) {
      if (id === "try") return trySources(ctx);
      return { ok: false, message: `Unknown action "${id}".` };
    },
  });
}

export const researchPlugin = createResearchPlugin();
