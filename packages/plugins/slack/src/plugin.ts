// The Slack plugin: manifest and settings, one Socket Mode connection per space where it is on
// (SLK-9: one Slack app per space), the `slack` channel, the `slack_post` tool and the
// `slack.message` / `slack.send` automation steps.
//
// What the host passes in `HostContext.env` (optional; the plugin reads no process.env):
//   POLVO_SLACK_API_BASE   Web API base URL. Default https://slack.com/api. Development points
//                          it at the fake from `@polvo/plugin-slack/testing`.
import {
  Audit,
  channelMessageTrigger,
  definePlugin,
  Intake,
  nodeFromTool,
  parseTrustedSenders,
  Redact,
  TRUSTED_SENDERS_KEY,
  type Channel,
  type NodeType,
  type Plugin,
  type PluginFacts,
  type PluginHealth,
  type PluginSecrets,
  type SpaceContext,
  type SpaceRef,
} from "@polvo/kernel";
import { z } from "zod";

import {
  createSlackApi,
  isAuthError,
  SlackApiError,
  type FetchLike,
  type SlackApi,
} from "./api.js";
import {
  APP_TOKEN,
  BOT_TOKEN,
  createSpaceSlack,
  type Identity,
  type SpaceSlack,
} from "./client.js";
import { createHub, type Hub, type HubState, type SocketFactory, type SocketLike } from "./hub.js";
import { interpret, SLACK_CHANNEL_ID, splitKey } from "./inbound.js";
import { splitText, toMrkdwn } from "./markdown.js";
import { memorySentLogs, type SentLogFactory } from "./sent-log.js";
import { slackAppManifest, slackSetupGuide, SLACK_APP_TOKEN_SCOPE } from "./setup.js";
import { createSlackPostTool, SLACK_POST_MAX } from "./tool.js";

export const SLACK_PLUGIN_ID = "slack";
/** The reaction put on the owner's message while an agent works on it. */
export const WORKING_REACTION = "eyes";

/** Never called: the definitions are read for their names and words only. */
const inert = (): never => {
  throw new Error("not available while the plugin is switched off");
};

/** What the plugins page says about Slack, also while it is off. */
export const SLACK_FACTS: PluginFacts = {
  abilities: [
    "Be messaged from Slack, in the same conversation you have here.",
    "Start an automation when you write in Slack.",
    "Post to Slack, once you have approved the exact text.",
  ],
  needs: [
    "A Slack app for this space, made from the manifest below, with its two tokens.",
    "Your Slack member ID, so only you can give orders.",
  ],
  contributes() {
    const tool = createSlackPostTool({ slackFor: inert, sentLog: inert });
    return {
      harnesses: [],
      channels: [{ id: SLACK_CHANNEL_ID, name: "Slack" }],
      tools: [{ name: tool.name, label: tool.title, description: tool.description }],
      automationNodes: [
        {
          type: "slack.message",
          kind: "trigger",
          label: "A Slack message",
          description:
            "Starts when you write to the bot in Slack: a direct message, a mention, or any message of yours in a channel it watches.",
        },
        {
          type: "slack.send",
          kind: "action",
          label: "Send to Slack",
          description: "Posts a message in Slack, after you approve the exact text.",
        },
      ],
      bundles: [],
    };
  },
  setupGuide: () => ({
    ...slackSetupGuide,
    steps: slackSetupGuide.steps.map((s) => ({ ...s })),
    scopes: slackSetupGuide.scopes.map((s) => ({ ...s })),
    events: slackSetupGuide.events.map((e) => ({ ...e })),
    manifest: slackAppManifest(),
  }),
  // Settings › Logins › "Slack" fills the bot token, the same slot as Plugins › Slack.
  loginSlot: BOT_TOKEN,
};

export interface SlackPluginOptions {
  /** Web API base. Default: `POLVO_SLACK_API_BASE` from the host env, else Slack. */
  apiBase?: string;
  fetch?: FetchLike;
  /** Opens a WebSocket. Default: Node's global `WebSocket`. */
  socket?: SocketFactory;
  /** Where `slack_post` records what it sent. Default: in memory, per space. */
  sentLog?: SentLogFactory;
  timing?: {
    backoffMs?: number;
    maxBackoffMs?: number;
    helloTimeoutMs?: number;
    /** Minimum gap between two posts. Default 1000. */
    postGapMs?: number;
    /** Web API retries on 429, 5xx and network errors. Default 3. */
    apiRetries?: number;
  };
}

/** Bounded set of recent keys. */
function recent(max: number) {
  const keys = new Set<string>();
  return {
    has: (k: string) => keys.has(k),
    /** False when the key was already there. */
    add(k: string): boolean {
      if (keys.has(k)) return false;
      keys.add(k);
      if (keys.size > max) keys.delete(keys.values().next().value!);
      return true;
    },
  };
}

const defaultSocket: SocketFactory = (url) => {
  const Ctor = (globalThis as { WebSocket?: new (url: string) => SocketLike }).WebSocket;
  if (!Ctor) throw new Error("this Node has no global WebSocket (Node 22 or later is needed)");
  return new Ctor(url);
};

const errorCode = (err: unknown): string =>
  err instanceof SlackApiError ? err.slackError : err instanceof Error ? err.message : "error";

const list = (items: string[]) =>
  items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

/** Owner-facing words for a refused token. */
function refusedMessage(by: "bot" | "app" | "socket", code: string): string {
  if (by === "socket")
    return 'Socket Mode is off in your Slack app. Turn it on under "Socket Mode" in the app\'s settings, then save these settings again.';
  if (by === "app")
    return `Slack refused the app token: create one with \`${SLACK_APP_TOKEN_SCOPE}\` under "Basic Information", "App-Level Tokens", paste it here and save (Slack said ${code}).`;
  return `Slack refused the bot token: copy the "Bot User OAuth Token" (it starts with xoxb-) again from "OAuth & Permissions", paste it here and save (Slack said ${code}).`;
}

/** Owner-facing words for a post that failed. */
function postHint(code: string): string {
  switch (code) {
    case "not_in_channel":
      return "Invite the bot to that channel with /invite.";
    case "channel_not_found":
      return "Check the channel, and that the bot was invited to it.";
    case "missing_scope":
      return "The Slack app lacks a permission. Recreate it from the manifest in the guide.";
    case "is_archived":
      return "That channel is archived.";
    default:
      return "polvo will try again with the next reply.";
  }
}

interface Runtime {
  space: SpaceRef;
  slack: SpaceSlack;
  hub: Hub | null;
  hubState: HubState;
  identity: Identity | null;
  refused: { by: "bot" | "app" | "socket"; code: string } | null;
  /** Messages addressed to the bot by someone other than the owner. */
  ignored: number;
  lastSendError: { at: string; code: string } | null;
  disposed: boolean;
}

const triggerConfig = z.strictObject({
  place: z
    .string()
    .optional()
    .meta({
      title: "In channel",
      description:
        'A channel ID such as C0123ABCD. Leave empty for any place, direct messages included. In a channel the bot only reads messages that mention it, unless the channel is listed under "Channels to watch" in the Slack settings.',
      examples: ["C0123ABCD"],
    }),
  contains: z
    .string()
    .optional()
    .meta({
      title: "Containing",
      description: "Only messages with these words, in any case. Leave empty for every message.",
      examples: ["daily report"],
    }),
});

export function createSlackPlugin(opts: SlackPluginOptions = {}): Plugin {
  const t = opts.timing ?? {};
  const sentLog = opts.sentLog ?? memorySentLogs();
  const socket = opts.socket ?? defaultSocket;
  let api: SlackApi = createSlackApi({
    ...(opts.apiBase ? { base: opts.apiBase } : {}),
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
    ...(t.apiRetries !== undefined ? { retries: t.apiRetries } : {}),
  });
  /** Live state per space where the plugin is on. Keyed by space id; never shared. */
  const runtimes = new Map<string, Runtime>();

  const slackFor = (secrets: PluginSecrets): SpaceSlack =>
    createSpaceSlack({ api, secrets, postGapMs: t.postGapMs ?? 1_000 });

  function runtimeHealth(rt: Runtime): PluginHealth {
    const detail: Record<string, string> = { ignoredMessages: String(rt.ignored) };
    if (rt.refused)
      return {
        status: "unavailable",
        message: refusedMessage(rt.refused.by, rt.refused.code),
        detail,
      };
    const s = rt.hubState;
    if (s.kind === "connected") {
      const who = rt.identity
        ? `Connected as @${rt.identity.name} in ${rt.identity.team}.`
        : "Connected to Slack.";
      detail.since = s.since;
      if (rt.lastSendError)
        return {
          status: "degraded",
          message: `${who} The last reply could not be posted (Slack said ${rt.lastSendError.code}). ${postHint(rt.lastSendError.code)}`,
          detail: { ...detail, lastFailureAt: rt.lastSendError.at },
        };
      return { status: "ok", message: who, detail };
    }
    if (s.kind === "reconnecting")
      return {
        status: "degraded",
        message: "Reconnecting…",
        detail: { ...detail, attempt: String(s.attempt), reason: s.reason, retryAt: s.retryAt },
      };
    if (s.kind === "connecting")
      return {
        status: "degraded",
        message: s.attempt === 0 ? "Connecting…" : "Reconnecting…",
        detail,
      };
    if (s.kind === "stopped") return { status: "unavailable", message: "Stopped.", detail };
    return { status: "degraded", message: "Starting…", detail };
  }

  async function missingSettings(ctx: SpaceContext): Promise<string[]> {
    const missing: string[] = [];
    if (!(await ctx.secrets.has(BOT_TOKEN))) missing.push("the bot token");
    if (!(await ctx.secrets.has(APP_TOKEN))) missing.push("the app token");
    if (!ownerOf(ctx)) missing.push("your Slack member ID");
    return missing;
  }

  const ownerOf = (ctx: SpaceContext): string | null =>
    typeof ctx.config.ownerUserId === "string" && ctx.config.ownerUserId.trim()
      ? ctx.config.ownerUserId.trim()
      : null;

  function makeChannel(ctx: SpaceContext, rt: Runtime, hooks: ChannelHooks): Channel {
    const redact = (s: string) => ctx.services.maybe(Redact)?.redact(s) ?? s;
    return {
      id: SLACK_CHANNEL_ID,
      name: "Slack",
      capabilities: { threads: true, edit: true, maxTextLen: SLACK_POST_MAX },
      async send(msg) {
        const thread = msg.conversationKey ? splitKey(msg.conversationKey) : null;
        try {
          const posted = await rt.slack.post(msg.placeId, redact(msg.text), thread?.ts);
          rt.lastSendError = null;
          const key = msg.conversationKey ?? `${posted.channel}:${posted.ts}`;
          hooks.posted(key, msg.conversationKey ? null : msg.placeId);
          return { externalId: `${posted.channel}:${posted.ts}` };
        } catch (err) {
          rt.lastSendError = { at: new Date().toISOString(), code: errorCode(err) };
          ctx.log.warn({ error: errorCode(err), place: msg.placeId }, "slack post failed");
          throw err instanceof SlackApiError
            ? err
            : new Error(`slack post failed: ${errorCode(err)}`);
        }
      },
      async update(externalId, msg) {
        const at = splitKey(externalId);
        if (!at) throw new Error("not a Slack message id");
        await rt.slack.call("chat.update", {
          channel: at.channel,
          ts: at.ts,
          text: splitText(toMrkdwn(redact(msg.text)))[0] ?? "",
        });
      },
      // Compared with `sender.externalId`, the `user` field of the Socket Mode event (design 19).
      trustedSenders: () => parseTrustedSenders(ctx.config[TRUSTED_SENDERS_KEY]),
    };
  }

  interface ChannelHooks {
    /** `topLevelIn`: the place of a top-level post, null for a reply in a thread. */
    posted(conversationKey: string, topLevelIn: string | null): void;
  }

  return definePlugin({
    manifest: {
      id: SLACK_PLUGIN_ID,
      name: "Slack",
      version: "1.0.0",
      apiVersion: 1,
      icon: "slack-logo",
      uses: {
        services: [Redact.id, Audit.id, Intake.id],
        secrets: [BOT_TOKEN, APP_TOKEN],
        hosts: ["slack.com", "wss-primary.slack.com"],
      },
      summary: "Talk to your agents from Slack, and let Slack messages start automations.",
      description:
        "Connects one Slack app to this space. You message the bot from your phone and it is the same conversation as in polvo. A message in a channel you choose can start an automation, and an automation can post to Slack after you approve the exact text. Only you can talk to the bot: messages from anyone else are ignored. " +
        slackSetupGuide.intro,
      provides: ["channel", "tool_provider", "automation_node", "ui"],
      defaultEnabled: false,
      settings: {
        fields: [
          {
            key: BOT_TOKEN,
            kind: "secret",
            label: "Bot token",
            help: 'In your Slack app: "OAuth & Permissions", then "Bot User OAuth Token". It starts with xoxb-.',
            required: true,
            credentialType: "token",
          },
          {
            key: APP_TOKEN,
            kind: "secret",
            label: "App token",
            help: `In your Slack app: "Basic Information", then "App-Level Tokens". Create one with the ${SLACK_APP_TOKEN_SCOPE} scope. It starts with xapp-.`,
            required: true,
            credentialType: "token",
          },
          {
            key: "ownerUserId",
            kind: "text",
            label: "Your Slack member ID",
            help: 'In Slack, open your profile, choose the three dots, then "Copy member ID". It looks like U01ABCDE23. Messages from anyone else are ignored.',
            required: true,
          },
          {
            key: "defaultAgent",
            kind: "select",
            label: "Who answers in Slack",
            help: "The agent you talk to when you message the bot.",
            options: { from: "agents" },
          },
          {
            key: "places",
            kind: "text",
            label: "Channels to watch",
            help: "Optional. Channel IDs, separated by commas, where the bot reads every message you write, so a Slack message there can start an automation. Elsewhere it reads only direct messages and messages that mention it. Invite the bot to each channel first.",
          },
          {
            key: TRUSTED_SENDERS_KEY,
            kind: "text",
            label: "Who gets the agent's computer",
            help: "Optional. Slack member IDs, separated by commas. A message from someone listed here runs with the agent's computer: a shell with open internet, git push and gh with your GitHub token. Leave it empty and no Slack message does. polvo checks the member ID Slack sends with the message, never a name. Only the space's owner can change this list.",
          },
        ],
        actions: [
          { id: "test", label: "Test connection" },
          { id: "testMessage", label: "Send me a test message" },
        ],
      },
    },

    facts: SLACK_FACTS,

    load(host) {
      const base = opts.apiBase ?? host.env.POLVO_SLACK_API_BASE;
      api = createSlackApi({
        ...(base ? { base } : {}),
        ...(opts.fetch ? { fetch: opts.fetch } : {}),
        ...(t.apiRetries !== undefined ? { retries: t.apiRetries } : {}),
      });
    },

    async enable(ctx) {
      const owner = ownerOf(ctx);
      const watched = new Set(
        (typeof ctx.config.places === "string" ? ctx.config.places : "")
          .split(/[,\s]+/)
          .map((s) => s.trim().replace(/^#/, ""))
          .filter(Boolean),
      );
      const rt: Runtime = {
        space: ctx.space,
        slack: slackFor(ctx.secrets),
        hub: null,
        hubState: { kind: "idle" },
        identity: null,
        refused: null,
        ignored: 0,
        lastSendError: null,
        disposed: false,
      };
      runtimes.set(ctx.space.id, rt);
      const dedup = recent(2_000);
      const known = recent(5_000);
      /** Owner messages wearing the working reaction, by conversation; top-level DMs by place. */
      const working = new Map<string, { channel: string; ts: string }[]>();
      const topKey = (channel: string) => `top:${channel}`;

      ctx.onDispose(async () => {
        rt.disposed = true;
        if (runtimes.get(ctx.space.id) === rt) runtimes.delete(ctx.space.id);
        await rt.hub?.stop();
      });

      const hooks: ChannelHooks = {
        posted(key, topLevelIn) {
          known.add(key);
          // A top-level post answers the place's top-level DMs; a thread reply, also its root.
          const at = splitKey(key);
          const top = topKey(topLevelIn ?? at?.channel ?? "");
          const marks = working.get(top) ?? [];
          const answered = marks.filter((m) => topLevelIn !== null || m.ts === at?.ts);
          const waiting = [...(working.get(key) ?? []), ...answered];
          working.delete(key);
          if (answered.length) working.set(top, marks.filter((m) => !answered.includes(m)));
          for (const m of waiting)
            void rt.slack
              .call("reactions.remove", {
                channel: m.channel,
                timestamp: m.ts,
                name: WORKING_REACTION,
              })
              .catch(() => undefined);
        },
      };
      const channel = makeChannel(ctx, rt, hooks);
      const tool = createSlackPostTool({
        slackFor: (space, secrets) => (space.id === ctx.space.id ? rt.slack : slackFor(secrets)),
        sentLog,
        onPosted: (space, key) => {
          if (space.id === ctx.space.id) known.add(key);
        },
      });

      ctx.register.channel(channel);
      ctx.register.tool(tool);
      const trigger = channelMessageTrigger(channel, {
        type: "slack.message",
        label: "A Slack message",
        description:
          "Starts when you write to the bot in Slack: a direct message, a mention, or any message of yours in a channel it watches. A message that starts an automation does not also start a chat.",
      });
      ctx.register.node(
        Object.assign({ ...trigger, config: triggerConfig } as NodeType, { category: "trigger" }),
      );
      const send = nodeFromTool(tool, {
        type: "slack.send",
        label: "Send to Slack",
        description: "Posts a message in Slack, after you approve the exact text.",
      });
      ctx.register.node(
        Object.assign(
          {
            ...send,
            summarize: (c: { place: string }) => `Send to ${c.place} on Slack`,
          } as NodeType,
          { category: "message" },
        ),
      );

      async function onEvents(payload: Record<string, unknown>) {
        const event = payload.event;
        if (!event || typeof event !== "object") return;
        const r = interpret(event, {
          botUserId: rt.identity?.userId ?? null,
          ownerUserId: owner,
          watched: (id) => watched.has(id),
          knownConversation: (k) => known.has(k),
        });
        if (r.kind === "ignore") {
          ctx.log.debug({ reason: r.reason }, "slack event ignored");
          return;
        }
        if (r.kind === "stranger") {
          if (!dedup.add(r.externalId)) return;
          rt.ignored += 1;
          ctx.log.info(
            { sender: r.sender, place: r.place },
            "slack message from someone else ignored",
          );
          await ctx.services
            .maybe(Audit)
            ?.write(ctx.space, {
              actor: { kind: "channel", channelId: SLACK_CHANNEL_ID },
              action: "channel.rejected",
              target: r.externalId,
              detail: { sender: r.sender, place: r.place },
            })
            .catch(() => undefined);
          return;
        }
        const { msg } = r;
        if (!dedup.add(msg.externalId)) return;
        known.add(msg.conversationKey);
        const at = splitKey(msg.externalId)!;
        const markKey =
          msg.place.kind === "dm" && !msg.isThreadReply ? topKey(at.channel) : msg.conversationKey;
        const queue = working.get(markKey) ?? [];
        queue.push(at);
        working.set(markKey, queue);
        void rt.slack
          .call("reactions.add", { channel: at.channel, timestamp: at.ts, name: WORKING_REACTION })
          .catch(() => undefined);
        const intake = ctx.services.maybe(Intake);
        if (!intake) {
          ctx.log.warn({}, "no Intake service: a Slack message was dropped");
          return;
        }
        await intake.receive(ctx.space, msg);
      }

      async function start() {
        try {
          rt.identity = await rt.slack.identity();
        } catch (err) {
          if (rt.disposed) return;
          if (isAuthError(err)) {
            rt.refused = { by: "bot", code: err.slackError };
            ctx.log.warn({ error: err.slackError }, "slack refused the bot token");
            return;
          }
          ctx.log.warn({ error: errorCode(err) }, "slack identity unknown for now");
        }
        if (rt.disposed) return;
        const hub = createHub({
          openUrl: async () => {
            const r = await rt.slack.call("apps.connections.open", {}, "app");
            if (typeof r.url !== "string")
              throw new SlackApiError("apps.connections.open", "no_url", null, null, null);
            return r.url;
          },
          socket,
          onEvents,
          onState(s) {
            rt.hubState = s;
            if (s.kind === "refused")
              rt.refused = { by: s.reason === "link_disabled" ? "socket" : "app", code: s.reason };
            if (s.kind === "connected" && !rt.identity)
              void rt.slack.identity().then(
                (id) => void (rt.identity = id),
                () => undefined,
              );
          },
          log: ctx.log,
          ...(t.backoffMs !== undefined ? { backoffMs: t.backoffMs } : {}),
          ...(t.maxBackoffMs !== undefined ? { maxBackoffMs: t.maxBackoffMs } : {}),
          ...(t.helloTimeoutMs !== undefined ? { helloTimeoutMs: t.helloTimeoutMs } : {}),
        });
        rt.hub = hub;
        hub.start();
      }

      // A space without its settings filled is normal: nothing connects, health says what is missing.
      const ready =
        owner !== null && (await ctx.secrets.has(BOT_TOKEN)) && (await ctx.secrets.has(APP_TOKEN));
      if (ready) void start();
    },

    async health(ctx) {
      const missing = await missingSettings(ctx);
      if (missing.length)
        return {
          status: "unavailable",
          message: `Not set up yet. Add ${list(missing)}; the guide shows where to find each one.`,
        };
      const rt = runtimes.get(ctx.space.id);
      if (rt) return runtimeHealth(rt);
      try {
        const id = await slackFor(ctx.secrets).identity();
        return {
          status: "ok",
          message: `Ready. Switch Slack on to connect as @${id.name} in ${id.team}.`,
        };
      } catch (err) {
        if (isAuthError(err))
          return { status: "unavailable", message: refusedMessage("bot", err.slackError) };
        return {
          status: "degraded",
          message: `Slack did not answer (${errorCode(err)}). Try again in a minute.`,
        };
      }
    },

    async action(ctx, id) {
      const missing = await missingSettings(ctx);
      if (id !== "test" && id !== "testMessage")
        return { ok: false, message: `Unknown action ${id}.` };
      if (missing.length) return { ok: false, message: `Add ${list(missing)} first.` };
      const slack = runtimes.get(ctx.space.id)?.slack ?? slackFor(ctx.secrets);
      let who: Identity;
      try {
        who = await slack.identity();
      } catch (err) {
        return {
          ok: false,
          message: isAuthError(err)
            ? refusedMessage("bot", err.slackError)
            : `Slack did not answer (${errorCode(err)}). Try again in a minute.`,
        };
      }
      if (id === "test") {
        try {
          await slack.call("apps.connections.open", {}, "app");
        } catch (err) {
          return {
            ok: false,
            message: isAuthError(err)
              ? refusedMessage("app", err.slackError)
              : `The bot token works, but Slack did not answer for the app token (${errorCode(err)}).`,
          };
        }
        return {
          ok: true,
          message: `Slack answered: the bot is signed in as @${who.name} in ${who.team}, and the app token can open a connection.`,
        };
      }
      try {
        const opened = await slack.call("conversations.open", { users: ownerOf(ctx)! });
        const dm = (opened.channel as { id?: unknown } | undefined)?.id;
        if (typeof dm !== "string")
          throw new SlackApiError("conversations.open", "no_channel", null, null, null);
        await slack.post(
          dm,
          "Hello from **polvo**. This is the test message you asked for. Write to me here and the agent that answers in Slack replies in a thread.",
        );
        return { ok: true, message: `Sent. Look for a direct message from @${who.name} in Slack.` };
      } catch (err) {
        const code = errorCode(err);
        return {
          ok: false,
          message:
            code === "user_not_found"
              ? "Slack does not know that member ID. Copy it again from your Slack profile."
              : `The message could not be sent (Slack said ${code}). ${postHint(code)}`,
        };
      }
    },
  });
}

/** The plugin object `apps/api` hands the kernel. */
export const slackPlugin = createSlackPlugin();
