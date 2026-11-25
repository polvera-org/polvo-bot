// Every outside service the stages use sits behind one of these small interfaces. The real ones
// (`./http.ts`) use `fetch`; the fakes (`./fake.ts`, exported from `@polvo/plugin-research/testing`)
// answer from memory, so every test runs offline and spends nothing.
import type { Logger, PluginSecrets } from "@polvo/kernel";

import { ResearchError } from "../errors.js";

import type { ResearchConfig } from "../config.js";

/**
 * A failed outside call. `billed` says whether the provider may have charged for it: `no` for a
 * definite refusal (an HTTP 4xx before any work), `unknown` when the request may have been served
 * (a dropped connection, a body that did not parse). Unknown costs are counted at the estimate.
 */
export class ClientError extends ResearchError {
  readonly billed: "no" | "unknown";
  readonly costMicrousd: number | null;
  constructor(
    message: string,
    o: { billed: "no" | "unknown"; costMicrousd?: number | null; cause?: unknown },
  ) {
    super("client", message, o.cause === undefined ? {} : { cause: o.cause });
    this.name = "ClientError";
    this.billed = o.billed;
    this.costMicrousd = o.costMicrousd ?? null;
  }
}

/** Free HTTP reads of public documents: feeds and Google News searches. */
export interface WebClient {
  /** GETs a public URL (refusing private addresses) and returns the body as text, capped at `maxBytes`. */
  get(
    url: string,
    o: { signal: AbortSignal; accept?: string; maxBytes: number },
  ): Promise<{ text: string; url: string; status: number }>;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  maxTokens: number;
  temperature?: number;
  /** Ask for a JSON object. */
  json?: boolean;
  timeoutMs?: number;
  signal: AbortSignal;
}

export interface ChatResponse {
  content: string;
  /** URLs the model actually cited (search models). */
  citations: string[];
  /** What the provider billed; null when it did not say. */
  costMicrousd: number | null;
  requestId: string | null;
}

/** An LLM through OpenRouter. Needs the `openrouterKey` slot. */
export interface ChatClient {
  chat(req: ChatRequest): Promise<ChatResponse>;
}

/** Texts in, one 768-dimension vector per text out, same order. */
export interface EmbedClient {
  model: string;
  embed(texts: string[], signal: AbortSignal): Promise<number[][]>;
}

export interface DeepapiResult {
  output: unknown;
  costMicrousd: number | null;
  requestId: string | null;
}

/** DeepAPI scrapes (social and GitHub search). Needs the `deepapiKey` slot. */
export interface DeepapiClient {
  /** One scrape, polled to the end. `maxCostMicrousd` is sent so the provider refuses anything dearer. */
  scrape(
    path: string,
    body: Record<string, unknown>,
    o: { signal: AbortSignal; idempotencyKey: string; maxCostMicrousd: number },
  ): Promise<DeepapiResult>;
  /** The account balance in micro-USD (free call), or null when it cannot be read. */
  balance(signal: AbortSignal): Promise<number | null>;
}

export type ReadStatus = "ok" | "thin" | "paywall" | "blocked" | "error";

export interface ReadResult {
  url: string;
  status: ReadStatus;
  title: string | null;
  byline: string | null;
  publishedAt: string | null;
  text: string;
  chars: number;
  /** Short reason when status is not ok. */
  error?: string;
}

/** Full text of one public article page. Free. */
export interface PageReader {
  read(url: string, signal: AbortSignal): Promise<ReadResult>;
}

/** What one tool call may use. A paid client is null when its key is not set. */
export interface Clients {
  web: WebClient;
  reader: PageReader;
  embed: EmbedClient;
  chat: ChatClient | null;
  deepapi: DeepapiClient | null;
}

export interface ClientContext {
  /** The tool's own plugin secrets; a real client reads a key inside `secrets.use` per request. */
  secrets: PluginSecrets;
  config: ResearchConfig;
  log: Logger;
}

/** Builds the clients for one tool call. The plugin's default builds the real ones. */
export type ClientFactory = (ctx: ClientContext) => Promise<Clients>;
