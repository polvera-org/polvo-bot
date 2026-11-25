// The real clients, over `fetch`. Ported from cib `apps/pulse/src/collect/*.ts`, `embed.ts`,
// `packages/research/src/openrouter.ts` and `read.ts`. None of this runs in the tests: there are no
// keys for these services on the development machine, so it is unverified against the live APIs
// (README, "What is verified").
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";

import { errorMessage } from "@polvo/base";
import type { Logger, PluginSecrets } from "@polvo/kernel";
import { openRouterCitations, readCapped } from "@polvo/web-tools";

import { SLOTS, type ResearchConfig } from "../config.js";
import { ResearchError } from "../errors.js";
import { decodeEntities, stripHtml } from "../text/html.js";
import { localEmbed, EMBED_DIM } from "../text/vec.js";
import { resolvePublicUrl, type Lookup } from "./guard.js";
import {
  ClientError,
  type ChatClient,
  type ClientFactory,
  type Clients,
  type DeepapiClient,
  type EmbedClient,
  type PageReader,
  type ReadResult,
  type WebClient,
} from "./types.js";

export type FetchImpl = (url: string | URL, init?: RequestInit) => Promise<Response>;

const USER_AGENT = "polvo-research/1.0 (feed reader)";
const MAX_REDIRECTS = 5;
const OPENROUTER = "https://openrouter.ai/api/v1/chat/completions";
const DEEPAPI = "https://deepapi.co";

/**
 * One GET to `url`, connected to `address` and nowhere else (S-06): the name is never looked up
 * again, so a rebinding answer cannot move the connection. TLS still checks the certificate
 * against the URL's host name. The body is asked for uncompressed.
 */
export function pinnedFetch(
  url: URL,
  address: string,
  init: { headers: Record<string, string>; signal?: AbortSignal },
): Promise<Response> {
  const family = isIP(address) === 6 ? 6 : 4;
  const lookup = (
    _host: string,
    opts: { all?: boolean } | undefined,
    cb: (...args: unknown[]) => void,
  ): void => {
    if (opts?.all) cb(null, [{ address, family }]);
    else cb(null, address, family);
  };
  const send = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = send(
      url,
      {
        method: "GET",
        headers: { ...init.headers, "Accept-Encoding": "identity" },
        lookup: lookup as never,
        ...(init.signal ? { signal: init.signal } : {}),
      },
      (res) => {
        const headers = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (v === undefined) continue;
          if (Array.isArray(v)) for (const item of v) headers.append(k, item);
          else headers.set(k, String(v));
        }
        const status = res.statusCode ?? 502;
        const empty = status === 204 || status === 304 || status < 200;
        try {
          resolve(
            new Response(empty ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>), {
              status: status < 200 || status > 599 ? 502 : status,
              headers,
            }),
          );
        } catch (err) {
          res.destroy();
          reject(err instanceof Error ? err : new Error(String(err)));
        }
        if (empty) res.resume();
      },
    );
    req.on("error", reject);
    req.end();
  });
}

/**
 * GET with redirects followed by hand, each hop checked against private addresses and connected
 * to the address that was checked. `fetch` (tests) replaces the pinned connection.
 */
export function createWebClient(o: { fetch?: FetchImpl; lookup?: Lookup } = {}): WebClient {
  return {
    async get(url, { signal, accept, maxBytes }) {
      let current = url;
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const vetted = await resolvePublicUrl(current, o.lookup);
        const headers = { "User-Agent": USER_AGENT, Accept: accept ?? "*/*" };
        const res = o.fetch
          ? await o.fetch(current, { headers, redirect: "manual", signal })
          : await pinnedFetch(vetted.url, vetted.address, { headers, signal });
        const location = res.headers.get("location");
        if (res.status >= 300 && res.status < 400 && location) {
          await res.body?.cancel().catch(() => undefined); // ignore: the body is not read
          current = new URL(location, current).href;
          continue;
        }
        if (!res.ok) {
          await res.body?.cancel().catch(() => undefined); // ignore: the body is not read
          return { text: "", url: current, status: res.status };
        }
        return { text: await readCapped(res, maxBytes), url: current, status: res.status };
      }
      throw new ResearchError("upstream", `too many redirects from ${url}`);
    },
  };
}

// ── OpenRouter ──────────────────────────────────────────────────────────────

function apiKeyOf(secret: { type: string } & Record<string, unknown>): string {
  const value = secret.value;
  if (typeof value !== "string" || !value)
    throw new ResearchError("bad_key", "the key is not an API key");
  return value;
}

export function createChatClient(o: { secrets: PluginSecrets; fetch?: FetchImpl }): ChatClient {
  const doFetch = o.fetch ?? fetch;
  return {
    async chat(req) {
      const signal = AbortSignal.any([AbortSignal.timeout(req.timeoutMs ?? 90_000), req.signal]);
      let res: Response;
      try {
        res = await o.secrets.use(SLOTS.openrouter, (secret) =>
          doFetch(OPENROUTER, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${apiKeyOf(secret as never)}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              model: req.model,
              messages: req.messages,
              max_tokens: req.maxTokens,
              usage: { include: true },
              ...(req.temperature === undefined ? {} : { temperature: req.temperature }),
              ...(req.json ? { response_format: { type: "json_object" } } : {}),
            }),
            signal,
          }),
        );
      } catch (err) {
        throw new ClientError(`openrouter: ${errorMessage(err)}`, {
          billed: "unknown",
          cause: err,
        });
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined); // ignore: the body is not read
        throw new ClientError(`openrouter: HTTP ${res.status}`, { billed: "no" });
      }
      let body: Record<string, unknown>;
      try {
        body = (await res.json()) as Record<string, unknown>;
      } catch (err) {
        throw new ClientError(`openrouter: ${errorMessage(err)}`, {
          billed: "unknown",
          cause: err,
        });
      }
      const usage = body.usage as { cost?: unknown } | undefined;
      const choice = (body.choices as { message?: Record<string, unknown> }[] | undefined)?.[0];
      const citations = openRouterCitations(body).map((c) => c.url);
      return {
        content: typeof choice?.message?.content === "string" ? choice.message.content : "",
        citations,
        costMicrousd: typeof usage?.cost === "number" ? Math.round(usage.cost * 1e6) : null,
        requestId: typeof body.id === "string" ? body.id : null,
      };
    },
  };
}

// ── DeepAPI ─────────────────────────────────────────────────────────────────

export function createDeepapiClient(o: {
  secrets: PluginSecrets;
  fetch?: FetchImpl;
  baseUrl?: string;
  pollDeadlineMs?: number;
  log?: Pick<Logger, "debug">;
}): DeepapiClient {
  const doFetch = o.fetch ?? fetch;
  const base = o.baseUrl ?? DEEPAPI;
  const call = (path: string, init: RequestInit) =>
    o.secrets.use(SLOTS.deepapi, (secret) =>
      doFetch(`${base}${path}`, {
        ...init,
        headers: {
          ...(init.headers as Record<string, string>),
          Authorization: `Bearer ${apiKeyOf(secret as never)}`,
          "Content-Type": "application/json",
        },
      }),
    );
  const envelope = async (res: Response): Promise<Record<string, unknown>> => {
    const text = await res.text();
    try {
      const body = JSON.parse(text) as unknown;
      if (body && typeof body === "object")
        return { ...(body as Record<string, unknown>), httpStatus: res.status };
    } catch {
      // ignore: not JSON; judged by its status just below
    }
    // A plain 4xx (not 408 or 429) proves the request was refused; anything else may have billed.
    const definitive =
      res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429;
    return { status: "failed", definitive, error: { message: `HTTP ${res.status}` } };
  };
  return {
    async scrape(path, body, { signal, idempotencyKey, maxCostMicrousd }) {
      let last: Record<string, unknown> = {};
      try {
        last = await envelope(
          await call(path, {
            method: "POST",
            headers: { "Idempotency-Key": idempotencyKey },
            body: JSON.stringify({ ...body, maxCostMicrousd }),
            signal: AbortSignal.any([AbortSignal.timeout(70_000), signal]),
          }),
        );
        const deadline = Date.now() + (o.pollDeadlineMs ?? 100_000);
        for (;;) {
          const next = last.next as
            { method?: string; path?: string; afterSecs?: number } | undefined;
          if (next?.method !== "GET" || !next.path?.startsWith("/v1/requests/")) break;
          if (Date.now() > deadline)
            throw new ResearchError("timeout", "still running after the poll deadline");
          await sleep((next.afterSecs ?? 5) * 1000, undefined, { signal });
          last = await envelope(await call(next.path, { method: "GET", signal }));
        }
      } catch (err) {
        throw new ClientError(`deepapi: ${errorMessage(err)}`, { billed: "unknown", cause: err });
      }
      const debit = typeof last.debitMicrousd === "number" ? last.debitMicrousd : null;
      if (last.status === "failed" || last.error) {
        const message = (last.error as { message?: string } | undefined)?.message ?? "failed";
        const definitive = last.definitive ?? last.status === "failed";
        throw new ClientError(`deepapi: ${message}`, {
          billed: definitive && !debit ? "no" : "unknown",
          costMicrousd: debit,
        });
      }
      return {
        output: last.output,
        costMicrousd: debit,
        requestId: typeof last.requestId === "string" ? last.requestId : null,
      };
    },
    async balance(signal) {
      try {
        const res = await call("/v1/balance", {
          method: "GET",
          signal: AbortSignal.any([AbortSignal.timeout(15_000), signal]),
        });
        if (!res.ok) return null;
        const body = (await res.json()) as {
          balance?: { availableMicrousd?: unknown };
          availableMicrousd?: unknown;
        };
        const v = body.balance?.availableMicrousd ?? body.availableMicrousd;
        return typeof v === "number" ? v : null;
      } catch (err) {
        o.log?.debug({ err }, "deepapi balance could not be read");
        return null;
      }
    },
  };
}

// ── Embeddings ──────────────────────────────────────────────────────────────

/** The free built-in embedder (hashed bag of words). */
export const localEmbedder: EmbedClient = {
  model: "local-hash-768",
  embed: (texts) => Promise.resolve(texts.map(localEmbed)),
};

/** Ollama `/api/embed` in batches of 32. The address is the owner's own service (often loopback). */
export function createOllamaEmbedder(o: {
  url: string;
  model: string;
  fetch?: FetchImpl;
  timeoutMs?: number;
}): EmbedClient {
  const doFetch = o.fetch ?? fetch;
  const endpoint = new URL("/api/embed", o.url);
  return {
    model: o.model,
    async embed(texts, signal) {
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += 32) {
        const batch = texts.slice(i, i + 32);
        const res = await doFetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model: o.model, input: batch }),
          signal: AbortSignal.any([AbortSignal.timeout(o.timeoutMs ?? 30_000), signal]),
        });
        if (!res.ok) throw new ResearchError("upstream", `embedding service: HTTP ${res.status}`);
        const { embeddings } = (await res.json()) as { embeddings?: unknown };
        if (!Array.isArray(embeddings) || embeddings.length !== batch.length)
          throw new ResearchError(
            "upstream",
            "embedding service: response size does not match the request",
          );
        for (const e of embeddings) {
          if (!Array.isArray(e) || e.length !== EMBED_DIM)
            throw new ResearchError(
              "upstream",
              `embedding service: expected ${EMBED_DIM} dimensions`,
            );
          out.push(e.map(Number));
        }
      }
      return out;
    },
  };
}

// ── Page reader ─────────────────────────────────────────────────────────────

const MIN_CHARS = 600;
const MAX_TEXT_CHARS = 20_000;
const MAX_PAGE_BYTES = 3 * 1024 * 1024;
const PAYWALL =
  /(subscribe to (continue|read)|this (article|content) is for subscribers|assine para (ler|continuar)|exclusivo para assinantes)/i;

const meta = (html: string, name: string): string | null => {
  const re = new RegExp(
    `<meta[^>]+(?:property|name)\\s*=\\s*["']${name}["'][^>]*content\\s*=\\s*["']([^"']*)["']|<meta[^>]+content\\s*=\\s*["']([^"']*)["'][^>]*(?:property|name)\\s*=\\s*["']${name}["']`,
    "i",
  );
  const m = re.exec(html);
  const v = m?.[1] ?? m?.[2];
  return v ? decodeEntities(v).trim() || null : null;
};

/** Title, byline, date and main text of an article page. Rough: the largest of article, main, body. */
export function extractArticle(html: string): Omit<ReadResult, "url" | "status" | "chars"> {
  const title =
    meta(html, "og:title") ?? (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim() || null);
  const pick = (tag: string) => new RegExp(`<${tag}[\\s>][\\s\\S]*?</${tag}>`, "gi");
  const candidates = [
    ...(html.match(pick("article")) ?? []),
    ...(html.match(pick("main")) ?? []),
    ...(html.match(pick("body")) ?? []),
  ].map((block) =>
    stripHtml(block.replace(/<(nav|header|footer|aside|form|figure)[\s>][\s\S]*?<\/\1>/gi, " ")),
  );
  const text = candidates.sort((a, b) => b.length - a.length)[0] ?? stripHtml(html);
  return {
    title: title ? stripHtml(title) : null,
    byline: meta(html, "author") ?? meta(html, "article:author"),
    publishedAt: meta(html, "article:published_time"),
    text: text.slice(0, MAX_TEXT_CHARS),
  };
}

/** robots.txt rules for user-agent `*` and ours: is this path disallowed? */
export function robotsDisallows(robots: string, path: string): boolean {
  let applies = false;
  const rules: { allow: boolean; prefix: string }[] = [];
  for (const raw of robots.split("\n")) {
    const line = raw.replace(/#.*/, "").trim();
    const m = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line);
    if (!m) continue;
    const field = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (field === "user-agent") applies = value === "*" || /polvo/i.test(value);
    else if (applies && (field === "disallow" || field === "allow") && value)
      rules.push({ allow: field === "allow", prefix: value });
  }
  const match = rules
    .filter((r) => path.startsWith(r.prefix))
    .sort((a, b) => b.prefix.length - a.prefix.length)[0];
  return Boolean(match && !match.allow);
}

/** Reads article pages politely: robots.txt honoured, one request per domain per second. */
export function createPageReader(o: { web: WebClient; spacingMs?: number }): PageReader {
  const robots = new Map<string, Promise<string>>();
  const last = new Map<string, number>();
  const spacing = o.spacingMs ?? 1000;
  return {
    async read(url, signal) {
      const fail = (status: ReadResult["status"], error: string): ReadResult => ({
        url,
        status,
        title: null,
        byline: null,
        publishedAt: null,
        text: "",
        chars: 0,
        error,
      });
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        // ignore: not a URL, reported as such
        return fail("error", "invalid URL");
      }
      try {
        const origin = parsed.origin;
        if (!robots.has(origin))
          robots.set(
            origin,
            o.web
              .get(`${origin}/robots.txt`, { signal, maxBytes: 256 * 1024 })
              .then((r) => (r.status === 200 ? r.text : ""))
              .catch(() => ""), // ignore: no robots.txt to read means no rules
          );
        if (robotsDisallows(await robots.get(origin)!, parsed.pathname))
          return fail("blocked", "robots.txt disallows it");
        const wait = (last.get(parsed.host) ?? 0) + spacing - Date.now();
        if (wait > 0) await sleep(wait, undefined, { signal });
        last.set(parsed.host, Date.now());
        const res = await o.web.get(url, { signal, accept: "text/html", maxBytes: MAX_PAGE_BYTES });
        if (res.status === 401 || res.status === 403 || res.status === 429)
          return fail("blocked", `HTTP ${res.status}`);
        if (res.status !== 200) return fail("error", `HTTP ${res.status}`);
        const article = extractArticle(res.text);
        const status =
          PAYWALL.test(res.text) && article.text.length < MIN_CHARS * 3
            ? "paywall"
            : article.text.length < MIN_CHARS
              ? "thin"
              : "ok";
        return { url, status, ...article, chars: article.text.length };
      } catch (err) {
        return fail("error", errorMessage(err).slice(0, 200));
      }
    },
  };
}

/** The plugin's default: real clients, paid ones only when their key is set. */
export function httpClients(o: { fetch?: FetchImpl; lookup?: Lookup } = {}): ClientFactory {
  return async ({
    secrets,
    config,
    log,
  }: {
    secrets: PluginSecrets;
    config: ResearchConfig;
    log?: Pick<Logger, "debug">;
  }) => {
    const web = createWebClient(o);
    const clients: Clients = {
      web,
      reader: createPageReader({ web }),
      embed: config.ollamaUrl
        ? createOllamaEmbedder({
            url: config.ollamaUrl,
            model: config.embedModel,
            ...(o.fetch ? { fetch: o.fetch } : {}),
          })
        : localEmbedder,
      chat: (await secrets.has(SLOTS.openrouter))
        ? createChatClient({ secrets, ...(o.fetch ? { fetch: o.fetch } : {}) })
        : null,
      deepapi: (await secrets.has(SLOTS.deepapi))
        ? createDeepapiClient({
            secrets,
            ...(o.fetch ? { fetch: o.fetch } : {}),
            ...(log ? { log } : {}),
          })
        : null,
    };
    return clients;
  };
}
