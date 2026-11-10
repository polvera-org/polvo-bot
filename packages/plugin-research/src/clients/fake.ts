// In-memory stand-ins for every outside service, for tests (here and in the app's). They never
// touch the network and never spend money. Exported from `@polvo/plugin-research/testing`.
import { SLOTS } from "../config.js";
import type {
  ChatClient,
  ChatRequest,
  ChatResponse,
  ClientFactory,
  DeepapiClient,
  DeepapiResult,
  PageReader,
  ReadResult,
  WebClient,
} from "./types.js";
import { localEmbedder } from "./http.js";

// ── Web ─────────────────────────────────────────────────────────────────────

export type WebAnswer = { status: number; text: string } | string;

export interface FakeWeb extends WebClient {
  /** Every URL requested, in order. */
  calls: string[];
}

/** Answers by `route(url)`: a string is a 200 body, undefined is a 404. */
export function createFakeWeb(
  route: (url: string) => WebAnswer | undefined = () => undefined,
): FakeWeb {
  const calls: string[] = [];
  return {
    calls,
    get(url, o) {
      calls.push(url);
      if (o.signal.aborted) return Promise.reject(new Error("aborted"));
      const a = route(url);
      if (a === undefined) return Promise.resolve({ text: "", url, status: 404 });
      const r = typeof a === "string" ? { status: 200, text: a } : a;
      return Promise.resolve({ text: r.text.slice(0, o.maxBytes), url, status: r.status });
    },
  };
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** An RSS 2.0 document. */
export function rssXml(
  items: { title: string; link: string; description?: string; pubDate?: string }[],
): string {
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>Fixture feed</title>${items
    .map(
      (i) =>
        `<item><title>${xml(i.title)}</title><link>${xml(i.link)}</link><description>${xml(i.description ?? "")}</description>${
          i.pubDate ? `<pubDate>${i.pubDate}</pubDate>` : ""
        }</item>`,
    )
    .join("")}</channel></rss>`;
}

/** A Google News search answer: titles end in " - Publisher", each with its `<source>`. */
export function newsXml(
  items: {
    title: string;
    link: string;
    publisher: string;
    publisherUrl: string;
    pubDate?: string;
  }[],
): string {
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>News search</title>${items
    .map(
      (i) =>
        `<item><title>${xml(`${i.title} - ${i.publisher}`)}</title><link>${xml(i.link)}</link><description></description>${
          i.pubDate ? `<pubDate>${i.pubDate}</pubDate>` : ""
        }<source url="${xml(i.publisherUrl)}">${xml(i.publisher)}</source></item>`,
    )
    .join("")}</channel></rss>`;
}

// ── Reader ──────────────────────────────────────────────────────────────────

export interface FakeReader extends PageReader {
  calls: string[];
}

/** Pages by URL. A URL not listed reads as an error. */
export function createFakeReader(
  pages: Record<string, { title?: string; text: string; publishedAt?: string }> = {},
): FakeReader {
  const calls: string[] = [];
  return {
    calls,
    read(url) {
      calls.push(url);
      const p = pages[url];
      const r: ReadResult = p
        ? {
            url,
            status: "ok",
            title: p.title ?? null,
            byline: null,
            publishedAt: p.publishedAt ?? null,
            text: p.text,
            chars: p.text.length,
          }
        : {
            url,
            status: "error",
            title: null,
            byline: null,
            publishedAt: null,
            text: "",
            chars: 0,
            error: "not in the fixture",
          };
      return Promise.resolve(r);
    },
  };
}

// ── Chat ────────────────────────────────────────────────────────────────────

export type ChatAnswer = string | Partial<ChatResponse> | Error;

export interface FakeChat extends ChatClient {
  requests: ChatRequest[];
}

/** Answers with `handler`; an Error is thrown. Default cost: `costMicrousd` per call. */
export function createFakeChat(
  handler: (req: ChatRequest) => ChatAnswer,
  o: { costMicrousd?: number } = {},
): FakeChat {
  const requests: ChatRequest[] = [];
  return {
    requests,
    chat(req) {
      requests.push(req);
      const a = handler(req);
      if (a instanceof Error) return Promise.reject(a);
      const r = typeof a === "string" ? { content: a } : a;
      return Promise.resolve({
        content: r.content ?? "",
        citations: r.citations ?? [],
        costMicrousd: r.costMicrousd === undefined ? (o.costMicrousd ?? 1_000) : r.costMicrousd,
        requestId: r.requestId ?? null,
      });
    },
  };
}

/** The JSON payload of one fenced DATA block of a prompt. */
export function fencedData(text: string, name: string): unknown {
  const m = new RegExp(`<data-[0-9a-f]+ name="${name}">\\n([\\s\\S]*?)\\n</data-[0-9a-f]+>`).exec(
    text,
  );
  return m ? (JSON.parse(m[1]!) as unknown) : null;
}

const firstSentence = (t: string) => (/^[\s\S]*?[.!?](\s|$)/.exec(t)?.[0] ?? t).trim();

/**
 * A model that answers every prompt the stages send with plausible, valid JSON: enrichment echoes
 * the titles, "same story?" says no, web searches find `findings` (cited), and a dossier cites the
 * first sentence of its first source. Good enough to drive the whole pipeline offline.
 */
export function scriptedResearchModel(
  o: {
    findings?: { headline: string; url: string; publisher: string }[];
    corroborations?: { headline: string; url: string; publisher: string }[];
  } = {},
): (req: ChatRequest) => ChatAnswer {
  return (req) => {
    const system = req.messages.find((m) => m.role === "system")?.content ?? "";
    const user = req.messages.filter((m) => m.role === "user").at(-1)?.content ?? "";
    if (system.startsWith("You annotate media items")) {
      const topic = /^- ([a-z0-9-]+):/m.exec(system)?.[1];
      const items = (fencedData(user, "items") ?? []) as {
        ref: number;
        title: string;
        text: string;
      }[];
      return JSON.stringify({
        items: items.map((it) => ({
          ref: it.ref,
          summary: it.title || it.text.slice(0, 120) || "untitled",
          topic_label: (it.title || "item").split(/\s+/).slice(0, 3).join(" "),
          entities: { organisations: [], people: [], places: [], works: [] },
          topic_ids: topic ? [topic] : [],
          kind: "news",
          is_promo: false,
          quality: 2,
        })),
      });
    }
    if (system.startsWith("You compare two news headlines")) return '{"same":false}';
    if (system.startsWith("You are a wire editor checking a story")) {
      const list = o.corroborations ?? [];
      return {
        content: JSON.stringify({ articles: list }),
        citations: list.map((a) => a.url),
        costMicrousd: 30_000,
      };
    }
    if (system.startsWith("You are the wire editor of a research desk")) {
      const list = o.findings ?? [];
      return {
        content: JSON.stringify({
          findings: list.map((f) => ({
            ...f,
            why_it_matters: `${f.headline}.`,
            topic: "",
            published_at: null,
          })),
        }),
        citations: list.map((f) => f.url),
        costMicrousd: 30_000,
      };
    }
    if (system.startsWith("You are a research analyst")) {
      const sources = (fencedData(user, "sources") ?? []) as { id: string; text: string }[];
      const s1 = sources[0];
      if (!s1) return "{}";
      const sentence = firstSentence(s1.text);
      return JSON.stringify({
        headline: sentence,
        what_happened: sentence,
        claims: [
          { text: sentence, sources: [s1.id] },
          { text: "A claim with no source.", sources: ["S9"] },
        ],
        agreements: [],
        differences: [],
        open_questions: ["What happens next is not reported."],
        whats_new: "",
        why_it_matters: "",
        figures: [],
      });
    }
    return "{}";
  };
}

// ── DeepAPI ─────────────────────────────────────────────────────────────────

export interface FakeDeepapi extends DeepapiClient {
  calls: { path: string; body: Record<string, unknown>; idempotencyKey: string }[];
}

export function createFakeDeepapi(
  handler: (path: string, body: Record<string, unknown>) => unknown = () => ({ results: [] }),
  o: { costMicrousd?: number; balanceMicrousd?: number | null } = {},
): FakeDeepapi {
  const calls: FakeDeepapi["calls"] = [];
  return {
    calls,
    scrape(path, body, opts) {
      calls.push({ path, body, idempotencyKey: opts.idempotencyKey });
      const r: DeepapiResult = {
        output: handler(path, body),
        costMicrousd: o.costMicrousd ?? 10_000,
        requestId: null,
      };
      return Promise.resolve(r);
    },
    balance: () =>
      Promise.resolve(o.balanceMicrousd === undefined ? 50_000_000 : o.balanceMicrousd),
  };
}

// ── All of them ─────────────────────────────────────────────────────────────

export interface FakeClientsOptions {
  web?: FakeWeb;
  reader?: FakeReader;
  /** Offered only when the space has the OpenRouter key, like the real one. */
  chat?: FakeChat;
  /** Offered only when the space has the DeepAPI key. */
  deepapi?: FakeDeepapi;
}

/** A client factory over fakes. Embeddings use the free local embedder (deterministic, offline). */
export function fakeClients(
  o: FakeClientsOptions = {},
): ClientFactory & { web: FakeWeb; reader: FakeReader } {
  const web = o.web ?? createFakeWeb();
  const reader = o.reader ?? createFakeReader();
  const factory: ClientFactory = async ({ secrets }) => ({
    web,
    reader,
    embed: localEmbedder,
    chat: o.chat && (await secrets.has(SLOTS.openrouter)) ? o.chat : null,
    deepapi: o.deepapi && (await secrets.has(SLOTS.deepapi)) ? o.deepapi : null,
  });
  return Object.assign(factory, { web, reader });
}
