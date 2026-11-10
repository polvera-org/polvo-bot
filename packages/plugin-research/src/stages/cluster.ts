// Stage `cluster`: theme clusters, then stories. Ported from cib `apps/pulse/src/cluster.ts`
// (online clustering with running-mean centroids, topic fit) and `packages/research/src/stories.ts`
// (items about one event become one story; social posts join as reactions).
import {
  addStoryItems,
  createCluster,
  createStory,
  nearestClusters,
  updateCluster,
  updateItem,
  upsertEmbedding,
} from "@polvo/db/research";

import { BudgetRefused } from "../spend.js";
import { dbNow } from "../store/db.js";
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
  const { rows, since } = await env.store.run(env.space, async (h) => ({
    since: new Date((await dbNow(h)).getTime() - CLUSTER_WINDOW_DAYS * 86_400_000),
    rows: await h.sql<{ id: string; enrichment: Enrichment }>(
      `select id, enrichment from rs_items
        where enrichment is not null and duplicate_of is null and cluster_id is null
          and first_seen_at >= now() - make_interval(days => $1)
        order by first_seen_at, id limit 500`,
      [OPEN_WINDOW_DAYS],
    ),
  }));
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
    const itemId = Number(row.id);
    await env.store.tx(env.space, async ({ db }) => {
      await upsertEmbedding(db, itemId, embed.model, vec);
      const fit = topicVecs.length ? Math.max(...topicVecs.map((t) => cosine(vec, t))) : null;
      const [near] = await nearestClusters(db, vec, { since, limit: 1 });
      let clusterId: number;
      if (near && 1 - near.distance >= CLUSTER_COSINE) {
        clusterId = near.cluster.id;
        await updateCluster(db, clusterId, {
          centroid: runningMean(near.cluster.centroid, near.cluster.nItems, vec),
          nItems: near.cluster.nItems + 1,
        });
      } else {
        clusterId = (
          await createCluster(db, { label: row.enrichment.topic_label, centroid: vec, nItems: 1 })
        ).id;
        add(counts, "clusters_created");
      }
      await updateItem(db, itemId, { clusterId, brandFit: fit });
    });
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
    } catch {
      vecs = null;
    }
    const bare = states.filter((s) => !s.vecs.length).slice(-MAX_EXISTING_EMBEDS);
    if (vecs && bare.length) {
      try {
        const sv = await opts.embed(bare.map((s) => embedInput(s.title)));
        if (sv.length === bare.length) bare.forEach((s, i) => s.vecs.push(sv[i]!));
      } catch {
        /* those stories match on URL and headline only */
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
  const { items, open } = await env.store.run(env.space, async ({ sql }) => {
    const items = await sql<{
      id: string;
      url: string;
      title: string | null;
      text: string | null;
      platform: string;
    }>(
      `select i.id, i.url_canonical as url, i.title, i.text, i.platform from rs_items i
        where i.duplicate_of is null and i.first_seen_at >= now() - make_interval(days => $1)
          and not exists (select 1 from rs_story_items si where si.item_id = i.id)
        order by i.first_seen_at, i.id limit 1000`,
      [UNSTORIED_DAYS],
    );
    const rows = await sql<{
      id: string;
      title: string;
      url: string | null;
      item_title: string | null;
    }>(
      `select s.id, s.title, i.url_canonical as url, i.title as item_title
         from rs_stories s
         left join rs_story_items si on si.story_id = s.id
         left join rs_items i on i.id = si.item_id
        where s.status = 'open' and s.last_seen >= now() - make_interval(days => $1)
        order by s.id`,
      [OPEN_WINDOW_DAYS],
    );
    const byId = new Map<number, StoryState>();
    for (const r of rows) {
      const id = Number(r.id);
      let s = byId.get(id);
      if (!s)
        byId.set(id, (s = { id, title: r.title, urls: new Set(), titles: [r.title], vecs: [] }));
      if (r.url) s.urls.add(urlKey(r.url));
      if (r.item_title) s.titles.push(r.item_title);
    }
    return { items: items.map((r) => ({ ...r, id: Number(r.id) })), open: [...byId.values()] };
  });
  add(counts, "story_items", items.length);
  if (!items.length) return;
  const sameStoryAs = sameStoryLlm(env);
  const { states, assignments, asks } = await clusterItems(items, open, {
    embed: (texts) => env.clients.embed.embed(texts, env.signal),
    ...(sameStoryAs ? { sameStoryAs } : {}),
  });
  if (asks) add(counts, "same_story_checks", asks);
  await env.store.tx(env.space, async ({ db, sql }) => {
    const touched = [...new Set(assignments.map((a) => a.state))];
    for (const si of touched) {
      const s = states[si]!;
      if (s.id !== null) continue;
      s.id = (await createStory(db, { title: s.title.slice(0, 300) })).id;
      add(counts, "stories_created");
    }
    for (const si of touched) {
      const s = states[si]!;
      const mine = assignments.filter((a) => a.state === si);
      await addStoryItems(
        db,
        s.id!,
        mine.map((a) => ({ itemId: a.itemId, role: a.role })),
      );
      add(counts, "stories_attached", mine.length);
    }
    await sql("update rs_stories set last_seen = now() where id = any($1::bigint[])", [
      touched.map((si) => states[si]!.id),
    ]);
  });
}

export async function cluster(env: StageEnv): Promise<Counts> {
  const counts: Counts = {};
  await themeClusters(env, counts);
  await stories(env, counts);
  return counts;
}
