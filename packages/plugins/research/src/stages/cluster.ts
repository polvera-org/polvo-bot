// Stage `cluster`: theme clusters, then stories. Ported from cib `apps/pulse/src/cluster.ts`
// (online clustering with running-mean centroids, topic fit) and `packages/research/src/stories.ts`
// (items about one event become one story; social posts join as reactions).
import type { Logger } from "@polvo/kernel";

import { BudgetRefused } from "../spend.js";
import { fence, parseJsonObject } from "../text/prompt.js";
import { cosine, PREFIX, runningMean } from "../text/vec.js";
import { isSocialPlatform, mutualOverlap, urlKey } from "../text/urls.js";
import type { Enrichment } from "./enrich.js";
import { ENRICH_MODEL } from "./enrich.js";
import { add, ESTIMATE, type Counts, type StageEnv } from "./env.js";

export const CLUSTER_COSINE = 0.8;
export const CLUSTER_WINDOW_DAYS = 28;
export const SAME_HEADLINE = 0.75;
export const MERGE_COSINE = 0.82;
export const ASK_COSINE = 0.7;
export const MAX_ASKS = 80;
const MAX_EXISTING_EMBEDS = 800;
const OPEN_WINDOW_DAYS = 7;
const UNSTORIED_DAYS = 2;

/** Text embedded for clustering: summary, label and entities. */
export function clusterText(e: Pick<Enrichment, "summary" | "topic_label" | "entities">): string {
  const entities = Object.values(e.entities ?? {})
    .flat()
    .join(", ");
  return `${PREFIX.clustering}${e.summary}\n${e.topic_label}\n${entities}`;
}

/** Whether the embedder can judge topic fit. The free local one cannot: fit stays unknown. */
const judgesFit = (model: string) => !model.startsWith("local-");

async function themeClusters(env: StageEnv, counts: Counts): Promise<void> {
  const since = new Date(Date.now() - CLUSTER_WINDOW_DAYS * 86_400_000);
  const rows = (await env.store.unclusteredItems(env.space, {
    days: OPEN_WINDOW_DAYS,
    limit: 500,
  })) as { id: number; enrichment: Enrichment }[];
  if (!rows.length) return;
  const embed = env.clients.embed;
  // An unreachable embedding service fails the step, so its retries apply.
  const vecs = await embed.embed(
    rows.map((r) => clusterText(r.enrichment)),
    env.signal,
  );
  const topicVecs =
    judgesFit(embed.model) && env.config.topics.length
      ? await embed.embed(
          env.config.topics.map((t) => `${PREFIX.query}${t.description}`),
          env.signal,
        )
      : [];
  for (const [i, row] of rows.entries()) {
    const vec = vecs[i]!;
    const fit = topicVecs.length ? Math.max(...topicVecs.map((t) => cosine(vec, t))) : null;
    const { created } = await env.store.clusterResearchItem(env.space, {
      itemId: row.id,
      model: embed.model,
      vec,
      fit,
      label: row.enrichment.topic_label,
      since,
      minCosine: CLUSTER_COSINE,
      merge: runningMean,
    });
    if (created) add(counts, "clusters_created");
    add(counts, "clustered");
  }
}

// ── Stories ─────────────────────────────────────────────────────────────────

export interface StoryItem {
  id: number;
  url: string;
  title: string | null;
  text?: string | null;
  platform: string;
}

export interface StoryState {
  /** Database id; null for a story made in this pass. */
  id: number | null;
  title: string;
  urls: Set<string>;
  titles: string[];
  vecs: number[][];
}

export type SameStoryAs = (a: string, b: string) => Promise<boolean>;

const headlineOf = (item: StoryItem): string =>
  item.title?.trim() || item.text?.trim().slice(0, 140) || "";
const embedInput = (headline: string): string => `${PREFIX.clustering}${headline}`;

/**
 * Pure clustering of items into stories: same URL, then near-identical headline, then embedding
 * similarity, then (in the grey zone) an optional "same event?" question. `existing` is mutated.
 */
export async function clusterItems(
  items: StoryItem[],
  existing: StoryState[],
  opts: {
    embed?: (texts: string[]) => Promise<number[][]>;
    sameStoryAs?: SameStoryAs;
    maxAsks?: number;
    log?: Pick<Logger, "warn">;
  } = {},
): Promise<{
  states: StoryState[];
  assignments: { itemId: number; state: number; role: "source" | "reaction" }[];
  asks: number;
}> {
  const states = existing;
  const assignments: { itemId: number; state: number; role: "source" | "reaction" }[] = [];
  const usable = items.filter((it) => headlineOf(it));
  let asks = 0;
  let vecs: number[][] | null = null;
  if (opts.embed && usable.length) {
    try {
      vecs = await opts.embed(usable.map((it) => embedInput(headlineOf(it))));
      if (vecs.length !== usable.length) vecs = null;
    } catch (err) {
      opts.log?.warn({ err }, "embeddings unavailable, stories match on URL and headline only");
      vecs = null;
    }
    const bare = states.filter((s) => !s.vecs.length).slice(-MAX_EXISTING_EMBEDS);
    if (vecs && bare.length) {
      try {
        const sv = await opts.embed(bare.map((s) => embedInput(s.title)));
        if (sv.length === bare.length) bare.forEach((s, i) => s.vecs.push(sv[i]!));
      } catch (err) {
        // Those stories match on URL and headline only.
        opts.log?.warn({ err }, "embeddings of existing stories unavailable");
      }
    }
  }
  for (const [i, item] of usable.entries()) {
    const headline = headlineOf(item);
    const url = urlKey(item.url);
    const vec = vecs?.[i] ?? null;
    let target = states.findIndex((s) => s.urls.has(url));
    if (target === -1)
      target = states.findIndex((s) =>
        s.titles.some((t) => mutualOverlap(headline, t) >= SAME_HEADLINE),
      );
    if (target === -1 && vec) {
      let best = -1;
      let bestSim = 0;
      for (const [si, s] of states.entries()) {
        const sim = Math.max(0, ...s.vecs.map((v) => cosine(vec, v)));
        if (sim > bestSim) {
          best = si;
          bestSim = sim;
        }
      }
      if (best !== -1 && bestSim >= MERGE_COSINE) target = best;
      else if (
        best !== -1 &&
        bestSim >= ASK_COSINE &&
        opts.sameStoryAs &&
        asks < (opts.maxAsks ?? MAX_ASKS)
      ) {
        asks++;
        let same = false;
        try {
          same = await opts.sameStoryAs(states[best]!.title, headline);
        } catch (err) {
          if (err instanceof BudgetRefused) opts.sameStoryAs = undefined;
          same = false;
        }
        if (same) target = best;
      }
    }
    if (target === -1) {
      states.push({ id: null, title: headline, urls: new Set(), titles: [], vecs: [] });
      target = states.length - 1;
    }
    const state = states[target]!;
    state.urls.add(url);
    state.titles.push(headline);
    if (vec) state.vecs.push(vec);
    assignments.push({
      itemId: item.id,
      state: target,
      role: isSocialPlatform(item.platform) ? "reaction" : "source",
    });
  }
  return { states, assignments, asks };
}

function sameStoryLlm(env: StageEnv): SameStoryAs | undefined {
  const chat = env.clients.chat;
  if (!chat) return undefined;
  return async (a, b) => {
    const f = fence();
    const content = await env.meter.paid("same-story check", ESTIMATE.sameStory, async () => {
      const r = await chat.chat({
        model: ENRICH_MODEL,
        maxTokens: 60,
        temperature: 0,
        timeoutMs: 30_000,
        signal: env.signal,
        messages: [
          {
            role: "system",
            content:
              'You compare two news headlines. Answer ONLY JSON: {"same":true|false}. "same" is true only when both report the same specific event, not merely the same topic.',
          },
          { role: "user", content: `${f.preamble}\n${f.block("headlines", { a, b })}` },
        ],
      });
      return { value: r.content, costMicrousd: r.costMicrousd };
    });
    return parseJsonObject(content)?.same === true;
  };
}

async function stories(env: StageEnv, counts: Counts): Promise<void> {
  const found = await env.store.storyCandidates(env.space, {
    itemDays: UNSTORIED_DAYS,
    openDays: OPEN_WINDOW_DAYS,
  });
  const items = found.items;
  const byId = new Map<number, StoryState>();
  for (const r of found.open) {
    let s = byId.get(r.id);
    if (!s)
      byId.set(
        r.id,
        (s = { id: r.id, title: r.title, urls: new Set(), titles: [r.title], vecs: [] }),
      );
    if (r.url) s.urls.add(urlKey(r.url));
    if (r.itemTitle) s.titles.push(r.itemTitle);
  }
  const open = [...byId.values()];
  add(counts, "story_items", items.length);
  if (!items.length) return;
  const sameStoryAs = sameStoryLlm(env);
  const { states, assignments, asks } = await clusterItems(items, open, {
    embed: (texts) => env.clients.embed.embed(texts, env.signal),
    ...(sameStoryAs ? { sameStoryAs } : {}),
    log: env.log,
  });
  if (asks) add(counts, "same_story_checks", asks);
  const touched = [...new Set(assignments.map((a) => a.state))];
  const ids = await env.store.attachStoryItems(
    env.space,
    touched.map((si) => ({
      storyId: states[si]!.id,
      title: states[si]!.title.slice(0, 300),
      items: assignments
        .filter((a) => a.state === si)
        .map((a) => ({ itemId: a.itemId, role: a.role })),
    })),
  );
  touched.forEach((si, i) => {
    const s = states[si]!;
    if (s.id === null) add(counts, "stories_created");
    s.id = ids[i]!;
    add(counts, "stories_attached", assignments.filter((a) => a.state === si).length);
  });
}

export async function cluster(env: StageEnv): Promise<Counts> {
  const counts: Counts = {};
  await themeClusters(env, counts);
  await stories(env, counts);
  return counts;
}
