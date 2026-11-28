// A fake ElevenLabs on 127.0.0.1 and a port the OS picks: the API calls the plugin makes (workspace
// secrets, agents, voices, the conversation token, speech-to-text). For this package's tests, the
// API's tests and a development stack (point the plugin at `apiBase` through
// `POLVO_ELEVENLABS_API_BASE`).
//
// It is not ElevenLabs: it checks the `xi-api-key` header and the shapes the plugin sends, not
// permissions or limits, and it stores an agent as it was last sent. Every request is recorded
// without its API key. `failNext` makes the next matching request fail the way ElevenLabs would.
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { errorMessage } from "@polvo/base";

export interface FakeRequest {
  method: string;
  /** The path without the query. */
  path: string;
  query: Record<string, string>;
  /** The JSON body; for multipart, its text fields and `{ file: { type, size } }`. Null: none. */
  body: unknown;
  /** Whether `xi-api-key` held a key this fake knows. The key itself is never recorded. */
  keyOk: boolean;
}

export interface FakeVoiceEntry {
  voice_id: string;
  name: string;
  category?: string;
  preview_url?: string;
}

export interface FakeElevenLabs {
  /** `http://127.0.0.1:<port>`: the plugin's `apiBase`. */
  apiBase: string;
  /** A new API key the fake accepts. */
  addKey(): string;
  /** From now on this key is refused with a 401. */
  revoke(key: string): void;
  /** Workspace secrets by id, with their values (a test reads the voice key from here). */
  secrets: Map<string, { name: string; value: string }>;
  /** Agents by id, as last sent (create, then each update merged over it by top-level key). */
  agents: Map<string, Record<string, unknown>>;
  /** The account's voices, in order. Pages of `page_size`. */
  voices: FakeVoiceEntry[];
  /** What speech-to-text answers. */
  transcript: string;
  /** Tokens handed out, with their conversation and agent. */
  tokens: { token: string; conversationId: string; agentId: string }[];
  requests: FakeRequest[];
  /**
   * The next request whose method matches and whose path starts with `pathPrefix` answers
   * `status` with ElevenLabs' error body. `times` (default 1) requests in a row.
   */
  failNext(method: string, pathPrefix: string, status: number, message?: string, times?: number): void;
  /** Requests that reached the fake with this method and path prefix. */
  calls(method: string, pathPrefix: string): FakeRequest[];
  close(): Promise<void>;
}

const id = (prefix: string) => `${prefix}_${randomBytes(10).toString("hex")}`;

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function parseBody(req: IncomingMessage, raw: Buffer): Promise<unknown> {
  if (!raw.length) return null;
  const type = req.headers["content-type"] ?? "";
  if (type.startsWith("multipart/form-data")) {
    const form = await new Response(new Uint8Array(raw), { headers: { "content-type": type } }).formData();
    const out: Record<string, unknown> = {};
    for (const [k, v] of form.entries())
      out[k] = typeof v === "string" ? v : { type: v.type, size: v.size };
    return out;
  }
  try {
    return JSON.parse(raw.toString("utf8")) as unknown;
  } catch {
    // ignore: not JSON; the route answers 422 for a body it cannot read
    return raw.toString("utf8");
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export async function createFakeElevenLabs(): Promise<FakeElevenLabs> {
  const keys = new Set<string>();
  const failures: { method: string; prefix: string; status: number; message: string; left: number }[] = [];

  const fake: FakeElevenLabs = {
    apiBase: "",
    close: () => Promise.resolve(),
    addKey() {
      const k = `sk_fake_${randomBytes(16).toString("hex")}`;
      keys.add(k);
      return k;
    },
    revoke: (k) => void keys.delete(k),
    secrets: new Map(),
    agents: new Map(),
    voices: [
      { voice_id: "voice_rachel", name: "Rachel", category: "premade", preview_url: "https://example.test/rachel.mp3" },
      { voice_id: "voice_adam", name: "Adam", category: "premade" },
    ],
    transcript: "hello from the fake",
    tokens: [],
    requests: [],
    failNext(method, prefix, status, message = "The fake was told to fail.", times = 1) {
      failures.push({ method: method.toUpperCase(), prefix, status, message, left: times });
    },
    calls: (method, prefix) => fake.requests.filter((r) => r.method === method.toUpperCase() && r.path.startsWith(prefix)),
  };

  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const error = (res: ServerResponse, status: number, message: string, code = "error") =>
    send(res, status, { detail: { status: code, message } });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://fake");
    const method = (req.method ?? "GET").toUpperCase();
    const path = url.pathname;
    const raw = await readBody(req);
    const body = await parseBody(req, raw);
    const header = req.headers["xi-api-key"];
    const keyOk = typeof header === "string" && keys.has(header);
    fake.requests.push({ method, path, query: Object.fromEntries(url.searchParams), body, keyOk });

    if (!keyOk) return error(res, 401, "Invalid API key", "invalid_api_key");
    const failure = failures.find((f) => f.method === method && path.startsWith(f.prefix));
    if (failure) {
      failure.left -= 1;
      if (failure.left <= 0) failures.splice(failures.indexOf(failure), 1);
      return error(res, failure.status, failure.message);
    }

    // Workspace secrets.
    if (path === "/v1/convai/secrets" && method === "GET")
      return send(res, 200, {
        secrets: [...fake.secrets].map(([secret_id, s]) => ({ type: "stored", secret_id, name: s.name })),
      });
    if (path === "/v1/convai/secrets" && method === "POST") {
      if (!isObj(body) || body.type !== "new" || typeof body.name !== "string" || typeof body.value !== "string")
        return error(res, 422, "type new, name and value are required");
      const secretId = id("sec");
      fake.secrets.set(secretId, { name: body.name, value: body.value });
      return send(res, 200, { type: "stored", secret_id: secretId, name: body.name });
    }
    const secretMatch = /^\/v1\/convai\/secrets\/([^/]+)$/.exec(path);
    if (secretMatch && method === "PATCH") {
      const secretId = decodeURIComponent(secretMatch[1]!);
      if (!fake.secrets.has(secretId)) return error(res, 404, "Secret not found", "not_found");
      if (!isObj(body) || body.type !== "update" || typeof body.name !== "string" || typeof body.value !== "string")
        return error(res, 422, "type update, name and value are required");
      fake.secrets.set(secretId, { name: body.name, value: body.value });
      return send(res, 200, { type: "stored", secret_id: secretId, name: body.name });
    }

    // Agents.
    if (path === "/v1/convai/agents/create" && method === "POST") {
      if (!isObj(body) || !isObj(body.conversation_config)) return error(res, 422, "conversation_config is required");
      const agentId = id("agent");
      fake.agents.set(agentId, structuredClone(body));
      return send(res, 200, { agent_id: agentId });
    }
    if (path === "/v1/convai/agents" && method === "GET") {
      const size = Number(url.searchParams.get("page_size") ?? 30);
      const agents = [...fake.agents].slice(0, size).map(([agent_id, a]) => ({ agent_id, name: a.name ?? "" }));
      return send(res, 200, { agents, has_more: fake.agents.size > size });
    }
    const agentMatch = /^\/v1\/convai\/agents\/([^/]+)$/.exec(path);
    if (agentMatch) {
      const agentId = decodeURIComponent(agentMatch[1]!);
      const agent = fake.agents.get(agentId);
      if (!agent) return error(res, 404, "Agent not found", "not_found");
      if (method === "GET") return send(res, 200, { agent_id: agentId, ...agent });
      if (method === "PATCH") {
        if (!isObj(body)) return error(res, 422, "a JSON body is required");
        fake.agents.set(agentId, { ...agent, ...structuredClone(body) });
        return send(res, 200, { agent_id: agentId, ...fake.agents.get(agentId) });
      }
      if (method === "DELETE") {
        fake.agents.delete(agentId);
        return send(res, 200, {});
      }
    }

    // Voices, the conversation token, speech-to-text.
    if (path === "/v2/voices" && method === "GET") {
      const size = Math.min(100, Number(url.searchParams.get("page_size") ?? 10));
      const from = Number(url.searchParams.get("next_page_token") ?? 0);
      const voices = fake.voices.slice(from, from + size);
      const more = from + size < fake.voices.length;
      return send(res, 200, {
        voices,
        has_more: more,
        total_count: fake.voices.length,
        next_page_token: more ? String(from + size) : null,
      });
    }
    if (path === "/v1/convai/conversation/token" && method === "GET") {
      const agentId = url.searchParams.get("agent_id") ?? "";
      if (!fake.agents.has(agentId)) return error(res, 404, "Agent not found", "not_found");
      const t = { token: `tok_${randomBytes(12).toString("hex")}`, conversationId: id("conv"), agentId };
      fake.tokens.push(t);
      return send(res, 200, { token: t.token, conversation_id: t.conversationId });
    }
    if (path === "/v1/speech-to-text" && method === "POST") {
      if (!isObj(body) || typeof body.model_id !== "string" || !isObj(body.file))
        return error(res, 422, "model_id and file are required");
      return send(res, 200, { language_code: "eng", language_probability: 1, text: fake.transcript, words: [] });
    }
    return error(res, 404, "Not found", "not_found");
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((err: unknown) => {
      if (!res.headersSent) error(res, 500, errorMessage(err));
      else res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  fake.apiBase = `http://127.0.0.1:${port}`;
  fake.close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  return fake;
}
