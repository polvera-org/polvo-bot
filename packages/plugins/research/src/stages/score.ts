// Stage `score`: a signal score per theme cluster, and the run's top-10 snapshot (`rs_signals`).
// Ported from cib `apps/pulse/src/signal.ts`, `snapshot.ts` and `clusterCoverage` in
// `apps/pulse/src/research.ts`. Score = 0.15 velocity + 0.15 traction + 0.15 novelty + 0.30 fit
// + 0.25 coverage; velocity and traction are percentile ranks among the candidates.
import type { ScoreReads } from "@polvo/db";

import { outletDomain } from "../text/urls.js";
import type { Enrichment } from "./enrich.js";
import type { Counts, StageEnv } from "./env.js";

export const WEIGHTS = Object.freeze({
  velocity: 0.15,
  traction: 0.15,
  novelty: 0.15,
  fit: 0.3,
  coverage: 0.25,
});
export const FIT_GATE = 0.35;
export const FIT_CEILING = 0.75;
export const ACTIVE_HOURS = 72;
export const VELOCITY_WINDOW_HOURS = 24;
export const TOP_N = 10;
export const COVERAGE_FULL = 4;
const PILLAR_BONUS = 0.05;
const HOUR = 3_600_000;

type MetricCounts = { views?: unknown; likes?: unknown; comments?: unknown; shares?: unknown };
type Observation = MetricCounts & { observedAt: string | Date };
type Traction = { kind: "rate" | "proxy"; value: number };

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const n = (x: unknown): number =>
  typeof x === "number" && Number.isFinite(x) ? x : Number(x) || 0;

/** views × 0.01 + likes + 2 × comments + 3 × shares. */
export const engagement = (m: MetricCounts): number =>
  n(m.views) * 0.01 + n(m.likes) + 2 * n(m.comments) + 3 * n(m.shares);

const hasMetrics = (m: MetricCounts) =>
  (["views", "likes", "comments", "shares"] as const).some(
    (k) => m[k] !== null && m[k] !== undefined,
  );

/** Two observations: engagement gained per hour. One: a first-sight guess. None: null. */
export function itemTraction(observations: Observation[], ageHours: number): Traction | null {
  const obs = observations
    .filter(hasMetrics)
    .sort((a, b) => new Date(b.observedAt).getTime() - new Date(a.observedAt).getTime());
  const [latest, previous] = obs;
  if (latest && previous) {
    const hours =
      (new Date(latest.observedAt).getTime() - new Date(previous.observedAt).getTime()) / HOUR;
    if (hours <= 0) return { kind: "rate", value: 0 };
    return { kind: "rate", value: Math.max(0, engagement(latest) - engagement(previous)) / hours };
  }
  if (latest)
    return {
      kind: "proxy",
      value: (Math.log1p(engagement(latest)) / (Math.max(0, ageHours) + 2)) * 0.5,
    };
  return null;
}

export function clusterTraction(tractions: (Traction | null)[]): number {
  let rates = 0;
  let proxies = 0;
  for (const t of tractions) {
    if (!t) continue;
    if (t.kind === "rate") rates += t.value;
    else proxies += t.value;
  }
  return Math.log1p(rates) + proxies;
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    // ignore: not a URL, so the text itself stands for the host
    return url;
  }
};

/** log1p(distinct sources) + 0.5 × log1p(extra outlets) over members first seen in the window. */
export function velocityRaw(
  members: { seenAt: Date; sourceId: number | null; urlCanonical: string }[],
  windowStart: Date,
): number {
  const recent = members.filter((m) => m.seenAt >= windowStart);
  const sources = new Set(recent.map((m) => m.sourceId)).size;
  const outlets = new Set(recent.map((m) => hostOf(m.urlCanonical))).size;
  return Math.log1p(sources) + 0.5 * Math.log1p(Math.max(0, outlets - sources));
}

/** (1 - max cosine to older clusters) × exp(-age in days / 7). */
export const noveltyRaw = (maxCosine: number | null, ageDays: number): number =>
  (1 - clamp(maxCosine ?? 0, 0, 1)) * Math.exp(-Math.max(0, ageDays) / 7);

/** Percentile rank in 0..1, ties averaged; a single value ranks 0.5. */
export function percentileRanks(values: number[]): number[] {
  const count = values.length;
  if (count === 1) return [0.5];
  return values.map((v) => {
    const less = values.filter((x) => x < v).length;
    const equal = values.filter((x) => x === v).length;
    return (less + (equal - 1) / 2) / (count - 1);
  });
}

export const rescaleFit = (fitRaw: number) =>
  clamp((fitRaw - FIT_GATE) / (FIT_CEILING - FIT_GATE), 0, 1);

export interface Candidate {
  clusterId: number;
  eligible: boolean;
  velocity: number;
  traction: number;
  novelty: number;
  fit: number;
  coverage: number;
  storyId: number | null;
  label: string | null;
  headline: string;
  itemIds: number[];
}

export interface Scored extends Candidate {
  score: number;
  components: {
    velocity: number;
    traction: number;
    novelty: number;
    fit: number;
    coverage: number;
    raw: { velocity: number; traction: number; novelty: number; fit: number; coverage: number };
  };
}

/** Pure scoring: drops ineligible and off-topic clusters, ranks the rest, best first. */
export function score(candidates: Candidate[]): Scored[] {
  const kept = candidates.filter((c) => c.eligible && c.fit >= FIT_GATE);
  const velocity = percentileRanks(kept.map((c) => c.velocity));
  const traction = percentileRanks(kept.map((c) => c.traction));
  return kept
    .map((c, i) => {
      const components = {
        velocity: velocity[i]!,
        traction: traction[i]!,
        novelty: clamp(c.novelty, 0, 1),
        fit: rescaleFit(c.fit),
        coverage: clamp(c.coverage, 0, 1),
        raw: {
          velocity: c.velocity,
          traction: c.traction,
          novelty: c.novelty,
          fit: c.fit,
          coverage: c.coverage,
        },
      };
      const total =
        WEIGHTS.velocity * components.velocity +
        WEIGHTS.traction * components.traction +
        WEIGHTS.novelty * components.novelty +
        WEIGHTS.fit * components.fit +
        WEIGHTS.coverage * components.coverage;
      return { ...c, score: total, components };
    })
    .sort((a, b) => b.score - a.score || a.clusterId - b.clusterId);
}

// ── Reads ───────────────────────────────────────────────────────────────────

interface Member {
  itemId: number;
  clusterId: number;
  isDup: boolean;
  sourceId: number | null;
  urlCanonical: string;
  seenAt: Date;
  publishedAt: Date | null;
  enrichment: Enrichment | null;
  fit: number | null;
}

const reliability = (seen: number, corroborated: number) => (corroborated + 1) / (seen + 2);

/** Coverage 0..1 per cluster: its best story, over distinct outlets weighted by learned reliability. */
async function coverageOf(
  reads: ScoreReads,
  clusterIds: number[],
): Promise<Map<number, { coverage: number; storyId: number }>> {
  const out = new Map<number, { coverage: number; storyId: number }>();
  if (!clusterIds.length) return out;
  const rows = await reads.storyLinks(clusterIds);
  const domainsOf = (r: (typeof rows)[number]) =>
    [...r.domains, ...r.urls.map(outletDomain)].filter(Boolean).map(outletDomain);
  const all = [...new Set(rows.flatMap(domainsOf))];
  const stats = new Map<string, { weight: number; seen: number; corroborated: number }>();
  for (const r of await reads.sourceStats(all))
    stats.set(r.domain, { weight: r.weight, seen: r.seen, corroborated: r.corroborated });
  for (const r of rows) {
    let total = 0;
    for (const d of new Set(domainsOf(r))) {
      const s = stats.get(d) ?? { weight: 1, seen: 0, corroborated: 0 };
      total += s.weight * (0.5 + reliability(s.seen, s.corroborated));
    }
    const coverage = Math.min(1, total / COVERAGE_FULL);
    const id = r.clusterId;
    if (!out.has(id) || coverage > out.get(id)!.coverage)
      out.set(id, { coverage, storyId: r.storyId });
  }
  return out;
}

export async function scoreClusters(
  reads: ScoreReads,
  at: Date,
  topicIds: string[],
): Promise<Scored[]> {
  const clusters = await reads.clusters({
    activeSince: new Date(at.getTime() - ACTIVE_HOURS * HOUR),
    noveltyFrom: new Date(at.getTime() - 28 * 24 * HOUR),
    noveltyTo: new Date(at.getTime() - ACTIVE_HOURS * HOUR),
  });
  if (!clusters.length) return [];
  const ids = clusters.map((c) => c.id);
  const members: Member[] = (await reads.members(ids)).map((r) => ({
    itemId: r.itemId,
    clusterId: r.clusterId,
    isDup: r.isDup,
    sourceId: r.sourceId,
    urlCanonical: r.urlCanonical,
    seenAt: r.firstSeenAt,
    publishedAt: r.publishedAt,
    enrichment: (r.enrichment as Enrichment | null) ?? null,
    fit: r.brandFit,
  }));
  const canonicalIds = [...new Set(members.filter((m) => !m.isDup).map((m) => m.itemId))];
  const metrics = new Map<number, Observation[]>();
  for (const r of await reads.latestMetrics(canonicalIds)) {
    if (!metrics.has(r.itemId)) metrics.set(r.itemId, []);
    metrics.get(r.itemId)!.push({
      observedAt: r.observedAt,
      views: r.views,
      likes: r.likes,
      comments: r.comments,
      shares: r.shares,
    });
  }
  const coverage = await coverageOf(reads, ids);

  const candidates: Candidate[] = clusters.map((c) => {
    const id = c.id;
    const mine = members.filter((m) => m.clusterId === id);
    const items = mine
      .filter((m) => !m.isDup)
      .map((m) => ({
        ...m,
        traction: itemTraction(
          metrics.get(m.itemId) ?? [],
          (at.getTime() - (m.publishedAt ?? m.seenAt).getTime()) / HOUR,
        ),
      }));
    const quality = items.filter(
      (m) => m.enrichment && !m.enrichment.is_promo && m.enrichment.quality >= 1,
    );
    const fits = items.map((m) => m.fit).filter((f): f is number => f !== null);
    let fit = topicIds.length && fits.length ? fits.reduce((a, b) => a + b, 0) / fits.length : 1;
    const onTopic = items.filter((m) =>
      m.enrichment?.topic_ids?.some((t) => topicIds.includes(t)),
    ).length;
    if (topicIds.length && fits.length && onTopic > items.length / 2)
      fit = Math.min(1, fit + PILLAR_BONUS);
    const tv = (m: { traction: Traction | null }) =>
      m.traction
        ? m.traction.kind === "rate"
          ? Math.log1p(m.traction.value)
          : m.traction.value
        : 0;
    const ranked = quality
      .slice()
      .sort(
        (a, b) =>
          tv(b) - tv(a) || b.enrichment!.quality - a.enrichment!.quality || a.itemId - b.itemId,
      );
    const best = quality
      .slice()
      .sort(
        (a, b) =>
          b.enrichment!.quality - a.enrichment!.quality || tv(b) - tv(a) || a.itemId - b.itemId,
      )[0];
    const cov = coverage.get(id);
    return {
      clusterId: id,
      label: c.label,
      eligible: quality.length > 0,
      velocity: velocityRaw(mine, new Date(at.getTime() - VELOCITY_WINDOW_HOURS * HOUR)),
      traction: clusterTraction(items.map((m) => m.traction)),
      novelty: noveltyRaw(c.novelty, (at.getTime() - c.firstSeenAt.getTime()) / (24 * HOUR)),
      fit,
      coverage: cov?.coverage ?? 0,
      storyId: cov?.storyId ?? null,
      headline: best?.enrichment?.summary ?? c.label ?? "",
      itemIds: ranked.slice(0, 5).map((m) => m.itemId),
    };
  });
  return score(candidates);
}

export function scoreStage(env: StageEnv, runId: number): Promise<Counts> {
  return env.store.scoreResearchRun(env.space, runId, async (reads) => {
    const scored = await scoreClusters(
      reads,
      new Date(),
      env.config.topics.map((t) => t.id),
    );
    const signals = scored.slice(0, TOP_N).map((c, i) => ({
      rank: i + 1,
      clusterId: c.clusterId,
      score: c.score,
      components: { ...c.components, story_id: c.storyId },
      headline: c.headline || c.label || "(untitled)",
      itemIds: c.itemIds,
    }));
    return { signals, result: { candidates: scored.length, signals: signals.length } };
  });
}
