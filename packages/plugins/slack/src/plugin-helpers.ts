// Small pure helpers for the Slack plugin: a bounded recent-key set, the default socket, and the
// owner-facing wording for refused tokens and failed posts.
import { errorMessage } from "@polvo/base";
import { z } from "zod";

import { SlackApiError, SlackError } from "./api.js";
import type { SocketFactory, SocketLike } from "./hub.js";
import { SLACK_APP_TOKEN_SCOPE } from "./setup.js";

/** Bounded set of recent keys. */
export function recent(max: number) {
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

export const defaultSocket: SocketFactory = (url) => {
  const Ctor = (globalThis as { WebSocket?: new (url: string) => SocketLike }).WebSocket;
  if (!Ctor)
    throw new SlackError(
      "unsupported",
      "this Node has no global WebSocket (Node 22 or later is needed)",
    );
  return new Ctor(url);
};

export const errorCode = (err: unknown): string =>
  err instanceof SlackApiError
    ? err.slackError
    : err instanceof Error
      ? errorMessage(err)
      : "error";

export const list = (items: string[]) =>
  items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

/** Owner-facing words for a refused token. */
export function refusedMessage(by: "bot" | "app" | "socket", code: string): string {
  if (by === "socket")
    return 'Socket Mode is off in your Slack app. Turn it on under "Socket Mode" in the app\'s settings, then save these settings again.';
  if (by === "app")
    return `Slack refused the app token: create one with \`${SLACK_APP_TOKEN_SCOPE}\` under "Basic Information", "App-Level Tokens", paste it here and save (Slack said ${code}).`;
  return `Slack refused the bot token: copy the "Bot User OAuth Token" (it starts with xoxb-) again from "OAuth & Permissions", paste it here and save (Slack said ${code}).`;
}

/** Owner-facing words for a post that failed. */
export function postHint(code: string): string {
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

export const triggerConfig = z.strictObject({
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
