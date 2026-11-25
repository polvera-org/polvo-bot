// The four kinds of source. Ported from cib `apps/pulse/src/collect/{rss,gnews,sonar,deepapi}.ts`.
// RSS and Google News are free; Sonar and DeepAPI are paid and go through the meter.
import {
  editionOf,
  languageName,
  type NewsSearch,
  type RssSource,
  type SocialSearch,
  type Topic,
  type WebSearch,
} from "../config.js";
import { ResearchError } from "../errors.js";
import { metricsOf, stripHtml, toIso, trimRaw, type Metrics } from "../text/html.js";
import { asRecord, str } from "../text/prompt.js";
import { domainOf, isArticleUrl, normalizeUrl } from "../text/urls.js";
import { parseFeedXml } from "../text/xml.js";
import { DEEPAPI_MAX_MICROUSD, ESTIMATE, type StageEnv } from "./env.js";

/** What every collector returns per item. */
export interface RawItem {
  url: string;
  title: string | null;
  text: string;
  author: string | null;
  publishedAt: string | null;
  platform: string;
  topic: string;
  region: string | null;
  lang: string | null;
  metrics: Metrics | null;
  raw: unknown;
}

const MAX_FEED_BYTES = 5 * 1024 * 1024;
const FEED_ACCEPT =
  "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5";

// ── RSS ─────────────────────────────────────────────────────────────────────

/** Feed XML to items: article links only, newest first, at most 100. Throws when it is not a feed. */
export function parseFeed(
  xml: string,
  source: RssSource,
  now: Date,
  feedUrl = source.url,
): RawItem[] {
  const items: RawItem[] = [];
  for (const entry of parseFeedXml(xml)) {
    let link: string | null = null;
    try {
      const u = new URL(entry.link, feedUrl);
      if (u.protocol === "http:" || u.protocol === "https:") link = u.href;
    } catch {
      // ignore: an entry link that is not a URL is skipped
      link = null;
    }
    const url = link && normalizeUrl(link);
    if (!url || !isArticleUrl(url, { feed: true })) continue;
    items.push({
      url,
      title: stripHtml(entry.title) || null,
      text: stripHtml(entry.body).slice(0, 4000),
      author: entry.author || null,
      publishedAt: toIso(entry.date, now),
      platform: "web",
      topic: source.topic,
      region: null,
      lang: null,
      metrics: null,
      raw: trimRaw({ guid: entry.guid || null, title: entry.title }),
    });
  }
  items.sort((a, b) => (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""));
  return items.slice(0, 100);
}

export async function collectRss(
  env: StageEnv,
  source: RssSource,
  signal: AbortSignal,
): Promise<RawItem[]> {
  const res = await env.clients.web.get(source.url, {
    signal,
    accept: FEED_ACCEPT,
    maxBytes: MAX_FEED_BYTES,
  });
  if (res.status !== 200)
    throw new ResearchError("upstream", `feed "${source.name}" answered HTTP ${res.status}`);
  return parseFeed(res.text, source, env.now(), res.url);
}

// ── Google News ─────────────────────────────────────────────────────────────

export function newsSearchUrl(q: string, lang: string, window = "when:2d"): string {
  const { hl, gl, ceid } = editionOf(lang);
  return `https://news.google.com/rss/search?${new URLSearchParams({ q: `${q} ${window}`, hl, gl, ceid }).toString()}`;
}

/**
 * The publisher URL inside an old-format news.google.com article id (base64 protobuf), or null.
 * New-format ids are opaque; cib resolved them through Google's web app, which is not ported.
 */
export function decodeArticleLink(link: string): string | null {
  let id: string | undefined;
  try {
    const { hostname, pathname } = new URL(link);
    if (hostname !== "news.google.com") return null;
    id = pathname.split("/").filter(Boolean).pop();
  } catch {
    // ignore: not a URL, so no article id
    return null;
  }
  if (!id) return null;
  const bytes = Buffer.from(id, "base64url");
  const text = bytes.toString("latin1");
  const at = text.search(/https?:\/\//);
  if (at <= 0) return null;
  const len = bytes[at - 1]!;
  const candidate =
    len < 0x80 && at + len <= text.length
      ? text.slice(at, at + len)
      : (/https?:\/\/[\x21-\x7e]+/.exec(text)?.[0] ?? "");
  return /^https?:\/\/[\x21-\x7e]+$/.test(candidate) ? candidate : null;
}

/** "Headline - Publisher" to "Headline". */
export function stripPublisher(title: string, publisher: string): string {
  const suffix = ` - ${publisher}`;
  return publisher && title.endsWith(suffix) ? title.slice(0, -suffix.length).trim() : title;
}

export function parseNews(xml: string, source: NewsSearch, now: Date): RawItem[] {
  const items: RawItem[] = [];
  for (const entry of parseFeedXml(xml)) {
    if (!entry.link) continue;
    const publisher = entry.source?.name ?? "";
    const decoded = decodeArticleLink(entry.link);
    if (decoded && !isArticleUrl(decoded)) continue;
    const url = normalizeUrl(decoded ?? entry.link);
    if (!url) continue;
    items.push({
      url,
      title: stripPublisher(stripHtml(entry.title), publisher) || null,
      text: "",
      author: publisher || null,
      publishedAt: toIso(entry.date, now),
      platform: "web",
      topic: source.topic,
      region: null,
      lang: null,
      metrics: null,
      raw: trimRaw({
        publisher,
        publisherDomain: domainOf(entry.source?.url ?? "") || null,
        resolved: decoded !== null,
        googleLink: entry.link,
      }),
    });
  }
  items.sort((a, b) => (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""));
  return items.slice(0, 20);
}

export async function collectNews(
  env: StageEnv,
  source: NewsSearch,
  signal: AbortSignal,
): Promise<RawItem[]> {
  const res = await env.clients.web.get(newsSearchUrl(source.q, env.config.language), {
    signal,
    accept: FEED_ACCEPT,
    maxBytes: 2 * 1024 * 1024,
  });
  if (res.status !== 200)
    throw new ResearchError("upstream", `news search answered HTTP ${res.status}`);
  return parseNews(res.text, source, env.now());
}

// ── Sonar (paid) ────────────────────────────────────────────────────────────

export const SONAR_MODEL = "perplexity/sonar-pro-search";
const MAX_FINDINGS = 12;

export function sonarPrompts(
  source: WebSearch,
  topics: Topic[],
  lang: string,
): { system: string; user: string } {
  const system = `You are the wire editor of a research desk. Find what is actually being reported right now. Write headlines and summaries in ${languageName(lang)}.
Rules:
- Only stories published in the last 48 hours.
- Only credible, established outlets: wire services, major newspapers, public broadcasters, official bodies, company newsrooms and respected specialist publications. No content farms, press-release aggregators, scraped or AI-generated sites, or social media.
- One entry per distinct story, not per outlet.
- Every url must be the page of one article that you found and cite, never a homepage, section front, tag page, search page, roundup page or social post. Never put the same url on two stories.
- Prefer stories with consequences, numbers, named people or organisations over generic commentary.
Reply with JSON only.`;
  const block = topics.length
    ? `\nTopics to cover (topic id first):\n${topics.map((t) => `- ${t.id}: ${t.description}`).join("\n")}\n\nGive every topic at least 2 stories whenever real news exists for it.\n`
    : "";
  const user = `Find the ${MAX_FINDINGS} most relevant news stories right now for this focus:
${source.q}
${block}
Return JSON exactly like:
{"findings":[{"headline":"...","why_it_matters":"two factual sentences","url":"https://...","publisher":"outlet name","topic":"one topic id from the list, or empty","published_at":"ISO 8601 date or null"}]}`;
  return { system, user };
}

const urlForm = (raw: string): string | null => {
  try {
    const u = new URL(raw);
    u.hash = "";
    u.hostname = u.hostname.toLowerCase().replace(/^www\./, "");
    return u.href.replace(/\/$/, "");
  } catch {
    // ignore: not a URL, so it matches no citation
    return null;
  }
};

/** Findings to items. Only article URLs the search actually cited survive (anti-invention). */
export function findingsToItems(
  content: string,
  citations: string[],
  source: WebSearch,
  now: Date,
): RawItem[] {
  const start = content.indexOf("{");
  const end = content.lastIndexOf("}");
  if (start === -1 || end < start)
    throw new ResearchError("bad_answer", "web search: the answer has no JSON object");
  let json: unknown;
  try {
    json = JSON.parse(content.slice(start, end + 1));
  } catch (err) {
    throw new ResearchError("bad_answer", "web search: the answer's JSON is invalid", {
      cause: err,
    });
  }
  const findings = asRecord(json).findings;
  if (!Array.isArray(findings))
    throw new ResearchError("bad_answer", "web search: the answer has no findings");
  const cited = new Set(citations.map(urlForm).filter((u): u is string => u !== null));
  const used = new Set<string>();
  const items: RawItem[] = [];
  for (const raw of findings.slice(0, MAX_FINDINGS)) {
    const f = asRecord(raw);
    const link = str(f.url);
    const headline = str(f.headline);
    const form = urlForm(link);
    if (!headline || !form || !cited.has(form) || !isArticleUrl(link)) continue;
    const url = normalizeUrl(link);
    if (!url || used.has(url)) continue;
    used.add(url);
    items.push({
      url,
      title: headline,
      text: str(f.why_it_matters),
      author: str(f.publisher) || null,
      publishedAt: toIso(f.published_at, now),
      platform: "web",
      topic: source.topic,
      region: null,
      lang: null,
      metrics: null,
      raw: trimRaw(f),
    });
  }
  return items;
}

export async function collectSonar(
  env: StageEnv,
  source: WebSearch,
  signal: AbortSignal,
): Promise<RawItem[]> {
  const chat = env.clients.chat!;
  const { system, user } = sonarPrompts(source, env.config.topics, env.config.language);
  const res = await env.meter.paid("web search", ESTIMATE.sonar, async () => {
    const r = await chat.chat({
      model: SONAR_MODEL,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      maxTokens: 12_000,
      timeoutMs: 120_000,
      signal,
    });
    return { value: r, costMicrousd: r.costMicrousd };
  });
  return findingsToItems(res.content, res.citations, source, env.now());
}

// ── DeepAPI (paid) ──────────────────────────────────────────────────────────

type Mapped = Pick<
  RawItem,
  "url" | "title" | "text" | "author" | "publishedAt" | "lang" | "metrics"
>;
const o = asRecord;
const s = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

const mapTweet = (t: Record<string, unknown>): Mapped => ({
  url: str(t.url),
  title: null,
  text: str(t.text),
  author: s(o(t.author).handle),
  publishedAt: s(t.createdAt),
  lang: null,
  metrics: metricsOf({ views: t.views, likes: t.likes, comments: t.replies, shares: t.reposts }),
});
const mapYoutube = (v: Record<string, unknown>): Mapped => ({
  url: str(v.url),
  title: s(v.title),
  text: str(v.description),
  author: s(o(v.channel).name),
  publishedAt: s(v.publishedAt),
  lang: null,
  metrics: metricsOf({ views: v.views, comments: v.comments }),
});
const mapTiktok = (v: Record<string, unknown>): Mapped => ({
  url: str(v.url),
  title: null,
  text: str(v.text),
  author: s(v.author),
  publishedAt: s(v.postedAt),
  lang: s(v.language),
  metrics: metricsOf({ views: v.plays, likes: v.likes, comments: v.comments, shares: v.shares }),
});
const mapInstagram = (p: Record<string, unknown>): Mapped => ({
  url: str(p.url),
  title: null,
  text: str(p.text),
  author: s(o(p.author).username),
  publishedAt: s(p.postedAt),
  lang: null,
  metrics: metricsOf({ views: p.views, likes: p.likes, comments: p.comments }),
});
const mapGithub = (r: Record<string, unknown>): Mapped => ({
  url: str(r.url),
  title: s(r.repository),
  text: [
    s(r.description),
    Array.isArray(r.topics) && r.topics.length ? `topics: ${r.topics.join(", ")}` : null,
  ]
    .filter(Boolean)
    .join("\n"),
  author: s(o(r.owner).username),
  publishedAt: s(r.updatedAt),
  lang: null,
  metrics: metricsOf({ likes: r.stars, shares: r.forks }),
});

const hashtag = (q: string) => (q.startsWith("#") ? q : `#${q}`);
const handle = (q: string) => q.replace(/^@/, "");
/** DeepAPI's GitHub search rejects `key:value` qualifiers; they are dropped. */
export const githubTerms = (q: string): string =>
  q
    .replace(/\b[\w-]+:\S+/g, " ")
    .replace(/\s+/g, " ")
    .trim() || q;

interface Endpoint {
  path: string;
  body(q: string): Record<string, unknown>;
  map(raw: Record<string, unknown>): Mapped;
  maxItems: number;
}
const X = "/v1/scrape/twitter/search";
export const ENDPOINTS: Record<string, Endpoint> = {
  "x:search": { path: X, body: (q) => ({ query: q, sort: "latest" }), map: mapTweet, maxItems: 10 },
  "x:hashtag": {
    path: X,
    body: (q) => ({ query: hashtag(q), sort: "latest" }),
    map: mapTweet,
    maxItems: 10,
  },
  "x:profile": {
    path: X,
    body: (q) => ({ handles: [handle(q)], sort: "latest" }),
    map: mapTweet,
    maxItems: 10,
  },
  "youtube:search": {
    path: "/v1/scrape/youtube/search",
    body: (q) => ({ query: q }),
    map: mapYoutube,
    maxItems: 4,
  },
  "youtube:hashtag": {
    path: "/v1/scrape/youtube/search",
    body: (q) => ({ query: hashtag(q) }),
    map: mapYoutube,
    maxItems: 4,
  },
  "youtube:profile": {
    path: "/v1/scrape/youtube/channel",
    body: (q) => ({ channels: [q] }),
    map: mapYoutube,
    maxItems: 4,
  },
  "tiktok:search": {
    path: "/v1/scrape/tiktok/search",
    body: (q) => ({ query: q, since: "week" }),
    map: mapTiktok,
    maxItems: 5,
  },
  "tiktok:hashtag": {
    path: "/v1/scrape/tiktok/search",
    body: (q) => ({ query: hashtag(q), since: "week" }),
    map: mapTiktok,
    maxItems: 5,
  },
  "tiktok:profile": {
    path: "/v1/scrape/tiktok/posts",
    body: (q) => ({ usernames: [handle(q)] }),
    map: mapTiktok,
    maxItems: 5,
  },
  "instagram:hashtag": {
    path: "/v1/scrape/instagram/hashtag",
    body: (q) => ({ hashtags: [q.replace(/^#/, "")] }),
    map: mapInstagram,
    maxItems: 5,
  },
  "instagram:profile": {
    path: "/v1/scrape/instagram/posts",
    body: (q) => ({ usernames: [handle(q)] }),
    map: mapInstagram,
    maxItems: 5,
  },
  "github:search": {
    path: "/v1/scrape/github/search",
    body: (q) => ({ type: "repositories", query: githubTerms(q) }),
    map: mapGithub,
    maxItems: 10,
  },
};

export function mapSocial(output: unknown, source: SocialSearch, now: Date): RawItem[] {
  const endpoint = ENDPOINTS[`${source.platform}:${source.searchKind}`];
  if (!endpoint)
    throw new ResearchError("unsupported", `unsupported ${source.platform} ${source.searchKind}`);
  const list = Array.isArray(output)
    ? output
    : Array.isArray(o(output).items)
      ? (o(output).items as unknown[])
      : [];
  const items: RawItem[] = [];
  for (const raw of list) {
    const mapped = endpoint.map(o(raw));
    const url = mapped.url && normalizeUrl(mapped.url);
    if (!url) continue;
    items.push({
      ...mapped,
      url,
      publishedAt: toIso(mapped.publishedAt, now),
      platform: source.platform,
      topic: source.topic,
      region: null,
      raw: trimRaw(raw),
    });
  }
  return items;
}

export async function collectSocial(
  env: StageEnv,
  source: SocialSearch,
  signal: AbortSignal,
): Promise<RawItem[]> {
  const deepapi = env.clients.deepapi!;
  const endpoint = ENDPOINTS[`${source.platform}:${source.searchKind}`];
  if (!endpoint)
    throw new ResearchError("unsupported", `unsupported ${source.platform} ${source.searchKind}`);
  const res = await env.meter.paid(
    `${source.platform} ${source.searchKind}`,
    ESTIMATE.deepapi,
    async () => {
      const r = await deepapi.scrape(
        endpoint.path,
        { ...endpoint.body(source.query), maxItems: endpoint.maxItems },
        {
          signal,
          idempotencyKey: `${env.idempotencyKey}:${source.key}`,
          maxCostMicrousd: DEEPAPI_MAX_MICROUSD,
        },
      );
      return { value: r, costMicrousd: r.costMicrousd };
    },
  );
  return mapSocial(res.output, source, env.now());
}
