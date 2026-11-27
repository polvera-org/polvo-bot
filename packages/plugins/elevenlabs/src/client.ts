// A small typed client for the ElevenLabs calls this plugin makes, and nothing else. It is built
// inside `ctx.secrets.use("apiKey", ...)` (scope.ts `withApi`) and dropped when the callback ends,
// so the API key lives no longer than one action. Paths and payloads follow the spike's working
// scripts (`voice/brain-agent.mjs`) and ElevenLabs' own SDK; the README says which were run against
// the real service and which only against the fake (`@polvo/plugin-elevenlabs/testing`).
//
// Errors are `ElevenLabsError`s whose message is for the owner: the status and ElevenLabs' own
// short reason, with the API key and any voice key scrubbed out. The raw body never leaves here.
import { clip, isRecord } from "@polvo/base";
import { z } from "zod";

import { ElevenLabsError } from "./errors.js";

/** The speech-to-text model (`POST /v1/speech-to-text`), ElevenLabs' current Scribe. */
export const STT_MODEL = "scribe_v2";
/** Voices asked for per page (`GET /v2/voices` allows up to 100). */
export const VOICES_PAGE_SIZE = 100;
const TIMEOUT_MS = 20_000;
const TRANSCRIBE_TIMEOUT_MS = 60_000;

/** A voice as the picker needs it. */
export interface ElevenLabsVoice {
  voiceId: string;
  name: string;
  category: string | null;
  previewUrl: string | null;
}

/** The JSON body of an agent create or update: built by `agentBody` (agents.ts). */
export type AgentBody = Record<string, unknown>;

export interface ElevenLabsApi {
  /** `POST /v1/convai/secrets`: a new workspace secret. */
  createSecret(o: { name: string; value: string }): Promise<{ secretId: string }>;
  /** `PATCH /v1/convai/secrets/{id}`: the same secret, a new value. Agents that point at it follow. */
  updateSecret(secretId: string, o: { name: string; value: string }): Promise<void>;
  /** `POST /v1/convai/agents/create`. */
  createAgent(body: AgentBody): Promise<{ agentId: string }>;
  /** `PATCH /v1/convai/agents/{id}`. */
  updateAgent(agentId: string, body: AgentBody): Promise<void>;
  /** `DELETE /v1/convai/agents/{id}`. */
  deleteAgent(agentId: string): Promise<void>;
  /** `GET /v2/voices`: one page of the account's voices. */
  voices(o?: { pageToken?: string }): Promise<{ voices: ElevenLabsVoice[]; nextPageToken: string | null }>;
  /** `GET /v1/convai/conversation/token`: a WebRTC token for one conversation, and its id. */
  conversationToken(agentId: string): Promise<{ token: string; conversationId: string }>;
  /** `POST /v1/speech-to-text`, multipart: the text of a recording. */
  transcribe(audio: Uint8Array, mime: string): Promise<{ text: string }>;
  /** `GET /v1/convai/agents?page_size=1`: resolves when the key may read Agents. Cheap, changes nothing. */
  checkKey(): Promise<void>;
}

export interface ElevenLabsApiOptions {
  apiBase: string;
  apiKey: string;
  fetch?: typeof fetch;
  signal?: AbortSignal;
}

const secretAnswer = z.object({ secret_id: z.string().min(1) });
const agentAnswer = z.object({ agent_id: z.string().min(1) });
const tokenAnswer = z.object({ token: z.string().min(1), conversation_id: z.string().min(1) });
const textAnswer = z.object({ text: z.string() });
const voicesAnswer = z.object({
  voices: z.array(
    z.object({
      voice_id: z.string().min(1),
      name: z.string().nullish(),
      category: z.string().nullish(),
      preview_url: z.string().nullish(),
    }),
  ),
  next_page_token: z.string().nullish(),
});

/** ElevenLabs' short reason from an error body (`{ detail: { message } }` or `{ detail: "..." }`). */
function reasonOf(body: unknown): string | null {
  if (!isRecord(body)) return null;
  const d = body.detail;
  if (typeof d === "string") return d;
  if (isRecord(d) && typeof d.message === "string") return d.message;
  // A validation error: a list of `{ msg }`.
  const first: unknown = Array.isArray(d) ? d[0] : undefined;
  return isRecord(first) && typeof first.msg === "string" ? first.msg : null;
}

/** What a status means for the owner, before ElevenLabs' own words. */
function sayStatus(status: number): string {
  if (status === 401) return "ElevenLabs refused the API key";
  if (status === 403) return "The ElevenLabs API key lacks a permission this needs";
  if (status === 404) return "ElevenLabs does not know that item";
  if (status === 422) return "ElevenLabs refused the request";
  if (status === 429) return "ElevenLabs is rate limiting this key";
  if (status >= 500) return "ElevenLabs had an error";
  return `ElevenLabs answered ${status}`;
}

export function createElevenLabsApi(o: ElevenLabsApiOptions): ElevenLabsApi {
  const doFetch = o.fetch ?? fetch;
  /** Takes out the API key and anything shaped like a voice key. */
  const scrub = (text: string) =>
    (o.apiKey ? text.split(o.apiKey).join("[key]") : text).replace(/pvk_[A-Za-z0-9_-]+/g, "[voice key]");

  async function call(
    method: string,
    path: string,
    init: { json?: unknown; form?: FormData; timeoutMs?: number } = {},
  ): Promise<unknown> {
    const timeout = AbortSignal.timeout(init.timeoutMs ?? TIMEOUT_MS);
    const signal = o.signal ? AbortSignal.any([o.signal, timeout]) : timeout;
    let res: Response;
    try {
      res = await doFetch(`${o.apiBase}${path}`, {
        method,
        headers: {
          "xi-api-key": o.apiKey,
          accept: "application/json",
          ...(init.json !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : {}),
        ...(init.form ? { body: init.form } : {}),
        signal,
      });
    } catch (err) {
      throw new ElevenLabsError("network", "ElevenLabs could not be reached. Try again in a minute.", {
        cause: err,
        details: { method, path },
      });
    }
    const text = await res.text().catch(() => ""); // ignore: an unreadable body is judged by the status
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      // ignore: not JSON; the status says what happened
      body = null;
    }
    if (!res.ok) {
      const reason = reasonOf(body);
      const said = reason ? `${sayStatus(res.status)}: ${clip(scrub(reason), 200)}` : sayStatus(res.status);
      throw new ElevenLabsError("upstream", `${said}.`, { details: { status: res.status, method, path } });
    }
    return body;
  }

  function parse<T>(schema: z.ZodType<T>, body: unknown, what: string): T {
    const r = schema.safeParse(body);
    if (!r.success)
      throw new ElevenLabsError("network", `ElevenLabs answered ${what} in a shape Polvo does not know.`, {
        cause: r.error,
      });
    return r.data;
  }

  return {
    async createSecret({ name, value }) {
      const body = await call("POST", "/v1/convai/secrets", { json: { type: "new", name, value } });
      return { secretId: parse(secretAnswer, body, "the new secret").secret_id };
    },
    async updateSecret(secretId, { name, value }) {
      await call("PATCH", `/v1/convai/secrets/${encodeURIComponent(secretId)}`, {
        json: { type: "update", name, value },
      });
    },
    async createAgent(agent) {
      const body = await call("POST", "/v1/convai/agents/create", { json: agent });
      return { agentId: parse(agentAnswer, body, "the new agent").agent_id };
    },
    async updateAgent(agentId, agent) {
      await call("PATCH", `/v1/convai/agents/${encodeURIComponent(agentId)}`, { json: agent });
    },
    async deleteAgent(agentId) {
      await call("DELETE", `/v1/convai/agents/${encodeURIComponent(agentId)}`);
    },
    async voices(q = {}) {
      const params = new URLSearchParams({ page_size: String(VOICES_PAGE_SIZE) });
      if (q.pageToken) params.set("next_page_token", q.pageToken);
      const body = parse(voicesAnswer, await call("GET", `/v2/voices?${params}`), "the voices");
      return {
        voices: body.voices.map((v) => ({
          voiceId: v.voice_id,
          name: v.name ?? v.voice_id,
          category: v.category ?? null,
          previewUrl: v.preview_url ?? null,
        })),
        nextPageToken: body.next_page_token ?? null,
      };
    },
    async conversationToken(agentId) {
      const params = new URLSearchParams({ agent_id: agentId });
      const body = parse(tokenAnswer, await call("GET", `/v1/convai/conversation/token?${params}`), "the token");
      return { token: body.token, conversationId: body.conversation_id };
    },
    async transcribe(audio, mime) {
      const form = new FormData();
      form.append("model_id", STT_MODEL);
      form.append("file", new Blob([new Uint8Array(audio)], { type: mime }), "audio");
      const body = await call("POST", "/v1/speech-to-text", { form, timeoutMs: TRANSCRIBE_TIMEOUT_MS });
      return { text: parse(textAnswer, body, "the transcript").text };
    },
    async checkKey() {
      await call("GET", "/v1/convai/agents?page_size=1");
    },
  };
}
