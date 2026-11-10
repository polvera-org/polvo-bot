// A fake Slack on 127.0.0.1 and a port the OS picks: the Web API methods the plugin calls, and
// the Socket Mode WebSocket. For tests, for `assemble`'s end-to-end tests and for the app's
// development mode (point the plugin at `apiBase` through `POLVO_SLACK_API_BASE`).
//
// It is not Slack: it checks tokens and shapes, not permissions, rate limits or channel
// membership. `failNext` makes a method fail the way Slack would.
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { acceptWebSocket, type ServerSocket } from "./ws-server.js";

export interface FakeSlackApp {
  id: string;
  team: string;
  teamId: string;
  botToken: string;
  appToken: string;
  botUserId: string;
  botId: string;
  botName: string;
}

export interface FakePost {
  appId: string;
  channel: string;
  text: string;
  threadTs?: string;
  ts: string;
}

export interface FakeEnvelope {
  envelopeId: string;
  ts: string;
}

export interface FakeMessage {
  user: string;
  text?: string;
  /** Default: the DM `D` + the user id without its first letter. */
  channel?: string;
  /** Default `im` when the channel starts with D, else `channel`. */
  channel_type?: string;
  ts?: string;
  thread_ts?: string;
  subtype?: string;
  bot_id?: string;
  files?: unknown[];
  /** `app_mention` instead of `message`. */
  type?: "message" | "app_mention";
}

export interface FakeSlack {
  /** `http://127.0.0.1:<port>/api`: the plugin's `apiBase`. */
  apiBase: string;
  addApp(over?: Partial<FakeSlackApp>): FakeSlackApp;
  /** chat.postMessage calls that succeeded, in order. */
  posts: FakePost[];
  updates: { appId: string; channel: string; ts: string; text: string }[];
  reactions: { appId: string; op: "add" | "remove"; channel: string; ts: string; name: string }[];
  /** Every Web API call, without tokens or bodies. */
  calls: { appId: string | null; method: string; ok: boolean; error?: string }[];
  /** Envelope ids the client acknowledged. */
  acks: string[];
  /** Open sockets of an app now. */
  connections(appId: string): number;
  /** Sockets an app ever opened. */
  opened(appId: string): number;
  /** Sends a message event to the app's open sockets. Resolves once one is open. */
  message(appId: string, m: FakeMessage): Promise<FakeEnvelope>;
  /** Sends a raw envelope. */
  send(appId: string, envelope: Record<string, unknown>): Promise<void>;
  /** Slack's `disconnect` envelope (`warning`, `refresh_requested`, `link_disabled`). */
  disconnect(appId: string, reason: string): void;
  /** Drops the app's sockets without a close frame. */
  drop(appId: string): void;
  /** From now on the token is refused with `invalid_auth`. */
  revoke(appId: string, which: "bot" | "app"): void;
  /** The next call of `method` fails with this Slack error. */
  failNext(method: string, error: string, status?: number): void;
  /** Polls until `fn` returns something truthy. */
  waitFor<T>(
    fn: () => T | undefined | null | false | Promise<T | undefined | null | false>,
    timeoutMs?: number,
  ): Promise<T>;
  close(): Promise<void>;
}

type Body = Record<string, unknown>;

export async function createFakeSlack(): Promise<FakeSlack> {
  const apps = new Map<string, FakeSlackApp>();
  const revoked = new Set<string>();
  const tickets = new Map<string, string>();
  const sockets = new Map<string, Set<ServerSocket>>();
  const openedCount = new Map<string, number>();
  const failures = new Map<string, { error: string; status: number }[]>();
  let seq = 0;
  const nextTs = () => {
    seq += 1;
    return `${1_700_000_000 + seq}.${String(seq).padStart(6, "0")}`;
  };

  const fake: Omit<FakeSlack, "apiBase"> = {
    posts: [],
    updates: [],
    reactions: [],
    calls: [],
    acks: [],
    addApp(over = {}) {
      const n = apps.size + 1;
      const app: FakeSlackApp = {
        id: `A0FAKE${n}`,
        team: `Team ${n}`,
        teamId: `T0FAKE${n}`,
        botToken: `xoxb-fake-${n}-${randomUUID()}`,
        appToken: `xapp-fake-${n}-${randomUUID()}`,
        botUserId: `U0BOT${n}`,
        botId: `B0BOT${n}`,
        botName: `polvo${n === 1 ? "" : n}`,
        ...over,
      };
      apps.set(app.id, app);
      return app;
    },
    connections: (appId) => [...(sockets.get(appId) ?? [])].filter((s) => s.open).length,
    opened: (appId) => openedCount.get(appId) ?? 0,
    async message(appId, m) {
      const app = apps.get(appId);
      if (!app) throw new Error(`no fake app ${appId}`);
      const ts = m.ts ?? nextTs();
      const channel = m.channel ?? `D${m.user.slice(1)}`;
      const event: Body = {
        type: m.type ?? "message",
        user: m.user,
        text: m.text ?? "",
        ts,
        channel,
        event_ts: ts,
        ...(m.type === "app_mention"
          ? {}
          : { channel_type: m.channel_type ?? (channel.startsWith("D") ? "im" : "channel") }),
        ...(m.thread_ts ? { thread_ts: m.thread_ts } : {}),
        ...(m.subtype ? { subtype: m.subtype } : {}),
        ...(m.bot_id ? { bot_id: m.bot_id } : {}),
        ...(m.files ? { files: m.files } : {}),
      };
      const envelopeId = randomUUID();
      await fake.send(appId, {
        envelope_id: envelopeId,
        type: "events_api",
        accepts_response_payload: false,
        payload: {
          token: "unused",
          team_id: app.teamId,
          api_app_id: app.id,
          event,
          type: "event_callback",
          event_id: `Ev${seq}`,
          event_time: Math.floor(Date.now() / 1000),
        },
      });
      return { envelopeId, ts };
    },
    async send(appId, envelope) {
      await fake.waitFor(() => fake.connections(appId) > 0, 5_000);
      for (const s of sockets.get(appId) ?? []) if (s.open) s.send(JSON.stringify(envelope));
    },
    disconnect(appId, reason) {
      for (const s of sockets.get(appId) ?? [])
        if (s.open)
          s.send(JSON.stringify({ type: "disconnect", reason, debug_info: { host: "fake" } }));
    },
    drop(appId) {
      for (const s of sockets.get(appId) ?? []) s.destroy();
    },
    revoke(appId, which) {
      const app = apps.get(appId);
      if (app) revoked.add(which === "bot" ? app.botToken : app.appToken);
    },
    failNext(method, error, status = 200) {
      const list = failures.get(method) ?? [];
      list.push({ error, status });
      failures.set(method, list);
    },
    async waitFor(fn, timeoutMs = 3_000) {
      const until = Date.now() + timeoutMs;
      for (;;) {
        const v = await fn();
        if (v) return v;
        if (Date.now() > until) throw new Error("waitFor: timed out");
        await new Promise((r) => setTimeout(r, 10));
      }
    },
    close: () => Promise.resolve(),
  };

  const byToken = (token: string | null): { app: FakeSlackApp; kind: "bot" | "app" } | null => {
    if (!token || revoked.has(token)) return null;
    for (const app of apps.values()) {
      if (app.botToken === token) return { app, kind: "bot" };
      if (app.appToken === token) return { app, kind: "app" };
    }
    return null;
  };

  function handle(method: string, auth: ReturnType<typeof byToken>, body: Body): Body {
    if (!auth) return { ok: false, error: "invalid_auth" };
    const { app, kind } = auth;
    if (method === "apps.connections.open") {
      if (kind !== "app") return { ok: false, error: "not_allowed_token_type" };
      const ticket = randomUUID();
      tickets.set(ticket, app.id);
      return { ok: true, url: `${wsBase}/link/?ticket=${ticket}&app_id=${app.id}` };
    }
    if (kind !== "bot") return { ok: false, error: "not_allowed_token_type" };
    switch (method) {
      case "auth.test":
        return {
          ok: true,
          url: `https://${app.team.toLowerCase().replace(/\s+/g, "-")}.slack.com/`,
          team: app.team,
          user: app.botName,
          team_id: app.teamId,
          user_id: app.botUserId,
          bot_id: app.botId,
        };
      case "chat.postMessage": {
        let channel = typeof body.channel === "string" ? body.channel : "";
        if (!channel) return { ok: false, error: "channel_not_found" };
        if (/^U[A-Z0-9]+$/.test(channel)) channel = `D${channel.slice(1)}`;
        if (typeof body.text !== "string" || !body.text) return { ok: false, error: "no_text" };
        const ts = nextTs();
        fake.posts.push({
          appId: app.id,
          channel,
          text: body.text,
          ts,
          ...(typeof body.thread_ts === "string" ? { threadTs: body.thread_ts } : {}),
        });
        return { ok: true, channel, ts, message: { text: body.text, ts } };
      }
      case "chat.update":
        fake.updates.push({
          appId: app.id,
          channel: String(body.channel),
          ts: String(body.ts),
          text: String(body.text),
        });
        return { ok: true, channel: body.channel, ts: body.ts };
      case "reactions.add":
      case "reactions.remove":
        fake.reactions.push({
          appId: app.id,
          op: method === "reactions.add" ? "add" : "remove",
          channel: String(body.channel),
          ts: String(body.timestamp),
          name: String(body.name),
        });
        return { ok: true };
      case "conversations.open": {
        const users = typeof body.users === "string" ? body.users : "";
        if (!/^U[A-Z0-9]+$/.test(users)) return { ok: false, error: "user_not_found" };
        return { ok: true, channel: { id: `D${users.slice(1)}` } };
      }
      default:
        return { ok: false, error: "unknown_method" };
    }
  }

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const method = (req.url ?? "").replace(/^\/api\//, "").split("?")[0] ?? "";
      const header = req.headers.authorization ?? "";
      const auth = byToken(header.startsWith("Bearer ") ? header.slice(7) : null);
      let body: Body = {};
      try {
        body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Body) : {};
      } catch {
        body = {};
      }
      const failure = failures.get(method)?.shift();
      const out: Body = failure ? { ok: false, error: failure.error } : handle(method, auth, body);
      fake.calls.push({
        appId: auth?.app.id ?? null,
        method,
        ok: out.ok === true,
        ...(out.ok ? {} : { error: String(out.error) }),
      });
      res.writeHead(failure?.status ?? 200, { "content-type": "application/json" });
      res.end(JSON.stringify(out));
    });
  });

  server.on("upgrade", (req: IncomingMessage, sock) => {
    const url = new URL(req.url ?? "/", "http://fake");
    const ticket = url.searchParams.get("ticket") ?? "";
    const appId = tickets.get(ticket);
    tickets.delete(ticket); // one use, as Slack's
    if (!appId) {
      sock.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
      return;
    }
    let ws: ServerSocket | null = null;
    ws = acceptWebSocket(req, sock, {
      onText(text) {
        try {
          const v = JSON.parse(text) as { envelope_id?: unknown };
          if (typeof v.envelope_id === "string") fake.acks.push(v.envelope_id);
        } catch {
          /* not JSON: ignored */
        }
      },
      onClose() {
        if (ws) sockets.get(appId)?.delete(ws);
      },
    });
    if (!ws) return;
    const set = sockets.get(appId) ?? new Set();
    set.add(ws);
    sockets.set(appId, set);
    openedCount.set(appId, (openedCount.get(appId) ?? 0) + 1);
    ws.send(
      JSON.stringify({
        type: "hello",
        num_connections: set.size,
        debug_info: { host: "fake" },
        connection_info: { app_id: appId },
      }),
    );
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const wsBase = `ws://127.0.0.1:${port}`;

  return {
    ...fake,
    apiBase: `http://127.0.0.1:${port}/api`,
    async close() {
      for (const set of sockets.values()) for (const s of set) s.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
