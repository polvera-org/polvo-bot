// `slack_post`: post a message in Slack. Outward, so it always needs the owner's approval (G-3,
// SLK-8); replies to the owner in their own conversation do not use it, they go through the
// channel (`Channel.send`, called by the host's Intake). After approval it posts exactly the
// approved place, text and thread, once per idempotency key.
import { defineTool, Redact, type PluginSecrets, type SpaceRef, type ToolDef } from "@polvo/kernel";
import { z } from "zod";

import { BOT_TOKEN, type SpaceSlack } from "./client.js";
import { splitKey } from "./inbound.js";
import type { SentLogFactory } from "./sent-log.js";

export const SLACK_POST_MAX = 12_000;

export const slackPostInput = z.strictObject({
  place: z
    .string()
    .trim()
    .min(1)
    .meta({
      title: "Where",
      description:
        "A Slack channel ID such as C0123ABCD, or a channel name such as #launch. Invite the bot to the channel first.",
      examples: ["#launch", "C0123ABCD"],
    }),
  text: z.string().min(1).max(SLACK_POST_MAX).meta({
    title: "Message",
    description: "What to post. Markdown works: bold, links, lists and code.",
    widget: "textarea",
  }),
  thread: z.string().trim().min(1).optional().meta({
    title: "Reply in a thread",
    description:
      "Leave empty to post a new message. To reply in a thread, use the conversation key of a Slack message, for example {{trigger.conversationKey}}.",
    advanced: true,
  }),
});
export type SlackPostInput = z.infer<typeof slackPostInput>;

export const slackPostOutput = z.strictObject({
  /** `<channel id>:<ts>` of the posted message (the first piece of a long one). */
  externalId: z.string().meta({ title: "Posted message", description: "The Slack message id." }),
});

const binding = z.strictObject({
  place: z.string(),
  text: z.string(),
  threadTs: z.string().optional(),
});
type Binding = z.infer<typeof binding>;

/** `{{trigger.conversationKey}}` (`C123:1700.1`) or a bare ts. */
function threadTs(thread: string | undefined): string | undefined {
  if (!thread) return undefined;
  return splitKey(thread)?.ts ?? thread;
}

const placeLabel = (place: string) =>
  /^[CGD][A-Z0-9]{6,}$/.test(place) ? place : `#${place.replace(/^#/, "")}`;

export interface SlackPostDeps {
  slackFor(space: SpaceRef, secrets: PluginSecrets): SpaceSlack;
  sentLog: SentLogFactory;
  /** Called after a post, so a reply in that thread is recognised. */
  onPosted?(space: SpaceRef, conversationKey: string): void;
}

export function createSlackPostTool(
  deps: SlackPostDeps,
): ToolDef<typeof slackPostInput, typeof slackPostOutput> {
  return defineTool({
    name: "slack_post",
    title: "Post to Slack",
    description:
      "Posts a message in a Slack channel of this space's workspace. The owner approves the exact text and place first. Use it to share a result in a channel; do not use it to answer the owner, whose conversation gets your reply anyway.",
    input: slackPostInput,
    output: slackPostOutput,
    effect: "outward",
    credentialSlots: [BOT_TOKEN],
    async confirm(input, ctx) {
      if (!(await ctx.secrets.has(BOT_TOKEN)))
        return {
          blocked:
            "Slack is not set up in this space. Add the bot token in Settings, Plugins, Slack.",
        };
      const redact = ctx.services.maybe(Redact);
      const text = redact ? redact.redact(input.text) : input.text;
      const ts = threadTs(input.thread);
      const bound: Binding = { place: input.place, text, ...(ts ? { threadTs: ts } : {}) };
      const where = placeLabel(input.place);
      return {
        action: `Post to ${where} on Slack`,
        summary: text.length > 200 ? `${text.slice(0, 199)}…` : text,
        details: [
          { label: "Where", value: ts ? `${where}, in a thread` : where },
          { label: "Message", value: text },
        ],
        binding: bound,
      };
    },
    async execute(input, ctx) {
      const log = deps.sentLog(ctx.space);
      const seen = await log.get(ctx.idempotencyKey);
      if (seen) return { output: { externalId: seen.externalId } };
      // Act on what was approved, never on the input.
      const approved = binding.safeParse(ctx.approved?.binding);
      const redact = ctx.services.maybe(Redact);
      const b: Binding = approved.success
        ? approved.data
        : {
            place: input.place,
            text: redact ? redact.redact(input.text) : input.text,
            ...(threadTs(input.thread) ? { threadTs: threadTs(input.thread)! } : {}),
          };
      const slack = deps.slackFor(ctx.space, ctx.secrets);
      const posted = await slack.post(b.place.replace(/^#/, ""), b.text, b.threadTs);
      const externalId = `${posted.channel}:${posted.ts}`;
      await log.put(ctx.idempotencyKey, { externalId, at: new Date().toISOString() });
      deps.onPosted?.(ctx.space, `${posted.channel}:${b.threadTs ?? posted.ts}`);
      return { output: { externalId } };
    },
  });
}
