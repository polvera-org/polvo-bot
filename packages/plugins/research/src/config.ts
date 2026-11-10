// The plugin's settings as data (architecture 2.4), and their parsed form. Lists are entered one
// item per line (a `;` also separates), because the settings form has no list field.
import type { SettingsSchema } from "@polvo/kernel";

import { hash8 } from "./text/urls.js";

/** Secret slots. Both are optional: without them the paid steps are skipped, not failed. */
export const SLOTS = { openrouter: "openrouterKey", deepapi: "deepapiKey" } as const;

export const THOROUGHNESS = ["light", "standard", "deep"] as const;
export type Thoroughness = (typeof THOROUGHNESS)[number];

export const settings: SettingsSchema = {
  fields: [
    {
      key: "topics",
      kind: "text",
      label: "Topics you follow",
      help: "One per line, as `id: what it covers`, for example `tools: new developer tools and releases`. Stories are scored by how well they fit these.",
    },
    {
      key: "language",
      kind: "text",
      label: "Language",
      help: "Language code for summaries and the news edition, for example `en` or `pt-BR`.",
      default: "en",
    },
    {
      key: "rssFeeds",
      kind: "text",
      label: "RSS and Atom feeds",
      help: "Free. One per line: `name | feed URL | topic id`. The topic id is optional.",
    },
    {
      key: "newsSearches",
      kind: "text",
      label: "News searches",
      help: "Free, through Google News RSS. One search per line: `query | topic id`.",
    },
    {
      key: "webSearches",
      kind: "text",
      label: "Web searches (paid)",
      help: "Run by Perplexity Sonar through OpenRouter, about $0.02 to $0.10 each. One focus per line: `focus | topic id`. Needs the OpenRouter key.",
    },
    {
      key: "socialSearches",
      kind: "text",
      label: "Social and GitHub searches (paid)",
      help: "Run by DeepAPI, about $0.01 to $0.10 each. One per line: `platform kind query`, where platform is x, youtube, tiktok, instagram or github and kind is search, hashtag or profile. Needs the DeepAPI key.",
    },
    {
      key: "thoroughness",
      kind: "select",
      label: "Thoroughness",
      help: "How much each run reads and spends. Light: a few cents a day. Standard (the default): tens of cents. Deep: up to a few dollars.",
      options: [
        { value: "light", label: "Light" },
        { value: "standard", label: "Standard" },
        { value: "deep", label: "Deep" },
      ],
    },
    {
      key: "ollamaUrl",
      kind: "text",
      label: "Embedding service (optional)",
      help: "An Ollama address serving a 768-dimension model, for example `http://127.0.0.1:11434`. Without it a free built-in method is used, which groups fewer stories together.",
    },
    {
      key: "embedModel",
      kind: "text",
      label: "Embedding model",
      help: "Used only with the embedding service.",
      default: "nomic-embed-text-v2-moe",
    },
    {
      key: "openrouterKey",
      kind: "secret",
      label: "OpenRouter key",
      help: "Optional. Enables summaries, web searches, story checks and the daily dossiers. Create one at openrouter.ai under Keys.",
      credentialType: "api_key",
    },
    {
      key: "deepapiKey",
      kind: "secret",
      label: "DeepAPI key",
      help: "Optional. Enables the social and GitHub searches. Create one at deepapi.co under API keys.",
      credentialType: "api_key",
    },
  ],
  actions: [{ id: "try", label: "Try the sources" }],
};

export interface Topic {
  id: string;
  description: string;
}
export interface RssSource {
  kind: "rss";
  key: string;
  name: string;
  url: string;
  topic: string;
}
export interface NewsSearch {
  kind: "gnews";
  key: string;
  q: string;
  topic: string;
}
export interface WebSearch {
  kind: "sonar";
  key: string;
  q: string;
  topic: string;
}
export const SOCIAL_PLATFORMS_ALLOWED = ["x", "youtube", "tiktok", "instagram", "github"] as const;
export interface SocialSearch {
  kind: "deepapi";
  key: string;
  platform: (typeof SOCIAL_PLATFORMS_ALLOWED)[number];
  searchKind: "search" | "hashtag" | "profile";
  query: string;
  topic: string;
}
export type Source = RssSource | NewsSearch | WebSearch | SocialSearch;

/** Per-run limits that thoroughness sets. Money limits are whole micro-USD. */
export interface Limits {
  /** Web searches per run (rotating through the list). */
  webSearchesPerRun: number;
  /** Social searches per run (rotating). */
  socialSearchesPerRun: number;
  /** Items enriched per run, newest first. */
  enrichPerRun: number;
  /** Stories corroborated per run. */
  corroborateTop: number;
  /** Paid corroboration searches per day (space time zone). */
  sonarPerDay: number;
  /** Stories given a dossier per day. */
  dossierTop: number;
}

const LIMITS: Record<Thoroughness, Limits> = {
  light: {
    webSearchesPerRun: 1,
    socialSearchesPerRun: 0,
    enrichPerRun: 40,
    corroborateTop: 5,
    sonarPerDay: 0,
    dossierTop: 3,
  },
  standard: {
    webSearchesPerRun: 1,
    socialSearchesPerRun: 2,
    enrichPerRun: 120,
    corroborateTop: 15,
    sonarPerDay: 6,
    dossierTop: 8,
  },
  deep: {
    webSearchesPerRun: 4,
    socialSearchesPerRun: 8,
    enrichPerRun: 240,
    corroborateTop: 25,
    sonarPerDay: 15,
    dossierTop: 12,
  },
};

export interface ResearchConfig {
  topics: Topic[];
  language: string;
  sources: Source[];
  thoroughness: Thoroughness;
  limits: Limits;
  ollamaUrl: string | null;
  embedModel: string;
  /** Lines that could not be read, as sentences for health. */
  problems: string[];
}

const lines = (v: unknown): string[] =>
  (typeof v === "string" ? v : "")
    .split(/[\n;]/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));

const parts = (line: string): string[] => line.split("|").map((p) => p.trim());

const text = (v: unknown, fallback: string): string =>
  typeof v === "string" && v.trim() ? v.trim() : fallback;

const DEFAULT_TOPIC = "general";

/** Reads the stored settings. Never throws: an unusable line is skipped and named in `problems`. */
export function parseConfig(raw: Readonly<Record<string, unknown>>): ResearchConfig {
  const problems: string[] = [];
  const topics: Topic[] = [];
  for (const line of lines(raw.topics)) {
    const at = line.indexOf(":");
    const id = (at > 0 ? line.slice(0, at) : line).trim().toLowerCase().replace(/\s+/g, "-");
    const description = (at > 0 ? line.slice(at + 1) : line).trim();
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(id) || !description) {
      problems.push(`Topic "${line.slice(0, 40)}" needs the form "id: description".`);
      continue;
    }
    if (!topics.some((t) => t.id === id)) topics.push({ id, description });
  }
  const topicOf = (t: string | undefined) => {
    const id = (t ?? "").toLowerCase();
    return id && topics.some((x) => x.id === id) ? id : (topics[0]?.id ?? DEFAULT_TOPIC);
  };

  const sources: Source[] = [];
  for (const line of lines(raw.rssFeeds)) {
    const [name, url, topic] = parts(line);
    if (!name || !url || !/^https?:\/\//i.test(url)) {
      problems.push(`Feed "${line.slice(0, 40)}" needs the form "name | URL".`);
      continue;
    }
    sources.push({ kind: "rss", key: `rss:${name}`, name, url, topic: topicOf(topic) });
  }
  for (const line of lines(raw.newsSearches)) {
    const [q, topic] = parts(line);
    if (!q) continue;
    sources.push({ kind: "gnews", key: `gnews:${hash8(q)}`, q, topic: topicOf(topic) });
  }
  for (const line of lines(raw.webSearches)) {
    const [q, topic] = parts(line);
    if (!q) continue;
    sources.push({ kind: "sonar", key: `sonar:${hash8(q)}`, q, topic: topicOf(topic) });
  }
  for (const line of lines(raw.socialSearches)) {
    const [head, topic] = parts(line);
    const m = /^(\S+)\s+(search|hashtag|profile)\s+(.+)$/i.exec(head ?? "");
    const platform = m?.[1]?.toLowerCase() as SocialSearch["platform"] | undefined;
    if (!m || !platform || !SOCIAL_PLATFORMS_ALLOWED.includes(platform)) {
      problems.push(`Social search "${line.slice(0, 40)}" needs the form "platform kind query".`);
      continue;
    }
    const searchKind = m[2]!.toLowerCase() as SocialSearch["searchKind"];
    if (platform === "github" && searchKind !== "search") {
      problems.push(`GitHub supports only "github search <query>".`);
      continue;
    }
    if (platform === "instagram" && searchKind === "search") {
      problems.push(`Instagram supports "hashtag" and "profile", not "search".`);
      continue;
    }
    const query = m[3]!.trim();
    sources.push({
      kind: "deepapi",
      key: `deepapi:${platform}:${searchKind}:${hash8(query)}`,
      platform,
      searchKind,
      query,
      topic: topicOf(topic),
    });
  }

  const t = raw.thoroughness;
  const thoroughness: Thoroughness = THOROUGHNESS.includes(t as Thoroughness)
    ? (t as Thoroughness)
    : "standard";
  const ollama = text(raw.ollamaUrl, "");
  return {
    topics,
    language: text(raw.language, "en"),
    sources,
    thoroughness,
    limits: LIMITS[thoroughness],
    ollamaUrl: /^https?:\/\//i.test(ollama) ? ollama.replace(/\/+$/, "") : null,
    embedModel: text(raw.embedModel, "nomic-embed-text-v2-moe"),
    problems,
  };
}

/** Plain-language name of the language, for prompts. */
export const languageName = (lang: string): string =>
  /^pt/i.test(lang) ? "Portuguese (Brazil)" : /^es/i.test(lang) ? "Spanish" : "English";

/** Google News edition for the language. */
export const editionOf = (lang: string) =>
  /^pt/i.test(lang)
    ? { hl: "pt-BR", gl: "BR", ceid: "BR:pt-419" }
    : { hl: "en-US", gl: "US", ceid: "US:en" };
