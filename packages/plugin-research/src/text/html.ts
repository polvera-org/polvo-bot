// Text helpers for collected content. Ported from cib `apps/pulse/src/collect/util.ts`. Pure.

const RELATIVE = /^(\d+)\s+(second|minute|hour|day|week|month|year)s?\s+ago$/i;
const UNIT_MS: Record<string, number> = {
  second: 1e3,
  minute: 6e4,
  hour: 36e5,
  day: 864e5,
  week: 6048e5,
  month: 2592e6,
  year: 31536e6,
};

/** ISO string from an ISO/RFC 822 date or a relative "7 days ago"; null when unparseable. */
export function toIso(value: unknown, now: Date = new Date()): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value).trim();
  const rel = RELATIVE.exec(text);
  const ms = rel
    ? now.getTime() - Number(rel[1]) * UNIT_MS[rel[2]!.toLowerCase()]!
    : Date.parse(text);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** Decodes the five XML entities, `&nbsp;` and numeric references. Anything else stays as written. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m: string, e: string) => {
    if (e.startsWith("#")) {
      const code = e[1]!.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : " ";
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** HTML (possibly entity-encoded) to plain text: drops script and style, tags, decodes, collapses space. */
export function stripHtml(html: string | null | undefined): string {
  return decodeEntities(
    (html ?? "")
      .replaceAll("\u0000", "")
      .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<\/(p|div|li|h[1-6]|tr|blockquote)>|<br\s*\/?>/gi, "\n")
      .replace(/<[^>]*>/g, " "),
  )
    .replace(/[ \t\f\v\u00a0]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Postgres text and jsonb reject NUL. */
export const noNul = (s: string | null): string | null =>
  s === null ? null : s.replaceAll("\u0000", "");

/** JSON-safe copy for `raw`: long strings cut, long arrays capped, depth limited. */
export function trimRaw(
  value: unknown,
  { maxString = 1000, maxArray = 20, depth = 4 } = {},
): unknown {
  if (typeof value === "string")
    return (value.length > maxString ? `${value.slice(0, maxString)}…` : value).replaceAll(
      "\u0000",
      "",
    );
  if (value === null || typeof value !== "object") return value;
  if (depth === 0) return null;
  const next = { maxString, maxArray, depth: depth - 1 };
  if (Array.isArray(value)) return value.slice(0, maxArray).map((v) => trimRaw(v, next));
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, trimRaw(v, next)]),
  );
}

export type Metrics = { views?: number; likes?: number; comments?: number; shares?: number };

/** Metrics with only finite numeric fields; null when none. */
export function metricsOf(m: Partial<Record<keyof Metrics, unknown>>): Metrics | null {
  const out: Metrics = {};
  for (const key of ["views", "likes", "comments", "shares"] as const) {
    const value = m[key];
    if (typeof value === "number" && Number.isFinite(value)) out[key] = Math.round(value);
  }
  return Object.keys(out).length ? out : null;
}

/** First sentence-ish slice of a text, at most `max` characters. */
export function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}
