// Automation node contract (architecture 3.4): triggers and actions, plus helpers that turn a
// tool or a channel into nodes so a plugin does not write a wrapper per tool.
import { z } from "zod";

import { guard } from "../guard.js";
import type { Disposable, Services, SpaceRef } from "../kernel.js";
import {
  Approvals,
  Audit,
  Intake,
  Redact,
  Tools,
  type Origin,
  type ToolOutcome,
} from "../services.js";
import type { Logger } from "../types.js";
import {
  inboundMessageSchema,
  outboundMessageSchema,
  type Channel,
  type InboundMessage,
} from "./channel.js";
import type { ToolDef } from "./tool.js";

/** `<plugin>.<name>`: `core.schedule`, `slack.message`, `research.collect`. */
export const NODE_TYPE_RE = /^[a-z][a-z0-9-]{1,30}\.[a-z][a-z0-9_]{0,47}$/;

export interface NodePolicy {
  /** Extra attempts after the first. */
  retries: number;
  backoffMs: number;
  timeoutMs: number;
  /** `stop`: nodes not yet started are skipped. `continue`: the rest of the graph proceeds. */
  onFailure: "stop" | "continue";
}

export const DEFAULT_NODE_POLICY: NodePolicy = {
  retries: 0,
  backoffMs: 5_000,
  timeoutMs: 120_000,
  onFailure: "stop",
};

/** How long an automation's approval stays answerable (AUTO-11). */
export const AUTOMATION_APPROVAL_TTL_MS = 24 * 60 * 60_000;

export interface NodeType<C = unknown, O = unknown> {
  /** `<plugin>.<name>`. Unique in a space. */
  type: string;
  kind: "trigger" | "action";
  label: string;
  description: string;
  /** The editor form is generated from this. */
  config: z.ZodType<C>;
  /** Documents what templates can reference. */
  output: z.ZodType<O>;
  /** Output handles. Default `['out']`. A branch: `['true', 'false']`. */
  ports?: string[];
  policy?: NodePolicy;
  /** One line for lists (AUTO-18). */
  summarize?(config: C): string;
  /** Actions. */
  run?(ctx: NodeRunContext<C>): Promise<NodeResult<O>>;
  /** Actions that returned `waiting`. Called on a wake-up; may answer `waiting` again. */
  resume?(ctx: NodeRunContext<C>, wait: WaitRef): Promise<NodeResult<O>>;
  /** Triggers. The disposer disarms. */
  arm?(ctx: TriggerContext<C>): Promise<Disposable>;
}

const isSchema = (v: unknown): boolean =>
  !!v && typeof v === "object" && typeof (v as { safeParse?: unknown }).safeParse === "function";

/**
 * Every invariant of a node type except its name pattern, as sentences. One rule set for
 * `defineNode` and the kernel's `register.node` (H-08).
 */
export function checkNode(n: NodeType): string[] {
  const problems: string[] = [];
  if (n.kind === "trigger") {
    if (typeof n.arm !== "function" || n.run) problems.push("a trigger defines arm() and no run()");
  } else if (n.kind === "action") {
    if (typeof n.run !== "function" || n.arm) problems.push("an action defines run() and no arm()");
  } else problems.push('kind must be "trigger" or "action"');
  if (typeof n.label !== "string" || !n.label) problems.push("label is required");
  if (typeof n.description !== "string") problems.push("description is required");
  if (!isSchema(n.config)) problems.push("config must be a zod schema");
  if (!isSchema(n.output)) problems.push("output must be a zod schema");
  if (n.ports !== undefined && (!Array.isArray(n.ports) || n.ports.length === 0))
    problems.push("ports must be a non-empty list");
  return problems;
}

/** Identity helper that infers the config and output types. Validates the type name and every invariant. */
export function defineNode<C, O>(n: NodeType<C, O>): NodeType<C, O> {
  if (!NODE_TYPE_RE.test(n.type)) throw new Error(`invalid node type: ${JSON.stringify(n.type)}`);
  const problems = checkNode(n);
  if (problems.length) throw new Error(`node ${n.type}: ${problems.join("; ")}`);
  return n;
}

export type WaitRef =
  | { kind: "approval"; ref: string }
  | { kind: "run"; ref: string }
  /** `ref` is an ISO time. */
  | { kind: "until"; ref: string };

export type NodeFailureReason = "budget" | "denied" | "expired" | "timeout" | "error";

export type NodeResult<O> =
  | {
      status: "succeeded";
      output: O;
      /** Which output handle was chosen. Default `out`. */
      port?: string;
      summary?: string;
      costMicrousd?: number;
      sessionId?: string;
      runId?: string;
    }
  | { status: "waiting"; wait: WaitRef; summary?: string; sessionId?: string; runId?: string }
  | { status: "failed"; error: string; reason?: NodeFailureReason };

export interface NodeRunContext<C> {
  space: SpaceRef;
  automation: { id: string; name: string };
  automationRunId: string;
  nodeId: string;
  attempt: number;
  /** `${automationRunId}:${nodeId}:${attempt}`. Pass it to every side effect. */
  idempotencyKey: string;
  /** Templates already resolved. */
  config: C;
  /** The trigger's payload. */
  trigger: unknown;
  services: Services;
  signal: AbortSignal;
  log: Logger;
  /**
   * Stops the step's timeout until the returned function is called: for time spent queued (for a
   * sandbox slot), not working. Absent where the caller keeps no timeout (tests, tools).
   */
  holdTimeout?: () => () => void;
  /**
   * When this attempt's time is up if it is counted from the attempt's start: the start plus the
   * step's `timeoutMs`, the same on every `resume`. The runner times each `run` and `resume` call
   * on its own; a node that waits on a time and asks again (`until`) checks this to bound its
   * whole wait. Absent where the caller keeps no timeout (tests, tools): no bound.
   */
  deadline?: Date;
}

export interface TriggerContext<C> {
  space: SpaceRef;
  automation: { id: string; name: string };
  config: C;
  services: Services;
  /**
   * `key` makes the firing exactly-once: the same key never starts a second run.
   * `overlap: "allow"`: this firing starts even while other runs of the automation are active
   * (contract G9). Default "skip".
   */
  fire(e: { key: string; payload: unknown; overlap?: "skip" | "allow" }): Promise<void>;
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

const automationOrigin = (ctx: NodeRunContext<unknown>): Origin => ({
  kind: "automation",
  automationId: ctx.automation.id,
  automationRunId: ctx.automationRunId,
  nodeId: ctx.nodeId,
});

function fromOutcome<O>(outcome: ToolOutcome): NodeResult<O> {
  switch (outcome.status) {
    case "ok":
      return {
        status: "succeeded",
        output: outcome.output as O,
        summary: outcome.text.slice(0, 200),
        costMicrousd: outcome.costMicrousd,
      };
    case "needs_approval":
      return { status: "waiting", wait: { kind: "approval", ref: outcome.approvalId } };
    case "refused": {
      const reason =
        outcome.reason === "budget" || outcome.reason === "denied" || outcome.reason === "expired"
          ? outcome.reason
          : "error";
      return { status: "failed", error: outcome.message, reason };
    }
    case "error":
      return { status: "failed", error: outcome.message, reason: "error" };
  }
}

/**
 * A node that calls one tool through `Tools.invoke`. Its config is the tool's input (string
 * fields may hold templates) and its output is the tool's output. If the tool needs approval the
 * node waits on it, and `resume` invokes again with the approval id. This is the whole mechanism
 * behind "Call tool", "Publish page" and "Send to Slack".
 */
export function nodeFromTool<I extends z.ZodType, O extends z.ZodType>(
  tool: ToolDef<I, O>,
  opts: { type: string; label: string; description?: string; policy?: NodePolicy },
): NodeType<z.output<I>, z.output<O>> {
  type C = z.output<I>;
  type Out = z.output<O>;
  const invoke = async (ctx: NodeRunContext<C>, approvalId?: string): Promise<NodeResult<Out>> => {
    const outcome = await ctx.services.get(Tools).invoke(ctx.space, {
      tool: tool.name,
      input: ctx.config,
      origin: automationOrigin(ctx),
      grants: { tools: [tool.name], credentials: "plugin_slots" },
      idempotencyKey: ctx.idempotencyKey,
      ...(approvalId ? { approvalId } : {}),
    });
    return fromOutcome<Out>(outcome);
  };
  return defineNode<C, Out>({
    type: opts.type,
    kind: "action",
    label: opts.label,
    description: opts.description ?? tool.description,
    config: tool.input as unknown as z.ZodType<C>,
    output: tool.output as unknown as z.ZodType<Out>,
    policy: opts.policy ?? { ...DEFAULT_NODE_POLICY, retries: tool.effect === "read" ? 2 : 0 },
    run: (ctx) => invoke(ctx),
    async resume(ctx, wait) {
      if (wait.kind !== "approval")
        return {
          status: "failed",
          error: `cannot resume from a ${wait.kind} wait`,
          reason: "error",
        };
      const settled = await settledApproval(ctx, wait.ref);
      return settled === "approved" ? invoke(ctx, wait.ref) : settled;
    },
  });
}

/** `approved`, or the node result for an approval that is pending, denied, expired or cancelled. */
async function settledApproval(
  ctx: NodeRunContext<unknown>,
  approvalId: string,
): Promise<"approved" | Exclude<NodeResult<never>, { status: "succeeded" }>> {
  const approval = await ctx.services.get(Approvals).get(ctx.space, approvalId);
  switch (approval.status) {
    case "approved":
      return "approved";
    case "pending":
      return { status: "waiting", wait: { kind: "approval", ref: approvalId } };
    case "denied":
      return { status: "failed", error: "The owner denied this.", reason: "denied" };
    case "expired":
      return { status: "failed", error: "The approval expired unanswered.", reason: "expired" };
    case "cancelled":
      return { status: "failed", error: "The approval was cancelled.", reason: "error" };
  }
}

const messageTriggerConfig = z.strictObject({
  /** A place id or name (`#launch`). Absent: any place. */
  place: z.string().optional(),
  /** Case-insensitive substring. Absent: any text. */
  contains: z.string().optional(),
});
export type MessageTriggerConfig = z.infer<typeof messageTriggerConfig>;

const samePlace = (want: string, msg: InboundMessage): boolean => {
  const norm = (s: string) => s.replace(/^#/, "").toLowerCase();
  return norm(want) === norm(msg.place.id) || norm(want) === norm(msg.place.name ?? "");
};

/**
 * A trigger that fires on a channel's inbound messages. It listens on `Intake`, so the owner
 * gate and dedup have already run, and a message it fires on does not also start a chat (SLK-7).
 */
export function channelMessageTrigger(
  channel: Channel,
  opts: { type: string; label: string; description?: string },
): NodeType<MessageTriggerConfig, InboundMessage> {
  return defineNode<MessageTriggerConfig, InboundMessage>({
    type: opts.type,
    kind: "trigger",
    label: opts.label,
    description: opts.description ?? `Starts when a message arrives on ${channel.name}.`,
    config: messageTriggerConfig,
    output: inboundMessageSchema,
    summarize: (c) =>
      [
        `Message on ${channel.name}`,
        c.place ? `in ${c.place}` : "",
        c.contains ? `containing "${c.contains}"` : "",
      ]
        .filter(Boolean)
        .join(" "),
    arm: (ctx) =>
      Promise.resolve(
        ctx.services.get(Intake).listen(ctx.space, channel.id, async (msg) => {
          if (ctx.config.place && !samePlace(ctx.config.place, msg)) return false;
          if (
            ctx.config.contains &&
            !msg.text.toLowerCase().includes(ctx.config.contains.toLowerCase())
          )
            return false;
          await ctx.fire({ key: `${channel.id}:${msg.externalId}`, payload: msg });
          return true;
        }),
      ),
  });
}

const sendConfig = z.strictObject({
  /** The place id to post in. */
  place: z.string().min(1),
  text: z.string().min(1),
  /** Reply in this thread instead of posting a new message. */
  conversationKey: z.string().min(1).optional(),
});
export type ChannelSendConfig = z.infer<typeof sendConfig>;
const sendOutput = z.strictObject({ externalId: z.string() });
const sendBinding = outboundMessageSchema.extend({ channelId: z.string() });

/**
 * A node that sends a message on a channel. Sending is outward, so the node always raises its own
 * approval bound to the exact text and place, and sends only what was approved. Prefer
 * `nodeFromTool(<plugin>_post)` where the plugin has a post tool: that path also gets grants,
 * budget and consume-once from `Tools.invoke`. A crash between the send and the node's row update
 * re-sends on the next attempt (execution is at-least-once, architecture 9.3).
 */
export function channelSendNode(
  channel: Channel,
  opts: { type: string; label: string; description?: string },
): NodeType<ChannelSendConfig, { externalId: string }> {
  return defineNode<ChannelSendConfig, { externalId: string }>({
    type: opts.type,
    kind: "action",
    label: opts.label,
    description:
      opts.description ?? `Sends a message on ${channel.name}, after the owner approves it.`,
    config: sendConfig,
    output: sendOutput,
    policy: DEFAULT_NODE_POLICY,
    summarize: (c) => `Send to ${c.place} on ${channel.name}`,
    async run(ctx) {
      const redactor = ctx.services.maybe(Redact);
      const text = redactor ? redactor.redact(ctx.config.text) : ctx.config.text;
      if (text.length > channel.capabilities.maxTextLen)
        return {
          status: "failed",
          error: `The message is ${text.length} characters; ${channel.name} takes at most ${channel.capabilities.maxTextLen}.`,
          reason: "error",
        };
      const binding: z.infer<typeof sendBinding> = {
        channelId: channel.id,
        placeId: ctx.config.place,
        text,
        ...(ctx.config.conversationKey ? { conversationKey: ctx.config.conversationKey } : {}),
      };
      const { approvalId } = await ctx.services.get(Approvals).request(ctx.space, {
        origin: automationOrigin(ctx),
        action: `Send to ${channel.name}`,
        summary: text.length > 200 ? `${text.slice(0, 199)}…` : text,
        details: [
          { label: "Place", value: ctx.config.place },
          { label: "Message", value: text },
        ],
        binding,
        expiresInMs: AUTOMATION_APPROVAL_TTL_MS,
      });
      return { status: "waiting", wait: { kind: "approval", ref: approvalId } };
    },
    async resume(ctx, wait) {
      if (wait.kind !== "approval")
        return {
          status: "failed",
          error: `cannot resume from a ${wait.kind} wait`,
          reason: "error",
        };
      const settled = await settledApproval(ctx, wait.ref);
      if (settled !== "approved") return settled;
      const approval = await ctx.services.get(Approvals).get(ctx.space, wait.ref);
      const bound = sendBinding.safeParse(approval.binding);
      if (!bound.success || bound.data.channelId !== channel.id)
        return {
          status: "failed",
          error: "The approval is not for this message.",
          reason: "error",
        };
      const { channelId: _channelId, ...message } = bound.data;
      // The channel is plugin code: bounded like every other plugin call (H-02).
      const { externalId } = await guard(channel.id, "channel.send", () => channel.send(message), {
        signal: ctx.signal,
      });
      await ctx.services.maybe(Audit)?.write(ctx.space, {
        actor: { kind: "automation", automationId: ctx.automation.id },
        action: "channel.send",
        target: `${channel.id}:${message.placeId}`,
        detail: { approvalId: wait.ref, externalId, automationRunId: ctx.automationRunId },
      });
      return { status: "succeeded", output: { externalId }, summary: `Sent to ${message.placeId}` };
    },
  });
}
