// Stage `collect`: every due source, then store with two-layer dedup, then source upkeep.
// Ported from cib `apps/pulse/src/collect/index.ts`, `dedup.ts` and the collect, store and sources
// steps of `pipeline.ts`. One dead source never stops the others: its failure is a status.
import type { Source } from "../config.js";
import { BudgetRefused } from "../spend.js";
import { noNul } from "../text/html.js";
import { PREFIX } from "../text/vec.js";
import { canonicalUrl, urlHash } from "../text/urls.js";
import { add, box, errorText, type Counts, type StageEnv } from "./env.js";
import { collectNews, collectRss, collectSocial, collectSonar, type RawItem } from "./sources.js";

export const NEAR_DUP_COSINE = 0.92;
export const NEAR_DUP_WINDOW_DAYS = 7;
const SOURCE_TIMEOUT_MS = 120_000;
const FREE_CONCURRENCY = 4;

type SourceStatus =
  "ok" | "error" | "timeout" | "skipped_budget" | "skipped_no_key" | "skipped_schedule";

interface SourceResult {
  source: Source;
  status: SourceStatus;
  items: RawItem[];
  error: string | null;
  durationMs: number;
}

/** Index of the 6-hour slot; consecutive slots give consecutive integers (rotation). */
export const slotIndex = (at: Date): number => Math.floor(at.getTime() / 3_600_000 / 6);

/** Which paid sources run in this slot: `perRun` of each list, rotating. Free sources always run. */
export function plan(
  sources: Source[],
  at: Date,
  limits: { webSearchesPerRun: number; socialSearchesPerRun: number },
) {
  const index = slotIndex(at);
  const rotate = <S extends Source>(list: S[], n: number): { due: S[]; later: S[] } => {
    if (n >= list.length) return { due: list, later: [] };
    const start = (index * n) % list.length;
    const due = Array.from({ length: n }, (_, i) => list[(start + i) % list.length]!);
    return { due, later: list.filter((s) => !due.includes(s)) };
  };
  const web = rotate(
    sources.filter((s) => s.kind === "sonar"),
    limits.webSearchesPerRun,
  );
  const social = rotate(
    sources.filter((s) => s.kind === "deepapi"),
    limits.socialSearchesPerRun,
  );
  return {
    free: sources.filter((s) => s.kind === "rss" || s.kind === "gnews"),
    paid: [...web.due, ...social.due],
    later: [...web.later, ...social.later],
  };
}

async function runOne(env: StageEnv, source: Source): Promise<SourceResult> {
  const started = Date.now();
  const result: SourceResult = { source, status: "ok", items: [], error: null, durationMs: 0 };
  const signal = box(env.signal, SOURCE_TIMEOUT_MS);
  try {
    if (source.kind === "sonar" && !env.clients.chat) result.status = "skipped_no_key";
    else if (source.kind === "deepapi" && !env.clients.deepapi) result.status = "skipped_no_key";
    else if (env.meter.refused && (source.kind === "sonar" || source.kind === "deepapi"))
      result.status = "skipped_budget";
    else
      result.items =
        source.kind === "rss"
          ? await collectRss(env, source, signal)
          : source.kind === "gnews"
            ? await collectNews(env, source, signal)
            : source.kind === "sonar"
              ? await collectSonar(env, source, signal)
              : await collectSocial(env, source, signal);
  } catch (err) {
    result.status =
      err instanceof BudgetRefused
        ? "skipped_budget"
        : signal.aborted && !env.signal.aborted
          ? "timeout"
          : "error";
    result.error = errorText(err);
  }
  result.durationMs = Date.now() - started;
  return result;
}

async function pool<E, R>(entries: E[], limit: number, worker: (e: E) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(entries.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, entries.length) }, async () => {
      while (next < entries.length) {
        const i = next++;
        out[i] = await worker(entries[i]!);
      }
    }),
  );
  return out;
}

const embedText = (item: RawItem) =>
  `${PREFIX.document}${item.title ?? ""}\n${item.text.slice(0, 1000)}`;

export async function collect(env: StageEnv, runId: number): Promise<Counts> {
  const counts: Counts = {};
  const at = env.now();
  const planned = plan(env.config.sources, at, env.config.limits);
  // Free sources in parallel; paid ones one by one, so a budget refusal stops the rest.
  const results = [...(await pool(planned.free, FREE_CONCURRENCY, (s) => runOne(env, s)))];
  for (const s of planned.paid) results.push(await runOne(env, s));
  for (const s of planned.later)
    results.push({ source: s, status: "skipped_schedule", items: [], error: null, durationMs: 0 });

  // Source rows first: items point at them.
  const ids = await env.store.upsertResearchSources(
    env.space,
    results.map(({ source: { key, ...config } }) => ({
      sourceKey: key,
      kind: config.kind,
      config,
    })),
  );
  const sourceIds = new Map(results.map((r, i) => [r.source.key, ids[i]!]));

  // Near-duplicate layer: vectors for new web items. No embeddings: store without that layer.
  const entries = results
    .filter((r) => r.status === "ok")
    .flatMap((r) => r.items.map((item) => ({ item, source: r.source })));
  add(counts, "items_seen", entries.length);
  let vecs: (number[] | null)[] = entries.map(() => null);
  const web = entries.map((e, i) => ({ e, i })).filter(({ e }) => e.item.platform === "web");
  if (web.length) {
    try {
      const embedded = await env.clients.embed.embed(
        web.map(({ e }) => embedText(e.item)),
        env.signal,
      );
      vecs = entries.map(() => null);
      web.forEach(({ i }, j) => (vecs[i] = embedded[j] ?? null));
    } catch (err) {
      counts.embeddings_down = 1;
      env.log.warn({ err: errorText(err) }, "embeddings unavailable, near-duplicate check skipped");
    }
  }

  const perSource = new Map<string, { seen: number; fresh: number }>();
  for (const r of results)
    if (r.status === "ok") perSource.set(r.source.key, { seen: r.items.length, fresh: 0 });

  for (const [i, { item, source }] of entries.entries()) {
    try {
      const status = await storeItem(env, {
        item,
        sourceId: sourceIds.get(source.key)!,
        runId,
        vec: vecs[i] ?? null,
      });
      add(counts, status);
      if (status === "new") perSource.get(source.key)!.fresh++;
    } catch (err) {
      if (err instanceof InvalidUrl) add(counts, "invalid_url");
      else {
        add(counts, "store_errors");
        env.log.warn({ err: errorText(err) }, "storing an item failed");
      }
    }
  }

  await env.store.recordResearchSourceResults(
    env.space,
    results.map((r) => {
      const tally = perSource.get(r.source.key) ?? { seen: 0, fresh: 0 };
      add(counts, `sources_${r.status}`);
      return {
        runId,
        sourceId: sourceIds.get(r.source.key)!,
        status: r.status,
        itemsSeen: tally.seen,
        itemsNew: tally.fresh,
        durationMs: r.durationMs,
        error: r.error,
        mark:
          r.status === "ok"
            ? null
            : r.status === "error" || r.status === "timeout"
              ? (r.error ?? r.status)
              : undefined,
      };
    }),
  );
  return counts;
}

class InvalidUrl extends Error {}

/** One item: `new`, `dup_url` (same canonical URL) or `dup_near` (same text, another URL). */
function storeItem(
  env: StageEnv,
  o: { item: RawItem; sourceId: number; runId: number; vec: number[] | null },
): Promise<"new" | "dup_url" | "dup_near"> {
  let canonical: string;
  try {
    canonical = canonicalUrl(o.item.url);
  } catch {
    throw new InvalidUrl(o.item.url);
  }
  return env.store.storeResearchItem(env.space, {
    item: {
      urlCanonical: canonical,
      urlHash: urlHash(canonical),
      platform: o.item.platform,
      title: noNul(o.item.title),
      text: noNul(o.item.text),
      author: noNul(o.item.author),
      publishedAt: o.item.publishedAt ? new Date(o.item.publishedAt) : null,
      lang: o.item.lang,
      raw: o.item.raw ?? null,
      sourceId: o.sourceId,
      topic: o.item.topic,
      region: o.item.region,
      firstRunId: o.runId,
    },
    runId: o.runId,
    metrics: o.item.metrics ?? null,
    vec: o.vec,
    model: env.clients.embed.model,
    nearDup: { minSimilarity: NEAR_DUP_COSINE, days: NEAR_DUP_WINDOW_DAYS },
  });
}
