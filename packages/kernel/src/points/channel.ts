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
  /** `isOwner`: the plugin compares the sender against its owner setting (SLK-2). */
  sender: z.strictObject({
    externalId: z.string().min(1),
    name: z.string().optional(),
    isOwner: z.boolean(),
  }),
  text: z.string(),
  isThreadReply: z.boolean(),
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
