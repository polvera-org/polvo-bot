import { bool, json, nullable, ts } from "../../codec.js";
import type { Codec } from "../../codec.js";
import type { Db } from "../../db.js";
import { sql } from "../../sql.js";
import type { Dialect, Sql } from "../../sql.js";
import { defined } from "../util.js";

/** Row types, column codecs and statement fragments shared by the research repositories. */
export interface RsRun {
  id: number;
  job: string;
  pulseSlot: Date;
  trigger: string;
  startedAt: Date;
  finishedAt: Date | null;
  status: string;
  summary: unknown;
}

export interface RsSource {
  id: number;
  sourceKey: string;
  kind: string;
  config: unknown;
  lastOkAt: Date | null;
  lastError: string | null;
}

export interface RsItem {
  id: number;
  urlCanonical: string;
  urlHash: string;
  platform: string;
  title: string | null;
  text: string | null;
  author: string | null;
  publishedAt: Date | null;
  firstSeenAt: Date;
  lang: string | null;
  duplicateOf: number | null;
  enrichment: unknown;
  enrichedAt: Date | null;
  raw: unknown;
  sourceId: number | null;
  topic: string | null;
  region: string | null;
  firstRunId: number | null;
  clusterId: number | null;
  brandFit: number | null;
}

export type RsNewItem = Pick<RsItem, "urlCanonical" | "urlHash" | "platform"> &
  Partial<Omit<RsItem, "id" | "urlCanonical" | "urlHash" | "platform">>;

export interface RsCluster {
  id: number;
  label: string | null;
  centroid: number[];
  nItems: number;
  firstSeenAt: Date;
  lastSeenAt: Date;
}

export interface RsSignal {
  runId: number;
  rank: number;
  clusterId: number;
  score: number;
  components: unknown;
  headline: string;
  itemIds: number[];
}

export interface RsStory {
  id: number;
  title: string;
  firstSeen: Date;
  lastSeen: Date;
  outletCount: number;
  prevOutletCount: number;
  status: string;
  corroboratedAt: Date | null;
}

export interface RsStorySource {
  storyId: number;
  url: string;
  domain: string;
  title: string | null;
  foundVia: string;
  overlap: number | null;
}

export interface RsItemText {
  url: string;
  fetchedAt: Date;
  status: string;
  title: string | null;
  byline: string | null;
  publishedAt: Date | null;
  text: string | null;
  chars: number;
  via: string | null;
}

export interface RsDossier {
  storyId: number;
  model: string;
  createdAt: Date;
  json: unknown;
}

export interface RsQuote {
  symbol: string;
  price: number | null;
  changePct: number | null;
  currency: string | null;
  marketTime: Date | null;
  fetchedAt: Date;
  stale: boolean;
}

export interface RsHeadline {
  id: number;
  url: string;
  title: string;
  publishedAt: Date;
  symbols: string[];
  score: number | null;
  label: string | null;
  scoredAt: Date | null;
}

export interface RsWatch {
  symbol: string;
  label: string;
  kind: string;
}

// ── Row mapping ────────────────────────────────────────────────────────────

export type Row = Record<string, unknown>;
export type Enc = (v: never, d: Dialect) => unknown;

/** `bigserial`/`bigint` come back as strings from `pg`. */
export const num = (v: unknown): number => Number(v);
export const numOrNull = (v: unknown): number | null =>
  v === null || v === undefined ? null : Number(v);
export const str = (v: unknown): string | null =>
  v === null || v === undefined ? null : (v as string);
export const tsN = nullable(ts);
export const js = json<unknown>();
export const jsN = nullable(js);

/** A vector as pgvector text / sqlite-vec JSON: `[1,0,0.2]` on both. */
export const vecEnc = (v: number[]): string => JSON.stringify(v);
export const vecDec = (v: unknown): number[] =>
  typeof v === "string" ? (JSON.parse(v) as number[]) : (v as number[]);

/** `bigint[]` on Postgres, JSON text on SQLite. */
export const idsEnc = (v: number[], d: Dialect): unknown => (d === "pg" ? v : JSON.stringify(v));
export const idsDec = (v: unknown): number[] =>
  (typeof v === "string" ? (JSON.parse(v) as unknown[]) : (v as unknown[])).map(Number);

/** `text[]` on Postgres, JSON text on SQLite. */
export const strsEnc = (v: string[], d: Dialect): unknown => (d === "pg" ? v : JSON.stringify(v));
export const strsDec = (v: unknown): string[] =>
  typeof v === "string" ? (JSON.parse(v) as string[]) : (v as string[]);

export const toRun = (r: Row, d: Dialect): RsRun => ({
  id: num(r.id),
  job: String(r.job),
  pulseSlot: ts.dec(r.pulse_slot, d),
  trigger: String(r.trigger),
  startedAt: ts.dec(r.started_at, d),
  finishedAt: tsN.dec(r.finished_at, d),
  status: String(r.status),
  summary: js.dec(r.summary, d),
});

export const toSource = (r: Row, d: Dialect): RsSource => ({
  id: num(r.id),
  sourceKey: String(r.source_key),
  kind: String(r.kind),
  config: js.dec(r.config, d),
  lastOkAt: tsN.dec(r.last_ok_at, d),
  lastError: str(r.last_error),
});

export const toItem = (r: Row, d: Dialect): RsItem => ({
  id: num(r.id),
  urlCanonical: String(r.url_canonical),
  urlHash: String(r.url_hash),
  platform: String(r.platform),
  title: str(r.title),
  text: str(r.text),
  author: str(r.author),
  publishedAt: tsN.dec(r.published_at, d),
  firstSeenAt: ts.dec(r.first_seen_at, d),
  lang: str(r.lang),
  duplicateOf: numOrNull(r.duplicate_of),
  enrichment: jsN.dec(r.enrichment, d),
  enrichedAt: tsN.dec(r.enriched_at, d),
  raw: jsN.dec(r.raw, d),
  sourceId: numOrNull(r.source_id),
  topic: str(r.topic),
  region: str(r.region),
  firstRunId: numOrNull(r.first_run_id),
  clusterId: numOrNull(r.cluster_id),
  brandFit: numOrNull(r.brand_fit),
});

export const toCluster = (r: Row, d: Dialect): RsCluster => ({
  id: num(r.id),
  label: str(r.label),
  centroid: vecDec(r.centroid),
  nItems: num(r.n_items),
  firstSeenAt: ts.dec(r.first_seen_at, d),
  lastSeenAt: ts.dec(r.last_seen_at, d),
});

export const toSignal = (r: Row, d: Dialect): RsSignal => ({
  runId: num(r.run_id),
  rank: num(r.rank),
  clusterId: num(r.cluster_id),
  score: num(r.score),
  components: js.dec(r.components, d),
  headline: String(r.headline),
  itemIds: idsDec(r.item_ids),
});

export const toStory = (r: Row, d: Dialect): RsStory => ({
  id: num(r.id),
  title: String(r.title),
  firstSeen: ts.dec(r.first_seen, d),
  lastSeen: ts.dec(r.last_seen, d),
  outletCount: num(r.outlet_count),
  prevOutletCount: num(r.prev_outlet_count),
  status: String(r.status),
  corroboratedAt: tsN.dec(r.corroborated_at, d),
});

export const toStorySource = (r: Row): RsStorySource => ({
  storyId: num(r.story_id),
  url: String(r.url),
  domain: String(r.domain),
  title: str(r.title),
  foundVia: String(r.found_via),
  overlap: numOrNull(r.overlap),
});

export const toItemText = (r: Row, d: Dialect): RsItemText => ({
  url: String(r.url),
  fetchedAt: ts.dec(r.fetched_at, d),
  status: String(r.status),
  title: str(r.title),
  byline: str(r.byline),
  publishedAt: tsN.dec(r.published_at, d),
  text: str(r.text),
  chars: num(r.chars),
  via: str(r.via),
});

export const toDossier = (r: Row, d: Dialect): RsDossier => ({
  storyId: num(r.story_id),
  model: String(r.model),
  createdAt: ts.dec(r.created_at, d),
  json: js.dec(r.json, d),
});

export const toQuote = (r: Row, d: Dialect): RsQuote => ({
  symbol: String(r.symbol),
  price: numOrNull(r.price),
  changePct: numOrNull(r.change_pct),
  currency: str(r.currency),
  marketTime: tsN.dec(r.market_time, d),
  fetchedAt: ts.dec(r.fetched_at, d),
  stale: bool.dec(r.stale, d),
});

export const toHeadline = (r: Row, d: Dialect): RsHeadline => ({
  id: num(r.id),
  url: String(r.url),
  title: String(r.title),
  publishedAt: ts.dec(r.published_at, d),
  symbols: strsDec(r.symbols),
  score: numOrNull(r.score),
  label: str(r.label),
  scoredAt: tsN.dec(r.scored_at, d),
});

export const toWatch = (r: Row): RsWatch => ({
  symbol: String(r.symbol),
  label: String(r.label),
  kind: String(r.kind),
});

/** Column name and encoder per field; fields without an encoder bind as they are. */
export type Cols = Record<string, readonly [string, Enc?]>;

export const encode = (cols: Cols, key: string, v: unknown, d: Dialect): unknown => {
  const enc = cols[key]?.[1];
  return v === null || !enc ? v : enc(v as never, d);
};

export const colOf = (cols: Cols, key: string): string => {
  const c = cols[key];
  if (!c) throw new Error(`research: unknown field ${key}`);
  return c[0];
};

/** `"col" = value, …` for every defined key of `patch`. */
export function assigns(db: Db, patch: Record<string, unknown>, cols: Cols): Sql[] {
  return Object.entries(defined(patch)).map(
    ([k, v]) => sql`${sql.id(colOf(cols, k))} = ${encode(cols, k, v, db.kind)}`,
  );
}

/** `"col" = excluded."col"` for every defined key of `row`. */
export function fromExcluded(row: Record<string, unknown>, cols: Cols): Sql[] {
  return Object.keys(defined(row)).map((k) => {
    const c = sql.id(colOf(cols, k));
    return sql`${c} = excluded.${c}`;
  });
}

/** `("a", "b") VALUES ($1, $2)` for every defined key of `row`. */
export function values(db: Db, row: Record<string, unknown>, cols: Cols): Sql {
  const entries = Object.entries(defined(row));
  const names = sql.join(entries.map(([k]) => sql`${sql.id(colOf(cols, k))}`));
  const vals = sql.join(entries.map(([k, v]) => sql`${encode(cols, k, v, db.kind)}`));
  return sql`(${names}) VALUES (${vals})`;
}

export const enc =
  <T>(c: Codec<T>): Enc =>
  (v, d) =>
    c.enc(v, d);

export const ITEM_COLS: Cols = {
  urlCanonical: ["url_canonical"],
  urlHash: ["url_hash"],
  platform: ["platform"],
  title: ["title"],
  text: ["text"],
  author: ["author"],
  publishedAt: ["published_at", enc(ts)],
  firstSeenAt: ["first_seen_at", enc(ts)],
  lang: ["lang"],
  duplicateOf: ["duplicate_of"],
  enrichment: ["enrichment", enc(js)],
  enrichedAt: ["enriched_at", enc(ts)],
  raw: ["raw", enc(js)],
  sourceId: ["source_id"],
  topic: ["topic"],
  region: ["region"],
  firstRunId: ["first_run_id"],
  clusterId: ["cluster_id"],
  brandFit: ["brand_fit"],
};

export const STORY_COLS: Cols = {
  title: ["title"],
  lastSeen: ["last_seen", enc(ts)],
  outletCount: ["outlet_count"],
  prevOutletCount: ["prev_outlet_count"],
  status: ["status"],
  corroboratedAt: ["corroborated_at", enc(ts)],
};

export const TEXT_COLS: Cols = {
  url: ["url"],
  fetchedAt: ["fetched_at", enc(ts)],
  status: ["status"],
  title: ["title"],
  byline: ["byline"],
  publishedAt: ["published_at", enc(ts)],
  text: ["text"],
  chars: ["chars"],
  via: ["via"],
};

export const QUOTE_COLS: Cols = {
  symbol: ["symbol"],
  price: ["price"],
  changePct: ["change_pct"],
  currency: ["currency"],
  marketTime: ["market_time", enc(ts)],
  fetchedAt: ["fetched_at", enc(ts)],
  stale: ["stale", enc(bool)],
};

export const CLUSTER_COLS: Cols = {
  label: ["label"],
  centroid: ["centroid", vecEnc],
  nItems: ["n_items"],
  firstSeenAt: ["first_seen_at", enc(ts)],
  lastSeenAt: ["last_seen_at", enc(ts)],
};
