// Stage `corroborate`: find independent outlets that reported each top story. Ported from cib
// `packages/research/src/corroborate.ts`, `coverage.ts` and the corroboration part of
// `apps/pulse/src/research.ts`. Free first (Google News search, the space's own recent items); one
// paid Sonar search only when fewer than two outlets are known and the day's allowance is left.
import { languageName } from "../config.js";
import { BudgetRefused } from "../spend.js";
import { stripHtml } from "../text/html.js";
import { asRecord, fence, parseJsonObject, str } from "../text/prompt.js";
import { cosine } from "../text/vec.js";
import {
  domainOf,
  headlineOverlap,
  isCorroborationArticle,
  outletDomain,
  urlKey,
} from "../text/urls.js";
import { parseFeedXml } from "../text/xml.js";
import { stageCountSince } from "../store/runs.js";
import { add, box, ESTIMATE, localDayStart, type Counts, type StageEnv } from "./env.js";
import { decodeArticleLink, newsSearchUrl, SONAR_MODEL, stripPublisher } from "./sources.js";

export const MAX_OUTLETS = 5;
export const MIN_INDEPENDENT = 2;
export const OVERLAP_GATE = 0.4;
export const EMBED_GATE = 0.8;
export const FIT_GATE = 0.35;
const BOX_MS = 4 * 60_000;
const STORY_WINDOW_DAYS = 3;
const RECORROBORATE_HOURS = 24;
const DOSSIER_FRESH_HOURS = 48;
const MAX_QUERY_WORDS = 7;

type FoundVia = "pulse" | "gnews" | "rss" | "sonar";
interface Candidate {
  url: string;
  title: string;
  domain: string;
  foundVia: FoundVia;
}
export interface StorySourceRow {
  url: string;
  domain: string;
  title: string | null;
  foundVia: FoundVia;
  overlap: number | null;
}

export interface RankedStory {
  id: number;
  title: string;
  fit: number;
  engagement: number;
  outletCount: number;
  rank: number;
}

/**
 * Open stories ranked by fit (best item fit, 0.5 when unknown) plus a small traction term.
 * `corroborate`: not checked in 24 h, with at least one article source. `dossier`: corroborated,
 * without a dossier from the last 48 h, plus an outlet term.
 */
export async function rankStories(
  env: Pick<StageEnv, "store" | "space">,
  purpose: "corroborate" | "dossier",
  limit: number,
): Promise<RankedStory[]> {
  const rows = await env.store.storyRankRows(env.space, {
    purpose,
    windowDays: STORY_WINDOW_DAYS,
    freshHours: purpose === "corroborate" ? RECORROBORATE_HOURS : DOSSIER_FRESH_HOURS,
  });
  return rows
    .map(({ id, title, fit, engagement, outletCount }): RankedStory => {
      const rank =
        fit +
        0.05 * Math.log1p(engagement) +
        (purpose === "dossier" ? 0.05 * Math.min(outletCount, 4) : 0);
      return { id, title, fit, engagement, outletCount, rank };
    })
    .filter((s) => s.fit >= FIT_GATE)
    .sort((a, b) => b.rank - a.rank || a.id - b.id)
    .slice(0, limit);
}

/** Google News search results as candidates; the " - Publisher" suffix is removed. */
export function parseNewsCandidates(xml: string): Candidate[] {
  const out: Candidate[] = [];
  for (const e of parseFeedXml(xml)) {
    const publisher = e.source?.name ?? "";
    const title = stripPublisher(stripHtml(e.title), publisher);
    if (!title || !e.link) continue;
    const resolved = decodeArticleLink(e.link) ?? e.link;
    const own = domainOf(resolved);
    const domain = own && own !== "news.google.com" ? own : domainOf(e.source?.url ?? "");
    if (domain) out.push({ url: resolved, title, domain, foundVia: "gnews" });
  }
  return out;
}

interface Story {
  id: number;
  title: string;
  sourceUrls: string[];
}

export interface CorroborationResult {
  sources: StorySourceRow[];
  outletCount: number;
  usedSonar: boolean;
  counts: Counts;
}

async function searchNews(env: StageEnv, title: string, signal: AbortSignal): Promise<Candidate[]> {
  const q = title.split(/\s+/).slice(0, MAX_QUERY_WORDS).join(" ");
  try {
    const res = await env.clients.web.get(newsSearchUrl(q, env.config.language, "when:7d"), {
      signal: box(signal, 15_000),
      maxBytes: 2 * 1024 * 1024,
    });
    return res.status === 200 ? parseNewsCandidates(res.text) : [];
  } catch (err) {
    env.log.warn({ err }, "news search for corroboration failed; no candidates from it");
    return [];
  }
}

async function askSonar(
  env: StageEnv,
  story: Story,
  signal: AbortSignal,
  counts: Counts,
): Promise<Candidate[]> {
  const chat = env.clients.chat!;
  const f = fence();
  const res = await env.meter.paid("corroboration search", ESTIMATE.sonar, async () => {
    const r = await chat.chat({
      model: SONAR_MODEL,
      maxTokens: 3000,
      signal,
      messages: [
        {
          role: "system",
          content:
            `You are a wire editor checking a story. Find independent news articles from different outlets that report the SAME event. Answer in ${languageName(env.config.language)}. ` +
            "Only article pages, never homepages, social posts or aggregators. Do not include the outlets already known. " +
            'Return ONLY JSON: {"articles":[{"headline":string,"url":string,"publisher":string}]} max 6.',
        },
        {
          role: "user",
          content: `${f.preamble}\n${f.block("story", { headline: story.title, known_urls: story.sourceUrls })}`,
        },
      ],
    });
    return { value: r, costMicrousd: r.costMicrousd };
  });
  const cited = new Set(res.citations.map(urlKey));
  const articles = parseJsonObject(res.content)?.articles;
  if (!Array.isArray(articles)) add(counts, "sonar_unparsed");
  const out: Candidate[] = [];
  for (const raw of Array.isArray(articles) ? articles : []) {
    const a = asRecord(raw);
    const url = str(a.url);
    const headline = str(a.headline);
    if (!url || !headline) continue;
    if (!cited.has(urlKey(url))) {
      add(counts, "sonar_uncited");
      continue;
    }
    const domain = domainOf(url);
    if (domain) out.push({ url, title: headline, domain, foundVia: "sonar" });
  }
  return out;
}

/** Keeps candidates that look like the story (headline overlap or embedding similarity) and are articles. */
async function gate(env: StageEnv, story: Story, candidates: Candidate[], counts: Counts) {
  add(counts, "candidates", candidates.length);
  const articles = candidates.filter((c) => isCorroborationArticle(c.url) && c.title);
  add(counts, "not_article", candidates.length - articles.length);
  let vecs: number[][] | null = null;
  if (articles.length) {
    try {
      vecs = await env.clients.embed.embed(
        [story.title, ...articles.map((c) => c.title)],
        env.signal,
      );
      if (vecs.length !== articles.length + 1) vecs = null;
    } catch (err) {
      env.log.warn({ err, storyId: story.id }, "embeddings unavailable for corroboration");
      vecs = null;
    }
  }
  const kept: (Candidate & { overlap: number })[] = [];
  for (const [i, c] of articles.entries()) {
    const overlap = headlineOverlap(story.title, c.title);
    const sim = vecs ? cosine(vecs[0]!, vecs[i + 1]!) : 0;
    if (overlap >= OVERLAP_GATE || sim >= EMBED_GATE)
      kept.push({ ...c, overlap: Math.max(overlap, sim) });
    else add(counts, "low_overlap");
  }
  return kept;
}

/** One story. Never throws for a failed search: the story simply keeps fewer outlets. */
export async function corroborateStory(
  env: StageEnv,
  story: Story,
  o: { pool: { title: string; url: string }[]; allowSonar: boolean; signal: AbortSignal },
): Promise<CorroborationResult> {
  const counts: Counts = {};
  const sources: StorySourceRow[] = [];
  const seen = new Set<string>();
  const addSource = (c: StorySourceRow, counted = true) => {
    const outlet = outletDomain(c.domain);
    if (seen.size >= MAX_OUTLETS || seen.has(outlet) || outlet === "google.com") {
      if (counted) add(counts, "duplicate_outlet");
      return;
    }
    seen.add(outlet);
    if (counted) add(counts, "kept");
    sources.push(c);
  };
  for (const url of story.sourceUrls)
    if (isCorroborationArticle(url))
      addSource({ url, domain: domainOf(url), title: null, foundVia: "pulse", overlap: 1 }, false);

  const free: Candidate[] = [
    ...(await searchNews(env, story.title, o.signal)),
    ...o.pool
      .filter((r) => !story.sourceUrls.some((u) => urlKey(u) === urlKey(r.url)))
      .map((r): Candidate => ({
        url: r.url,
        title: r.title,
        domain: domainOf(r.url),
        foundVia: "rss",
      })),
  ];
  for (const c of await gate(env, story, free, counts))
    addSource({
      url: c.url,
      domain: c.domain,
      title: c.title,
      foundVia: c.foundVia,
      overlap: c.overlap,
    });

  let usedSonar = false;
  if (seen.size < MIN_INDEPENDENT) {
    if (!env.clients.chat) add(counts, "sonar_no_key");
    else if (!o.allowSonar) add(counts, "sonar_capped");
    else if (env.meter.refused) add(counts, "sonar_skipped_budget");
    else {
      try {
        const found = await askSonar(env, story, o.signal, counts);
        usedSonar = true;
        for (const c of await gate(env, story, found, counts))
          addSource({
            url: c.url,
            domain: c.domain,
            title: c.title,
            foundVia: "sonar",
            overlap: c.overlap,
          });
      } catch (err) {
        if (err instanceof BudgetRefused) add(counts, "sonar_skipped_budget");
        else {
          usedSonar = true;
          add(counts, "sonar_failed");
          env.log.warn({ err }, "corroboration search failed");
        }
      }
    }
  }
  return { sources, outletCount: seen.size, usedSonar, counts };
}

/** Stores a pass: sources, outlet counts (the previous one kept), and outlet reliability stats. */
function save(
  env: StageEnv,
  storyId: number,
  previous: number,
  result: CorroborationResult,
): Promise<void> {
  return env.store.saveCorroboration(env.space, {
    storyId,
    previous,
    outletCount: result.outletCount,
    corroborated: result.outletCount >= MIN_INDEPENDENT,
    sources: result.sources.map((s) => ({
      url: s.url,
      domain: outletDomain(s.domain),
      title: s.title,
      foundVia: s.foundVia,
      overlap: s.overlap,
    })),
  });
}

export async function corroborate(env: StageEnv): Promise<Counts> {
  const counts: Counts = {};
  const signal = box(env.signal, BOX_MS);
  const stories = await rankStories(env, "corroborate", env.config.limits.corroborateTop);
  const pool = await env.store.recentWebTitles(env.space, { days: STORY_WINDOW_DAYS, limit: 400 });
  const sonarToday = await stageCountSince(env.store, env.space, {
    stage: "corroborate",
    count: "sonar",
    since: localDayStart(env.now(), env.space.timezone),
  });
  add(counts, "considered", stories.length);
  let sonarLeft = Math.max(0, env.config.limits.sonarPerDay - sonarToday);
  for (const story of stories) {
    if (signal.aborted) {
      add(counts, "box_hit");
      break;
    }
    try {
      const own = await env.store.storySourceItemUrls(env.space, story.id);
      const result = await corroborateStory(
        env,
        { id: story.id, title: story.title, sourceUrls: own },
        { pool, allowSonar: sonarLeft > 0, signal },
      );
      await save(env, story.id, story.outletCount, result);
      add(counts, "corroborated");
      add(counts, "outlets", result.outletCount);
      if (result.usedSonar) {
        add(counts, "sonar");
        sonarLeft--;
      }
      for (const [k, v] of Object.entries(result.counts)) add(counts, k, v);
    } catch (err) {
      add(counts, "failed");
      env.log.warn({ err, storyId: story.id }, "corroborating a story failed");
    }
  }
  return counts;
}
