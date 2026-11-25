// URL and headline helpers. Ported from cib `packages/db/src/url.ts` (canonical form and hash),
// `apps/pulse/src/urls.ts` (what a collected article is) and `packages/research/src/urls.ts`
// (outlet identity, headline overlap). Pure; no IO.
import { sha256Hex } from "@polvo/base/node";

import { ResearchError } from "../errors.js";

const TRACKING_PARAMS = /^(utm_.*|fbclid|gclid|igshid|si|ref|ref_src|feature|mc_cid|mc_eid)$/;
const STRIP_SUBDOMAINS = /^(www|m|mobile)\./;

function canonicalHost(hostname: string): string {
  const host = hostname.toLowerCase().replace(STRIP_SUBDOMAINS, "");
  return host === "twitter.com" ? "x.com" : host;
}

/** Canonical form of a URL (no tracking params, one form per post URL). Throws when unparseable or not http(s). */
export function canonicalUrl(raw: string): string {
  const url = new URL(raw.trim());
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new ResearchError("unsupported", `unsupported URL scheme: ${url.protocol}`);
  const host = canonicalHost(url.hostname);
  let path = url.pathname;
  let params = [...url.searchParams.entries()].filter(
    ([k]) => !TRACKING_PARAMS.test(k) && !(host === "x.com" && k === "s"),
  );
  const x = host === "x.com" ? /\/status(?:es)?\/(\d+)/.exec(path) : null;
  const yt = host === "youtu.be" ? /^\/([^/]+)/.exec(path) : null;
  const ytShort =
    host === "youtube.com" || host === "music.youtube.com" ? /^\/shorts\/([^/]+)/.exec(path) : null;
  const ig =
    host === "instagram.com" ? /^\/(?:[^/]+\/)?(?:p|reel|reels)\/([^/]+)/.exec(path) : null;
  if (x) {
    path = `/i/status/${x[1]}`;
    params = [];
  } else if (yt || ytShort) return `https://youtube.com/watch?v=${(yt ?? ytShort)![1]}`;
  else if (ig) {
    path = `/p/${ig[1]}`;
    params = [];
  }
  if (path.length > 1) path = path.replace(/\/+$/, "") || "/";
  params.sort(([a, av], [b, bv]) => (a === b ? av.localeCompare(bv) : a.localeCompare(b)));
  const query = params.length ? `?${new URLSearchParams(params).toString()}` : "";
  const port =
    url.port &&
    !(url.protocol === "https:" && url.port === "443") &&
    !(url.protocol === "http:" && url.port === "80")
      ? `:${url.port}`
      : "";
  return `${url.protocol}//${host}${port}${path}${query}`;
}

/** The dedup key of a canonical URL (`rs_items.url_hash`). */
export const urlHash = (canonical: string): string => sha256Hex(canonical);

export const hash8 = (text: string): string => sha256Hex(text).slice(0, 8);

/** Canonical form, or null when the URL is unusable. */
export function normalizeUrl(url: string): string | null {
  try {
    return canonicalUrl(url);
  } catch {
    // ignore: unusable is answered null, as documented
    return null;
  }
}

/** Comparison key for "same article": host without www plus path, lowercase. */
export function urlKey(url: string): string {
  try {
    const { hostname, pathname } = new URL(url);
    return `${hostname.replace(/^www\./, "")}${pathname.replace(/\/+$/, "")}`.toLowerCase();
  } catch {
    // ignore: not a URL, so the text itself is the key
    return url.trim().toLowerCase();
  }
}

/** Hostname without www, or '' when unparseable. */
export function domainOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    // ignore: unparseable is answered '', as documented
    return "";
  }
}

const SECOND_LEVEL = new Set(["co", "com", "org", "net", "gov", "edu", "ac"]);

/** Outlet identity: `news.example.co.uk` and `www.example.co.uk` are one outlet. No public-suffix list. */
export function outletDomain(urlOrHost: string): string {
  const host = urlOrHost.includes("/")
    ? domainOf(urlOrHost)
    : urlOrHost.toLowerCase().replace(/^www\./, "");
  const labels = host.split(".").filter(Boolean);
  if (labels.length <= 2) return host;
  const tail = labels.at(-2)!;
  return labels.slice(SECOND_LEVEL.has(tail) && labels.at(-1)!.length === 2 ? -3 : -2).join(".");
}

/** Platforms whose posts are reactions to a story, never sources for it. */
export const SOCIAL_PLATFORMS: ReadonlySet<string> = new Set([
  "x",
  "tiktok",
  "instagram",
  "youtube",
]);
export const isSocialPlatform = (platform: string): boolean => SOCIAL_PLATFORMS.has(platform);

const SOCIAL_HOSTS =
  /(^|\.)(x\.com|twitter\.com|facebook\.com|instagram\.com|tiktok\.com|youtube\.com|youtu\.be|reddit\.com|linkedin\.com|threads\.net|t\.me|pinterest\.com|wikipedia\.org)$/;

const LISTING_SEGMENTS = new Set([
  "tag",
  "tags",
  "category",
  "categories",
  "categoria",
  "categorias",
  "topic",
  "topics",
  "topico",
  "topicos",
  "tema",
  "temas",
  "section",
  "sections",
  "secao",
  "secoes",
  "author",
  "authors",
  "autor",
  "autores",
  "search",
  "busca",
  "archive",
  "archives",
  "arquivo",
  "page",
  "pagina",
  "feed",
  "rss",
  "video",
  "videos",
  "podcast",
  "podcasts",
  "newsletter",
  "newsletters",
  "about",
  "sobre",
  "contact",
  "contato",
  "login",
  "subscribe",
  "assine",
  "shop",
  "store",
  "loja",
  "collections",
  "collection",
]);

/**
 * True when a collected URL looks like one article page: http(s), not a social host, a path, and
 * no listing segment. A one-segment path must look like a slug. `feed: true` is for a feed entry's
 * link (an article by construction): social hosts and short slugs pass, homepages still do not.
 */
export function isArticleUrl(url: string, { feed = false }: { feed?: boolean } = {}): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    // ignore: not a URL is not an article
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (!feed && SOCIAL_HOSTS.test(parsed.hostname)) return false;
  const segments = parsed.pathname.split("/").filter(Boolean);
  if (!segments.length) return false;
  if (segments.some((s) => LISTING_SEGMENTS.has(s.toLowerCase()))) return false;
  if (feed) return true;
  const last = segments.at(-1)!;
  return segments.length >= 3 || last.length >= 15 || /[-_]/.test(last) || /\d{3,}/.test(last);
}

/** Stricter check used when corroborating: a Google News article link counts, short slugs do not. */
export function isCorroborationArticle(url: string): boolean {
  try {
    const { hostname, pathname, protocol } = new URL(url);
    if (protocol !== "http:" && protocol !== "https:") return false;
    if (SOCIAL_HOSTS.test(hostname)) return false;
    if (hostname === "news.google.com") return /^\/(rss\/)?articles\/./.test(pathname);
    if (
      /\/(rss|rmd|video|videos|watch|podcasts?|tag|tags|topic|topics|category|categories|section)\//i.test(
        pathname,
      )
    )
      return false;
    const segments = pathname.split("/").filter(Boolean);
    if (!segments.length) return false;
    const last = segments.at(-1)!;
    return segments.length >= 3 || last.length >= 25 || /\d{4,}/.test(last);
  } catch {
    // ignore: not a URL is not an article
    return false;
  }
}

const STOP = new Set([
  "with",
  "that",
  "this",
  "from",
  "after",
  "over",
  "says",
  "amid",
  "will",
  "into",
  "more",
  "than",
  "have",
  "been",
  "para",
  "como",
  "mais",
  "sobre",
  "apos",
  "diz",
  "uma",
  "dos",
  "das",
  "pelo",
  "pela",
  "seu",
  "sua",
  "que",
]);

const words = (s: string): Set<string> => {
  const plain = s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
  return new Set((plain.match(/[\p{L}\p{N}]{4,}/gu) ?? []).filter((w) => !STOP.has(w)));
};

/** Share of the headline's significant words that also appear in `candidate`. */
export function headlineOverlap(headline: string, candidate: string): number {
  const a = words(headline);
  if (!a.size) return 0;
  const b = words(candidate);
  let hit = 0;
  for (const w of a) if (b.has(w)) hit++;
  return hit / a.size;
}

/** Overlap both ways, the weaker side: both headlines must mostly agree. */
export const mutualOverlap = (a: string, b: string): number =>
  Math.min(headlineOverlap(a, b), headlineOverlap(b, a));
