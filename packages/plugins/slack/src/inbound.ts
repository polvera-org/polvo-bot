// A Slack event -> the kernel's `InboundMessage`, or the reason it is ignored. Pure.
//
// What polvo reads (SLK-1, SLK-2, SLK-7):
// - direct messages to the bot;
// - in a channel: messages that mention the bot, replies in a thread polvo is already in, and
//   every message in a channel the owner listed under "Channels to watch";
// - only from the owner's member id. Anyone else is ignored, counted and audited when the
//   message was addressed to the bot; chatter in a watched channel is ignored silently.
// Edits, deletions, joins, bot posts (polvo's own included) are ignored. Files are not read: the
// text goes through with a note saying files were attached.
import type { InboundMessage } from "@polvo/kernel";

export const SLACK_CHANNEL_ID = "slack";

export interface SlackMessageEvent {
  type?: unknown;
  subtype?: unknown;
  channel?: unknown;
  channel_type?: unknown;
  user?: unknown;
  bot_id?: unknown;
  text?: unknown;
  ts?: unknown;
  thread_ts?: unknown;
  files?: unknown;
}

export interface InterpretContext {
  /** The bot's own user id (from `auth.test`), when known. */
  botUserId: string | null;
  ownerUserId: string | null;
  /** True for a place the owner listed under "Channels to watch". */
  watched(channelId: string): boolean;
  /** True for a conversation polvo already took part in. */
  knownConversation(conversationKey: string): boolean;
  now?: () => Date;
}

export type Interpretation =
  | { kind: "accept"; msg: InboundMessage; addressed: boolean }
  /** Addressed to the bot by someone who is not the owner. */
  | { kind: "stranger"; externalId: string; sender: string; place: string }
  | { kind: "ignore"; reason: IgnoreReason };

export type IgnoreReason =
  | "not_a_message"
  | "edit_or_system"
  | "bot"
  | "self"
  | "empty"
  | "not_addressed"
  | "no_owner_set"
  | "stranger_chatter";

const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

/** Subtypes that are still a person writing something new. */
const PERSON_SUBTYPES = new Set(["file_share", "thread_broadcast"]);

/** Slack mrkdwn as received -> plain text an agent reads. */
export function fromSlackText(text: string, botUserId: string | null): string {
  let t = text;
  if (botUserId) t = t.replace(new RegExp(`<@${botUserId}(\\|[^>]*)?>`, "g"), "");
  t = t
    .replace(/<@([A-Z0-9]+)\|([^>]+)>/g, "@$2")
    .replace(/<@([A-Z0-9]+)>/g, "@$1")
    .replace(/<#([A-Z0-9]+)\|([^>]*)>/g, (_m, id: string, name: string) => `#${name || id}`)
    .replace(/<#([A-Z0-9]+)>/g, "#$1")
    .replace(/<!(here|channel|everyone)>/g, "@$1")
    .replace(/<!subteam\^[A-Z0-9]+\|([^>]+)>/g, "$1")
    .replace(/<!date\^[^|>]+\|([^>]+)>/g, "$1")
    .replace(/<(mailto:)?([^|>]+)\|([^>]+)>/g, (_m, _mail, url: string, label: string) =>
      label === url ? url : `${label} (${url})`,
    )
    .replace(/<(?:mailto:)?([^>]+)>/g, "$1")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
  return t.replace(/[ \t]+\n/g, "\n").trim();
}

export function conversationKeyOf(channel: string, threadTs: string): string {
  return `${channel}:${threadTs}`;
}

/** `C123:1700000000.000100` -> `{ channel, ts }`. Channel ids never contain a colon. */
export function splitKey(key: string): { channel: string; ts: string } | null {
  const i = key.indexOf(":");
  if (i <= 0 || i === key.length - 1) return null;
  return { channel: key.slice(0, i), ts: key.slice(i + 1) };
}

export function interpret(event: SlackMessageEvent, c: InterpretContext): Interpretation {
  const type = str(event.type);
  if (type !== "message" && type !== "app_mention")
    return { kind: "ignore", reason: "not_a_message" };
  const subtype = str(event.subtype);
  if (subtype && !PERSON_SUBTYPES.has(subtype)) return { kind: "ignore", reason: "edit_or_system" };
  if (event.bot_id !== undefined && event.bot_id !== null) return { kind: "ignore", reason: "bot" };
  const user = str(event.user);
  const channel = str(event.channel);
  const ts = str(event.ts);
  if (!user || !channel || !ts) return { kind: "ignore", reason: "bot" };
  if (c.botUserId && user === c.botUserId) return { kind: "ignore", reason: "self" };

  const rawText = typeof event.text === "string" ? event.text : "";
  const files = Array.isArray(event.files) ? event.files.length : 0;
  const isDm = event.channel_type === "im";
  const threadTs = str(event.thread_ts);
  const conversationKey = conversationKeyOf(channel, threadTs ?? ts);
  const mentioned =
    type === "app_mention" || (c.botUserId !== null && rawText.includes(`<@${c.botUserId}`));
  const addressed = isDm || mentioned || c.knownConversation(conversationKey);
  const watched = !isDm && c.watched(channel);
  if (!addressed && !watched) return { kind: "ignore", reason: "not_addressed" };

  const externalId = `${channel}:${ts}`;
  const isThreadReply = threadTs !== null && threadTs !== ts;
  if (!c.ownerUserId) return { kind: "ignore", reason: "no_owner_set" };
  if (user !== c.ownerUserId)
    return addressed
      ? { kind: "stranger", externalId, sender: user, place: channel }
      : { kind: "ignore", reason: "stranger_chatter" };

  let text = fromSlackText(rawText, c.botUserId);
  if (files > 0)
    text = `${text}${text ? "\n\n" : ""}[${files} file${files === 1 ? "" : "s"} attached in Slack. polvo cannot open Slack files yet; ask the owner to paste the content.]`;
  if (!text) return { kind: "ignore", reason: "empty" };

  return {
    kind: "accept",
    addressed,
    msg: {
      channelId: SLACK_CHANNEL_ID,
      externalId,
      conversationKey,
      place: { id: channel, kind: isDm ? "dm" : "channel" },
      sender: { externalId: user, isOwner: true },
      text,
      isThreadReply,
      // A direct message's top level is the one chat Slack keeps: the app does not delete it.
      ...(isDm && !isThreadReply ? { keepChat: true } : {}),
      receivedAt: (c.now?.() ?? new Date()).toISOString(),
    },
  };
}
