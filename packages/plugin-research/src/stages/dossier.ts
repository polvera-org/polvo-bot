// Stage `dossier`: once a day, a cited analysis of the top corroborated stories over the full text
// of up to three sources each. Ported from cib `packages/research/src/dossier.ts` (prompt, validator)
// and `buildDossiers` in `apps/pulse/src/research.ts`. The model's output is untrusted: anything
// without a valid source id, or with a number not literally in the cited text, is dropped.
import { claimDossierDay, getItemText, putDossier, putItemText } from "@polvo/db/research";

import { languageName } from "../config.js";
import { dbNow } from "../store/db.js";
import type { ReadResult } from "../clients/types.js";
import { BudgetRefused } from "../spend.js";
import { fence, parseJsonObject } from "../text/prompt.js";
import { domainOf, outletDomain } from "../text/urls.js";
import { rankStories } from "./corroborate.js";
import { add, box, errorText, ESTIMATE, localTime, type Counts, type StageEnv } from "./env.js";

export const DOSSIER_MODEL = "anthropic/claude-haiku-4.5";
export const MAX_SOURCES = 3;
export const PER_SOURCE_CHARS = 12_000;
export const FIRST_HOUR = 6;
const MAX_READ_ATTEMPTS = 6;
const TEXT_CACHE_DAYS = 7;
const BOX_MS = 8 * 60_000;
const MAX_TOKENS = 3500;

export type SourceId = string;

export interface Dossier {
  headline: string;
  what_happened: string;
  claims: { text: string; sources: SourceId[] }[];
  agreements: string[];
  differences: { point: string; by_source: Record<SourceId, string> }[];
  open_questions: string[];
  whats_new: string;
  why_it_matters: string;
  figures: { value: string; source: SourceId }[];
}

export interface DossierSource {
  id: SourceId;
  url: string;
  title: string | null;
  text: string;
  publishedAt: string | null;
}

const SYSTEM = `You are a research analyst preparing a dossier on one news story for a small team. Write in {{LANG}}.

You receive, as DATA: the story headline and up to three full article texts, each with an id (S1, S2, S3).
The topics followed below are trusted context for the "why_it_matters" field only.

Rules:
- Use only facts present in the article texts. Do not add outside knowledge. If the texts do not say it, it is an open question.
- Every claim cites at least one source id. A claim that no text supports must not appear.
- "figures" are numbers, amounts, dates or percentages that matter. Copy each value exactly as it is written in the cited text.
- "agreements" are points that two or more sources state the same way.
- "differences" are points where sources disagree or give different details (numbers, causes, framing). Give each source's own wording in by_source, keyed by source id. Use only when two or more sources differ.
- "open_questions" are things the texts leave unanswered or that only one source asserts.
- "whats_new" is what this story adds compared with common background, in one or two sentences.
- "why_it_matters" connects the story to the topics followed in one or two sentences. Be concrete; no hype.

Return ONLY this JSON object, no prose:
{
  "headline": string,
  "what_happened": string,
  "claims": [{"text": string, "sources": ["S1"]}],
  "agreements": [string],
  "differences": [{"point": string, "by_source": {"S1": string, "S2": string}}],
  "open_questions": [string],
  "whats_new": string,
  "why_it_matters": string,
  "figures": [{"value": string, "source": "S1"}]
}`;

// ── Validation (pure) ───────────────────────────────────────────────────────

const norm = (s: string): string => s.replace(/\s+/g, " ").toLowerCase();
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** True when `value` appears literally (whitespace and case aside) in `text`. */
export const appearsIn = (value: string, text: string): boolean => {
  const needle = norm(value).trim();
  return needle.length > 0 && norm(text).includes(needle);
};

/** Numeric tokens ("12", "9.2", "1,200", "3%") without trailing sentence punctuation. */
export const numbersIn = (text: string): string[] =>
  (text.match(/\d[\d.,]*%?/g) ?? []).map((n) => n.replace(/[.,]+$/, "")).filter(Boolean);

/** The number on its own boundaries: "3" is not in "2023" or "2.35"; "3%" is in "fell 3%". */
function hasNumber(n: string, text: string): boolean {
  const escaped = norm(n).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<!\\d)(?<!\\d[.,])${escaped}(?!\\d)(?![.,]\\d)`).test(norm(text));
}

/** Every number of `text` appears in at least one source text. A text without numbers passes. */
export const numbersSupported = (text: string, sourceTexts: readonly string[]): boolean =>
  numbersIn(text).every((n) => sourceTexts.some((t) => hasNumber(n, t)));

const supportedSentences = (text: string, all: readonly string[]): string =>
  text
    .split(/(?<=[.!?])\s+/)
    .filter((s) => numbersSupported(s, all))
    .join(" ")
    .trim();

/**
 * Sanitises raw model JSON against the sources it may cite. Never throws. Null when nothing usable
 * is left (no `what_happened`, or no claim with a valid source).
 */
export function validateDossier(
  raw: unknown,
  sources: Pick<DossierSource, "id" | "text">[],
  fallbackHeadline = "",
): Dossier | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const texts = new Map(sources.map((s) => [s.id, s.text]));
  const all = [...texts.values()];
  const validIds = (v: unknown): SourceId[] =>
    [...new Set(strList(v))].filter((id) => texts.has(id));
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? (v as unknown[]) : []);

  const claims = list(r.claims).flatMap((c) => {
    const text = str(rec(c).text);
    const ids = validIds(rec(c).sources);
    return text &&
      ids.length &&
      numbersSupported(
        text,
        ids.map((id) => texts.get(id)!),
      )
      ? [{ text, sources: ids }]
      : [];
  });
  const differences = list(r.differences).flatMap((d) => {
    const point = str(rec(d).point);
    const by = Object.entries(rec(rec(d).by_source))
      .filter(([id, t]) => texts.has(id) && str(t) && numbersSupported(str(t), [texts.get(id)!]))
      .map(([id, t]) => [id, str(t)] as const);
    return point &&
      by.length >= 2 &&
      numbersSupported(
        point,
        by.map(([id]) => texts.get(id)!),
      )
      ? [{ point, by_source: Object.fromEntries(by) }]
      : [];
  });
  const sentences = (v: unknown) =>
    strList(v)
      .map((x) => supportedSentences(x, all))
      .filter(Boolean);
  const figures = list(r.figures).flatMap((f) => {
    const value = str(rec(f).value);
    const id = str(rec(f).source);
    const text = texts.get(id);
    return value && text !== undefined && appearsIn(value, text) ? [{ value, source: id }] : [];
  });
  const whatHappened = supportedSentences(str(r.what_happened), all);
  if (!whatHappened || !claims.length) return null;
  return {
    headline: supportedSentences(str(r.headline), all) || fallbackHeadline,
    what_happened: whatHappened,
    claims,
    agreements: sentences(r.agreements),
    differences,
    open_questions: sentences(r.open_questions),
    whats_new: supportedSentences(str(r.whats_new), all),
    why_it_matters: supportedSentences(str(r.why_it_matters), all),
    figures,
  };
}

/** Trusted instructions outside the fence, scraped text inside it. */
export function buildMessages(
  o: { title: string; topics: string[]; lang: string },
  sources: DossierSource[],
): { system: string; user: string } {
  const f = fence();
  const user = [
    f.preamble,
    `Topics followed (trusted):\n${o.topics.length ? o.topics.map((t) => `- ${t}`).join("\n") : "- (none given)"}`,
    f.block("story", { headline: o.title }),
    f.block(
      "sources",
      sources.map((s) => ({
        id: s.id,
        domain: domainOf(s.url),
        url: s.url,
        title: s.title,
        published_at: s.publishedAt,
        text: s.text.slice(0, PER_SOURCE_CHARS),
      })),
    ),
  ].join("\n\n");
  return { system: SYSTEM.replaceAll("{{LANG}}", languageName(o.lang)), user };
}

// ── Reading sources ─────────────────────────────────────────────────────────

/** A cached read when fresh, else a free read through the page reader, then cached. */
async function readCached(
  env: StageEnv,
  url: string,
  signal: AbortSignal,
  counts: Counts,
): Promise<ReadResult> {
  const cached = await env.store.run(env.space, async (h) => {
    const row = await getItemText(h.db, url);
    return row &&
      row.fetchedAt.getTime() > (await dbNow(h)).getTime() - TEXT_CACHE_DAYS * 86_400_000
      ? row
      : null;
  });
  if (cached) {
    add(counts, "reads_cached");
    return {
      url,
      status: cached.status as ReadResult["status"],
      title: cached.title,
      byline: cached.byline,
      publishedAt: cached.publishedAt?.toISOString() ?? null,
      text: cached.text ?? "",
      chars: cached.chars,
    };
  }
  let read: ReadResult;
  try {
    read = await env.clients.reader.read(url, signal);
  } catch (err) {
    read = {
      url,
      status: "error",
      title: null,
      byline: null,
      publishedAt: null,
      text: "",
      chars: 0,
      error: errorText(err),
    };
  }
  add(counts, "reads");
  const published = read.publishedAt ? new Date(read.publishedAt) : null;
  await env.store.run(env.space, ({ db }) =>
    putItemText(db, {
      url,
      status: read.status,
      title: read.title,
      byline: read.byline,
      publishedAt: published && !Number.isNaN(published.getTime()) ? published : null,
      text: read.status === "ok" ? read.text : null,
      chars: read.chars,
      via: "raw",
    }),
  );
  return read;
}

/** Up to three full texts from distinct outlets: the space's own items first, then by overlap. */
async function readStorySources(
  env: StageEnv,
  storyId: number,
  signal: AbortSignal,
  counts: Counts,
): Promise<ReadResult[]> {
  const rows = await env.store.run(env.space, ({ sql }) =>
    sql<{ url: string }>(
      `select url from (
         select i.url_canonical as url, 0 as pri, 1::real as overlap from rs_story_items si
           join rs_items i on i.id = si.item_id where si.story_id = $1 and si.role = 'source'
         union all
         select url, case when found_via = 'pulse' then 0 else 1 end, overlap from rs_story_sources where story_id = $1
       ) x order by pri, overlap desc nulls last, url`,
      [storyId],
    ),
  );
  const texts: ReadResult[] = [];
  const outlets = new Set<string>();
  const tried = new Set<string>();
  let attempts = 0;
  for (const { url } of rows) {
    if (texts.length >= MAX_SOURCES || attempts >= MAX_READ_ATTEMPTS || signal.aborted) break;
    if (tried.has(url) || domainOf(url) === "news.google.com") continue; // an unresolved Google link has nothing to read
    tried.add(url);
    const outlet = outletDomain(url);
    if (outlets.has(outlet)) continue;
    attempts++;
    const read = await readCached(env, url, signal, counts);
    if (read.status === "ok" && read.text) {
      texts.push(read);
      outlets.add(outlet);
    }
  }
  return texts;
}

async function generate(
  env: StageEnv,
  story: { id: number; title: string },
  texts: ReadResult[],
  signal: AbortSignal,
): Promise<{ dossier: Dossier; sources: DossierSource[] } | null> {
  const chat = env.clients.chat!;
  const sources: DossierSource[] = texts.slice(0, MAX_SOURCES).map((t, i) => ({
    id: `S${i + 1}`,
    url: t.url,
    title: t.title,
    publishedAt: t.publishedAt,
    text: t.text.slice(0, PER_SOURCE_CHARS),
  }));
  const { system, user } = buildMessages(
    {
      title: story.title,
      topics: env.config.topics.map((t) => `${t.id}: ${t.description}`),
      lang: env.config.language,
    },
    sources,
  );
  const content = await env.meter.paid("dossier", ESTIMATE.dossier, async () => {
    const r = await chat.chat({
      model: DOSSIER_MODEL,
      maxTokens: MAX_TOKENS,
      temperature: 0.2,
      json: true,
      timeoutMs: 120_000,
      signal,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    });
    return { value: r.content, costMicrousd: r.costMicrousd };
  });
  const dossier = validateDossier(parseJsonObject(content), sources, story.title);
  return dossier ? { dossier, sources } : null;
}

/**
 * The daily pass. Runs once per local day of the space, from 06:00; without the OpenRouter key it
 * does nothing. A pass that produced nothing (box hit, every story failed) gives the day back, so a
 * later run may try again.
 */
export async function dossier(env: StageEnv): Promise<Counts> {
  const counts: Counts = {};
  if (!env.clients.chat) {
    add(counts, "skipped_no_key");
    return counts;
  }
  const at = env.now();
  const local = localTime(at, env.space.timezone);
  if (local.hour < FIRST_HOUR) {
    add(counts, "skipped_not_due");
    return counts;
  }
  const claimed = await env.store.run(env.space, ({ db }) => claimDossierDay(db, local.day));
  if (!claimed) {
    add(counts, "skipped_done_today");
    return counts;
  }
  const release = () =>
    env.store.run(env.space, ({ sql }) =>
      sql("delete from rs_dossier_days where day = $1", [local.day]),
    );
  try {
    const signal = box(env.signal, BOX_MS);
    const stories = await env.store.run(env.space, (h) =>
      rankStories(h, "dossier", env.config.limits.dossierTop),
    );
    add(counts, "selected", stories.length);
    for (const story of stories) {
      if (signal.aborted) {
        counts.box_hit = 1;
        break;
      }
      if (env.meter.refused) {
        add(counts, "skipped_budget");
        continue;
      }
      try {
        const texts = await readStorySources(env, story.id, signal, counts);
        if (!texts.length) {
          add(counts, "no_text");
          continue;
        }
        const made = await generate(env, story, texts, signal);
        if (!made) {
          add(counts, "failed");
          continue;
        }
        await env.store.run(env.space, ({ db }) =>
          putDossier(db, {
            storyId: story.id,
            model: DOSSIER_MODEL,
            json: {
              ...made.dossier,
              sources: made.sources.map(({ id, url, title, publishedAt }) => ({
                id,
                url,
                title,
                published_at: publishedAt,
              })),
            },
          }),
        );
        add(counts, "dossiers");
      } catch (err) {
        if (err instanceof BudgetRefused) add(counts, "skipped_budget");
        else {
          add(counts, "failed");
          env.log.warn({ err: errorText(err), storyId: story.id }, "a dossier failed");
        }
      }
    }
    if (!counts.dossiers && (counts.box_hit || counts.failed || counts.skipped_budget)) {
      await release();
      counts.day_released = 1;
    }
    return counts;
  } catch (err) {
    await release();
    throw err;
  }
}
