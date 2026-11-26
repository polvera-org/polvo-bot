// Channel contract (architecture 3.3). A channel plugin does transport only. The owner gate,
// dedup, commands, session binding and mirroring are host code behind the `Intake` service.
import { z } from "zod";

export const CHANNEL_ID_RE = /^[a-z][a-z0-9-]{1,30}$/;

export interface Channel {
  /** `slack`. Unique in a space. */
  id: string;
  name: string;
  capabilities: { threads: boolean; edit: boolean; maxTextLen: number };
  send(msg: OutboundMessage): Promise<{ externalId: string }>;
  /** Progress-line edits. Present exactly when `capabilities.edit`. */
  update?(externalId: string, msg: OutboundMessage): Promise<void>;
  /**
   * The sender allowlist (agent's computer design 19): the sender ids whose messages may start a
   * computer run, read from the plugin's owner-only `trustedSenders` setting
   * (`parseTrustedSenders`). Absent or empty: nobody. The ids are compared with
   * `InboundMessage.sender.externalId`, which the plugin must take from the platform's verified
   * event, never from message text or a display name.
   */
  trustedSenders?(): readonly string[];
  /**
   * The agent id that answers this channel, read from the plugin's `defaultAgent` setting
   * (`ANSWERING_AGENT_KEY`). Absent or null: the space's default agent. Intake ignores an id that
   * no longer names an agent with direct chat.
   */
  answeringAgent?(): string | null;
}

/** The settings key of a channel plugin's answering agent (a select `from: "agents"`). */
export const ANSWERING_AGENT_KEY = "defaultAgent";

/** The answering-agent setting as an id: a trimmed non-empty string, else null. */
export function parseAnsweringAgent(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** The settings key of a channel plugin's sender allowlist. Only the space's owner may change it. */
export const TRUSTED_SENDERS_KEY = "trustedSenders";

/** The allowlist setting as ids: separated by commas or white space, trimmed, no duplicates. */
export function parseTrustedSenders(value: unknown): string[] {
  if (typeof value !== "string") return [];
  return [...new Set(value.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean))];
}

/** A channel's invariants, as sentences (H-08): `update` exists exactly when `capabilities.edit`. */
export function checkChannel(c: Channel): string[] {
  const problems: string[] = [];
  if (typeof c.name !== "string" || !c.name) problems.push("name is required");
  const caps = c.capabilities as Partial<Channel["capabilities"]> | undefined;
  if (
    !caps ||
    typeof caps.threads !== "boolean" ||
    typeof caps.edit !== "boolean" ||
    !Number.isInteger(caps.maxTextLen) ||
    (caps.maxTextLen ?? 0) <= 0
  )
    problems.push("capabilities must be { threads, edit, maxTextLen > 0 }");
  if (typeof c.send !== "function") problems.push("send() is required");
  if (caps?.edit === true && typeof c.update !== "function")
    problems.push("capabilities.edit is set, so update() is required");
  if (caps?.edit === false && c.update !== undefined)
    problems.push("update() is present, so capabilities.edit must be true");
  return problems;
}

export const inboundMessageSchema = z.strictObject({
  channelId: z.string().min(1),
  /** Dedup key (Slack: channel + ts). */
  externalId: z.string().min(1),
  /** Thread identity (Slack: channel + thread_ts). */
  conversationKey: z.string().min(1),
  place: z.strictObject({
    id: z.string().min(1),
    kind: z.enum(["dm", "channel"]),
    name: z.string().optional(),
  }),
  /**
   * `isOwner`: the plugin compares the sender against its owner setting (SLK-2). `externalId` comes
   * from the platform's verified event, never from the text or a display name: the sender
   * allowlist (`Channel.trustedSenders`) is checked against it.
   */
  sender: z.strictObject({
    externalId: z.string().min(1),
    name: z.string().optional(),
    isOwner: z.boolean(),
  }),
  text: z.string(),
  isThreadReply: z.boolean(),
  /**
   * The chat this message makes, if it makes one, is the channel's own and cannot be deleted in
   * the app (Slack: a direct message's top level). It is marked with the plugin's id. A chat that
   * exists already keeps its mark.
   */
  keepChat: z.boolean().optional(),
  /** ISO time. */
  receivedAt: z.string().min(1),
});
export type InboundMessage = z.infer<typeof inboundMessageSchema>;

export interface OutboundMessage {
  /** Reply in this thread. Absent: a new top-level message in the place. */
  conversationKey?: string;
  placeId: string;
  text: string;
}

export const outboundMessageSchema = z.strictObject({
  conversationKey: z.string().min(1).optional(),
  placeId: z.string().min(1),
  text: z.string(),
});
