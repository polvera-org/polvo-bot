// The five core actions (architecture 9.2): prompt an agent, call a tool, branch, wait for
// approval, send a message in the app. Each reaches the engine only through kernel service keys.
import { MAIN_AGENT_REF, isCodedError } from "@polvo/base";
import {
  AUTOMATION_APPROVAL_TTL_MS,
  Approvals,
  Budget,
  DEFAULT_NODE_POLICY,
  Runs,
  Sessions,
  TOOL_NAME_RE,
  Tools,
  defineNode,
  type BudgetCap,
  type NodeResult,
  type NodeRunContext,
  type Origin,
  type RunOutcome,
  type StartedRun,
  type ToolOutcome,
} from "@polvo/kernel";
import { z } from "zod";

import { hasTemplate, valueAt } from "../graph/templates.js";
import type { FieldProblem, NodeWithExtras } from "./extras.js";

const originOf = (ctx: NodeRunContext<unknown>): Origin => ({
  kind: "automation",
  automationId: ctx.automation.id,
  automationRunId: ctx.automationRunId,
  nodeId: ctx.nodeId,
});

const cut = (text: string, max = 200): string =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** What a refused budget check means, for the owner. */
export function budgetMessage(cap: BudgetCap | "automation_day", resetsAt?: string): string {
  const what: Record<BudgetCap | "automation_day", string> = {
    run: "This run reached its spending limit.",
    agent_week: "This agent has used its budget for the week.",
    space_week: "This space has used its budget for the week.",
    call: "This call costs more than the per-call limit.",
    automation_day: "This automation has used its budget for today.",
  };
  const when = resetsAt ? ` It resets at ${resetsAt}.` : "";
  return `${what[cap]}${when} Nothing was spent on this step. Raise the limit in Settings to continue.`;
}

/** A failed result that still reports what was spent, so the daily cap counts it. */
const failedWithCost = <O>(
  error: string,
  reason: "budget" | "timeout" | "error",
  costMicrousd: number,
): NodeResult<O> => ({ status: "failed", error, reason, costMicrousd }) as NodeResult<O>;

// ---------- core.prompt_agent ----------

const promptConfig = z.strictObject({
  agentId: z
    .string()
    .min(1)
    .meta({
      title: "Agent",
      description: `Who does the work. "${MAIN_AGENT_REF}" asks the space's main agent, whoever it is when the step runs.`,
      widget: "agent",
    }),
  prompt: z.string().min(1).meta({
    title: "Prompt",
    description: "What to ask. Use {{ }} to include results of earlier steps.",
    widget: "textarea",
  }),
  workspaceId: z.string().min(1).nullable().optional().meta({
    title: "Workspace",
    description: "The repository to work in. Leave empty for the agent's default.",
    widget: "workspace",
    advanced: true,
  }),
  thread: z.enum(["separate", "agent", "chat"]).optional().meta({
    title: "Where the conversation goes",
    description:
      "separate: its own conversation, opened from the run. agent: your main chat with this agent, where you can follow up. chat: another chat of yours with this agent, picked below.",
    advanced: true,
  }),
  threadId: z.string().min(1).optional().meta({
    title: "Chat",
    description: "With thread chat: the chat with this agent the step posts in.",
    widget: "chat",
    advanced: true,
  }),
  harness: z
    .string()
    .min(1)
    .optional()
    .meta({ title: "Harness", widget: "harness", advanced: true }),
  model: z.string().min(1).optional().meta({ title: "Model", widget: "model", advanced: true }),
  notify: z.boolean().optional().meta({
    title: "Notify me when it is done",
    description:
      "For a step in a chat of yours with the agent: push to your phone when its turn ends well. On unless you turn it off; a turn that fails or stops at a limit always pushes.",
    advanced: true,
    // Left out, it is on: the push notices read `notify !== false`.
    default: true,
  }),
});

const promptOutput = z.strictObject({
  text: z.string().meta({ description: "The agent's final answer." }),
  state: z.string().meta({ description: "How the agent's run ended: succeeded." }),
  sessionId: z.string().meta({ description: "The conversation the agent worked in." }),
  runId: z.string(),
  costMicrousd: z.number().meta({ description: "What the run cost, in millionths of a dollar." }),
});

function agentRunFailure(outcome: RunOutcome): NodeResult<z.infer<typeof promptOutput>> {
  const said = outcome.summary.trim() ? ` It said: ${cut(outcome.summary.trim())}` : "";
  switch (outcome.state) {
    case "capped":
      return failedWithCost(
        `The agent stopped because its run reached a spending limit.${said}`,
        "budget",
        outcome.costMicrousd,
      );
    case "timed_out":
      return failedWithCost(
        `The agent ran out of time${outcome.endReason === "idle" ? " (it went silent)" : ""}.${said}`,
        "timeout",
        outcome.costMicrousd,
      );
    case "cancelled":
      return failedWithCost(
        outcome.endReason === "restart" || outcome.endReason === "shutdown"
          ? "The app restarted while the agent was working, which ended its run. Retry the run to ask again."
          : "The agent's run was stopped before it finished.",
        "error",
        outcome.costMicrousd,
      );
    default:
      return failedWithCost(
        outcome.endReason === "restart" || outcome.endReason === "shutdown"
          ? "The app restarted while the agent was working, which ended its run. Retry the run to ask again."
          : `The agent's run failed.${said}`,
        "error",
        outcome.costMicrousd,
      );
  }
}

/** How long a step into a busy agent chat waits before it asks again. */
export const BUSY_CHAT_RETRY_MS = 60_000;

/** `thread: "chat"` without a chat picked. */
export const NO_CHAT_PICKED = "Pick the chat this step posts in.";
/** `thread: "chat"`, and the chat was deleted, archived or is not this agent's ordinary chat. */
export const PICKED_CHAT_GONE =
  "The chat this step posts in is gone. Pick another chat in the step.";

/**
 * `thread: "chat"` in a step that asks the main agent (`MAIN_AGENT_REF`): the picked chat is
 * still there, but it is another agent's (the main agent's when it was picked). Never swapped for
 * the new main agent's main chat.
 */
export const PICKED_CHAT_OF_FORMER_MAIN =
  "The chat this step posts in belongs to your former main agent. Pick a chat of your main agent's in the step.";

/** A step that asks the main agent (`MAIN_AGENT_REF`) in a space that has none. */
export const NO_MAIN_AGENT =
  "This space has no main agent, so nothing was asked. Open an agent in Agents and choose Make main agent.";

/** The step posts in one of the owner's chats with the agent (the main one or a picked one). */
const inChat = (config: PromptConfig): boolean =>
  config.thread === "agent" || config.thread === "chat";

type PromptConfig = z.infer<typeof promptConfig>;
type PromptResult = NodeResult<z.infer<typeof promptOutput>>;

export function promptAgentNode(deps: { now?: () => Date } = {}): NodeWithExtras {
  const now = deps.now ?? (() => new Date());

  /**
   * The owner's chat with the agent has a run going (the owner is talking, or the agent handles a
   * report): wait a minute and ask again, never past the step's deadline. Nothing was started, so
   * the step's key is still unused for the next try.
   */
  function waitForChat(ctx: NodeRunContext<PromptConfig>): PromptResult {
    const at = now().getTime();
    const deadline = ctx.deadline?.getTime() ?? Number.POSITIVE_INFINITY;
    if (at >= deadline)
      return {
        status: "failed",
        error:
          "The agent's chat was busy for the whole of this step's time limit, so nothing was asked. Run it again, or give the step more time.",
        reason: "timeout",
      };
    const next = Math.min(at + BUSY_CHAT_RETRY_MS, deadline);
    return {
      status: "waiting",
      wait: { kind: "until", ref: new Date(next).toISOString() },
      summary: "Waiting for the chat to be free.",
    };
  }

  /**
   * The chat the run goes to: none for a separate conversation, the main chat for `agent`, the
   * picked chat for `chat`. A picked chat is checked on every try and never swapped for the main
   * one: one deleted, archived, made a child, or now another agent's fails the step.
   */
  async function chatOf(
    ctx: NodeRunContext<PromptConfig>,
    agentId: string,
  ): Promise<{ threadId?: string; failed?: PromptResult }> {
    const sessions = ctx.services.get(Sessions);
    const { thread, threadId } = ctx.config;
    if (thread === "agent")
      return { threadId: (await sessions.agentThread(ctx.space, agentId)).threadId };
    if (thread !== "chat") return {};
    if (!threadId) return { failed: { status: "failed", error: NO_CHAT_PICKED, reason: "error" } };
    const facts = await sessions.thread(ctx.space, threadId);
    if (!facts || facts.kind !== "agent" || facts.archived || facts.child)
      return { failed: { status: "failed", error: PICKED_CHAT_GONE, reason: "error" } };
    if (facts.agentId !== agentId) {
      // The chat is still there: it belongs to the agent that was the main agent when it was
      // picked. Say so, rather than call it gone.
      const formerMain = ctx.config.agentId === MAIN_AGENT_REF && facts.agentId !== null;
      return {
        failed: {
          status: "failed",
          error: formerMain ? PICKED_CHAT_OF_FORMER_MAIN : PICKED_CHAT_GONE,
          reason: "error",
        },
      };
    }
    return { threadId };
  }

  /**
   * Starts the agent's run under the step's key, or waits its turn in a busy agent chat. The main
   * agent is read on every try, so a routine that holds the reference follows a change of main
   * agent with no edit.
   */
  async function ask(ctx: NodeRunContext<PromptConfig>): Promise<PromptResult> {
    const { prompt } = ctx.config;
    let agentId = ctx.config.agentId;
    if (agentId === MAIN_AGENT_REF) {
      const main = await ctx.services.get(Sessions).mainAgent(ctx.space);
      if (!main) return { status: "failed", error: NO_MAIN_AGENT, reason: "error" };
      agentId = main.id;
    }
    const budget = await ctx.services.get(Budget).check(ctx.space, {
      agentId,
      estimateMicrousd: 0,
    });
    if (!budget.ok)
      return {
        status: "failed",
        error: budgetMessage(budget.cap, budget.resetsAt),
        reason: "budget",
      };
    const chat = await chatOf(ctx, agentId);
    if (chat.failed) return chat.failed;
    const { threadId } = chat;
    let started: StartedRun;
    try {
      started = await ctx.services.get(Runs).start(ctx.space, {
        agentId,
        prompt,
        origin: originOf(ctx),
        ...(threadId ? { threadId } : {}),
        ...(!threadId && ctx.config.workspaceId !== undefined
          ? { workspaceId: ctx.config.workspaceId }
          : {}),
        ...(ctx.config.harness ? { harness: ctx.config.harness } : {}),
        ...(ctx.config.model ? { model: ctx.config.model } : {}),
        title: ctx.automation.name,
        idempotencyKey: ctx.idempotencyKey,
      });
    } catch (err) {
      // Only the shared chat can be busy; any other refusal fails the step as before.
      if (inChat(ctx.config) && isCodedError(err, "busy")) return waitForChat(ctx);
      throw err;
    }
    return {
      status: "waiting",
      wait: { kind: "run", ref: started.runId },
      summary: "Waiting for the agent to finish.",
      sessionId: started.sessionId,
      runId: started.runId,
    };
  }

  /** The step's result once the agent's run ended, or null while it runs. */
  async function answerOf(
    ctx: NodeRunContext<PromptConfig>,
    runId: string,
  ): Promise<PromptResult | null> {
    const outcome = await ctx.services
      .get(Runs)
      .wait(ctx.space, runId, { timeoutMs: 0, signal: ctx.signal });
    if (!outcome) return null;
    if (outcome.state !== "succeeded") return agentRunFailure(outcome);
    return {
      status: "succeeded",
      output: {
        text: outcome.summary,
        state: outcome.state,
        sessionId: outcome.sessionId,
        runId: outcome.runId,
        costMicrousd: outcome.costMicrousd,
      },
      summary: cut(outcome.summary.replace(/\s+/g, " ").trim()),
      costMicrousd: outcome.costMicrousd,
      sessionId: outcome.sessionId,
      runId: outcome.runId,
    };
  }

  const node = defineNode({
    type: "core.prompt_agent",
    kind: "action",
    label: "Prompt an agent",
    description: "Asks an agent to do something and waits for its answer.",
    config: promptConfig,
    output: promptOutput,
    // An agent run is not repeated by itself: it costs money and may have changed things.
    policy: { ...DEFAULT_NODE_POLICY, retries: 0 },
    summarize: (c) => cut(`Ask: ${c.prompt.replace(/\s+/g, " ")}`, 120),
    run: (ctx) => ask(ctx),
    async resume(ctx, wait) {
      if (wait.kind === "until" && inChat(ctx.config)) {
        // The chat was busy: ask again. A run that already ended is answered at once.
        const asked = await ask(ctx);
        if (asked.status !== "waiting" || asked.wait.kind !== "run") return asked;
        return (await answerOf(ctx, asked.wait.ref)) ?? asked;
      }
      if (wait.kind !== "run")
        return { status: "failed", error: `Cannot continue from a ${wait.kind} wait.` };
      return (await answerOf(ctx, wait.ref)) ?? { status: "waiting", wait };
    },
  });
  return {
    ...(node as NodeWithExtras),
    category: "agent",
    paid: () => true,
    check(config, lookup) {
      const problems: FieldProblem[] = [];
      const agentId = config.agentId;
      if (
        typeof agentId === "string" &&
        agentId !== "" &&
        agentId !== MAIN_AGENT_REF &&
        !hasTemplate(agentId) &&
        lookup.agentExists &&
        !lookup.agentExists(agentId)
      )
        problems.push({
          field: "agentId",
          message: "The agent it should ask no longer exists. Pick another agent.",
        });
      const workspaceId = config.workspaceId;
      if (
        typeof workspaceId === "string" &&
        !hasTemplate(workspaceId) &&
        lookup.workspaceExists &&
        !lookup.workspaceExists(workspaceId)
      )
        problems.push({
          field: "workspaceId",
          message: "The workspace it should work in no longer exists. Pick another one.",
        });
      if (
        config.thread === "chat" &&
        (typeof config.threadId !== "string" || config.threadId === "")
      )
        problems.push({ field: "threadId", message: NO_CHAT_PICKED });
      return problems;
    },
  };
}

// ---------- core.call_tool ----------

const callToolConfig = z.strictObject({
  tool: z.string().regex(TOOL_NAME_RE, { error: "Pick a tool." }).meta({
    title: "Tool",
    description: "One of the tools the enabled plugins offer.",
    widget: "tool",
  }),
  input: z.record(z.string(), z.unknown()).optional().meta({
    title: "Input",
    description: "What to hand the tool. The form follows the tool that was picked.",
    widget: "tool_input",
  }),
});

function fromToolOutcome(outcome: ToolOutcome): NodeResult<unknown> {
  switch (outcome.status) {
    case "ok":
      return {
        status: "succeeded",
        output: outcome.output,
        summary: cut(outcome.text),
        costMicrousd: outcome.costMicrousd,
      };
    case "needs_approval":
      return {
        status: "waiting",
        wait: { kind: "approval", ref: outcome.approvalId },
        summary: "Waiting for your approval.",
      };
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

type CallToolConfig = z.infer<typeof callToolConfig>;

const invokeTool = async (
  ctx: NodeRunContext<CallToolConfig>,
  approvalId?: string,
): Promise<NodeResult<unknown>> =>
  fromToolOutcome(
    await ctx.services.get(Tools).invoke(ctx.space, {
      tool: ctx.config.tool,
      input: ctx.config.input ?? {},
      origin: originOf(ctx),
      // No agent is involved, so the node is the grant: the owner put this tool in the graph.
      grants: { tools: [ctx.config.tool], credentials: "plugin_slots" },
      idempotencyKey: ctx.idempotencyKey,
      ...(approvalId ? { approvalId } : {}),
    }),
  );

/** `approved`, or the result for an approval that is pending, denied, expired or cancelled. */
async function approvalState(
  ctx: NodeRunContext<unknown>,
  approvalId: string,
): Promise<{ approved: true; decidedAt: string; decidedBy?: string } | NodeResult<never>> {
  const approval = await ctx.services.get(Approvals).get(ctx.space, approvalId);
  switch (approval.status) {
    case "approved":
      return {
        approved: true,
        decidedAt: approval.decidedAt ?? new Date().toISOString(),
        ...(approval.decidedBy ? { decidedBy: approval.decidedBy } : {}),
      };
    case "pending":
      return { status: "waiting", wait: { kind: "approval", ref: approvalId } };
    case "denied":
      return {
        status: "failed",
        error: "You said no to this, so this path of the run ends here.",
        reason: "denied",
      };
    case "expired":
      return {
        status: "failed",
        error: "Nobody answered the approval in time, so it expired and this path ends here.",
        reason: "expired",
      };
    case "cancelled":
      return { status: "failed", error: "The approval was cancelled.", reason: "error" };
  }
}

export function callToolNode(): NodeWithExtras {
  const node = defineNode({
    type: "core.call_tool",
    kind: "action",
    label: "Call a tool",
    description:
      "Runs one tool from an enabled plugin. A tool that sends something outside the app asks for your approval first.",
    config: callToolConfig,
    output: z.unknown(),
    policy: DEFAULT_NODE_POLICY,
    summarize: (c) => `Call ${c.tool}`,
    run: (ctx) => invokeTool(ctx),
    async resume(ctx, wait) {
      if (wait.kind !== "approval")
        return { status: "failed", error: `Cannot continue from a ${wait.kind} wait.` };
      const state = await approvalState(ctx, wait.ref);
      return "approved" in state ? invokeTool(ctx, wait.ref) : state;
    },
  });
  return {
    ...(node as NodeWithExtras),
    category: "tool",
    check(config, lookup) {
      const name = config.tool;
      if (typeof name !== "string" || name === "" || !lookup.tool) return [];
      const tool = lookup.tool(name);
      if (!tool)
        return [
          {
            field: "tool",
            message: `The tool "${name}" is not available in this space. Its plugin may be switched off. Pick another tool or enable the plugin.`,
          },
        ];
      if (tool.value.surface && !tool.value.surface.includes("automation"))
        return [
          {
            field: "tool",
            message: `The tool "${tool.value.title}" is only for agents and cannot be a step.`,
          },
        ];
      const input = config.input ?? {};
      const parsed = tool.value.input.safeParse(input);
      if (parsed.success) return [];
      const problems: FieldProblem[] = [];
      for (const issue of parsed.error.issues) {
        const value = valueAt(input, issue.path);
        if (hasTemplate(value)) continue; // filled in at run time, checked then
        const path = issue.path.map(String).join(".");
        problems.push({
          field: path ? `input.${path}` : "input",
          message:
            value === undefined || value === ""
              ? `The tool "${tool.value.title}" needs a value for "${path || "input"}".`
              : `"${path || "input"}" is not valid for the tool "${tool.value.title}". ${issue.message}`,
        });
      }
      return problems;
    },
    requires(config, lookup) {
      const tool = typeof config.tool === "string" ? lookup.tool?.(config.tool) : undefined;
      return tool ? [tool.pluginId] : [];
    },
    outputFor: (config, lookup) =>
      typeof config.tool === "string" ? lookup.tool?.(config.tool)?.value.output : undefined,
    repeatable: (config, lookup) =>
      typeof config.tool === "string" && lookup.tool?.(config.tool)?.value.effect === "read",
    policyFor(config, lookup) {
      const tool = typeof config.tool === "string" ? lookup.tool?.(config.tool) : undefined;
      // A read changes nothing, so trying again is safe. Anything else is not repeated unasked.
      return { retries: tool?.value.effect === "read" ? 2 : 0 };
    },
    paid(config, lookup) {
      const tool = typeof config.tool === "string" ? lookup.tool?.(config.tool) : undefined;
      return tool?.value.estimateCost !== undefined;
    },
  };
}

// ---------- core.branch ----------

export const BRANCH_OPS = ["eq", "ne", "contains", "gt", "lt", "empty", "not_empty"] as const;
export type BranchOp = (typeof BRANCH_OPS)[number];
const NEEDS_RIGHT: readonly BranchOp[] = ["eq", "ne", "contains", "gt", "lt"];

const branchConfig = z.strictObject({
  left: z.string().meta({
    title: "Value",
    description: "Usually a reference to an earlier result, like {{nodes.collect.output.count}}.",
  }),
  op: z.enum(BRANCH_OPS).meta({
    title: "Condition",
    description:
      "eq: equals. ne: differs. contains: includes the text. gt / lt: greater or less than, as numbers. empty / not_empty: has nothing or something in it.",
  }),
  right: z.string().optional().meta({
    title: "Compare with",
    description: "Not used by empty and not_empty.",
  }),
});

const isEmptyText = (text: string): boolean =>
  ["", "null", "[]", "{}"].includes(text.replace(/\s+/g, ""));

/** The decision of a branch, or the reason it cannot be made. No expression language. */
export function evaluateBranch(
  left: string,
  op: BranchOp,
  right: string | undefined,
): { result: boolean } | { error: string } {
  if (op === "empty") return { result: isEmptyText(left) };
  if (op === "not_empty") return { result: !isEmptyText(left) };
  if (right === undefined) return { error: `The condition "${op}" needs a value to compare with.` };
  if (op === "eq") return { result: left.trim() === right.trim() };
  if (op === "ne") return { result: left.trim() !== right.trim() };
  if (op === "contains") return { result: left.toLowerCase().includes(right.toLowerCase()) };
  const a = left.trim() === "" ? Number.NaN : Number(left);
  const b = right.trim() === "" ? Number.NaN : Number(right);
  if (Number.isNaN(a))
    return { error: `"${cut(left, 60)}" is not a number, so it cannot be compared with ${op}.` };
  if (Number.isNaN(b))
    return { error: `"${cut(right, 60)}" is not a number, so it cannot be compared with ${op}.` };
  return { result: op === "gt" ? a > b : a < b };
}

export function branchNode(): NodeWithExtras {
  const node = defineNode({
    type: "core.branch",
    kind: "action",
    label: "Branch",
    description: "Compares a value and continues on the true path or the false path.",
    config: branchConfig,
    output: z.strictObject({ result: z.boolean() }),
    ports: ["true", "false"],
    policy: DEFAULT_NODE_POLICY,
    summarize: (c) =>
      cut(
        NEEDS_RIGHT.includes(c.op)
          ? `If ${c.left} ${c.op} ${c.right ?? ""}`
          : `If ${c.left} ${c.op}`,
        120,
      ),
    run(ctx) {
      const decided = evaluateBranch(ctx.config.left, ctx.config.op, ctx.config.right);
      if ("error" in decided)
        return Promise.resolve({ status: "failed", error: decided.error, reason: "error" });
      return Promise.resolve({
        status: "succeeded",
        output: { result: decided.result },
        port: decided.result ? "true" : "false",
        summary: decided.result ? "True" : "False",
      });
    },
  });
  return {
    ...(node as NodeWithExtras),
    category: "logic",
    repeatable: () => true, // it only compares two values
    paid: () => false,
    check(config) {
      const op = config.op as BranchOp;
      if (NEEDS_RIGHT.includes(op) && (config.right === undefined || config.right === ""))
        return [
          { field: "right", message: `The condition "${op}" needs a value to compare with.` },
        ];
      return [];
    },
  };
}

// ---------- core.wait_approval ----------

const waitApprovalConfig = z.strictObject({
  summary: z.string().min(1).meta({
    title: "What to ask",
    description: "Shown on the approval card. Use {{ }} to show results of earlier steps.",
    widget: "textarea",
  }),
  timeoutHours: z.number().positive().max(720).optional().meta({
    title: "Wait at most (hours)",
    description: "After this the approval expires and the path ends. Default 24.",
    advanced: true,
  }),
});

export function waitApprovalNode(): NodeWithExtras {
  const node = defineNode({
    type: "core.wait_approval",
    kind: "action",
    label: "Wait for approval",
    description:
      "Pauses the run until you approve. Saying no, or not answering in time, ends this path.",
    config: waitApprovalConfig,
    output: z.strictObject({
      decidedAt: z.string().meta({ description: "When the approval was given (ISO)." }),
      decidedBy: z.string().optional(),
    }),
    policy: DEFAULT_NODE_POLICY,
    summarize: (c) => cut(`Ask: ${c.summary.replace(/\s+/g, " ")}`, 120),
    async run(ctx) {
      const { approvalId } = await ctx.services.get(Approvals).request(ctx.space, {
        origin: originOf(ctx),
        action: `Continue "${ctx.automation.name}"`,
        summary: ctx.config.summary,
        details: [{ label: "Automation", value: ctx.automation.name }],
        // The wait node authorises nothing outward: it only lets this run go on (9.2).
        binding: {
          automationRunId: ctx.automationRunId,
          nodeId: ctx.nodeId,
          attempt: ctx.attempt,
        },
        expiresInMs: ctx.config.timeoutHours
          ? Math.round(ctx.config.timeoutHours * 3_600_000)
          : AUTOMATION_APPROVAL_TTL_MS,
      });
      return {
        status: "waiting",
        wait: { kind: "approval", ref: approvalId },
        summary: "Waiting for your approval.",
      };
    },
    async resume(ctx, wait) {
      if (wait.kind !== "approval")
        return { status: "failed", error: `Cannot continue from a ${wait.kind} wait.` };
      const state = await approvalState(ctx, wait.ref);
      if (!("approved" in state)) return state;
      return {
        status: "succeeded",
        output: {
          decidedAt: state.decidedAt,
          ...(state.decidedBy ? { decidedBy: state.decidedBy } : {}),
        },
        summary: "Approved.",
      };
    },
  });
  return { ...(node as NodeWithExtras), category: "logic", paid: () => false };
}

// ---------- core.send_message ----------

const sendMessageConfig = z.strictObject({
  text: z.string().min(1).meta({
    title: "Message",
    description: "Posted in this automation's thread. Use {{ }} to include earlier results.",
    widget: "textarea",
  }),
  sessionId: z.string().min(1).optional().meta({
    title: "Conversation",
    description: "Leave empty to post in this automation's own thread.",
    advanced: true,
  }),
});

export function sendMessageNode(): NodeWithExtras {
  const node = defineNode({
    type: "core.send_message",
    kind: "action",
    label: "Send a message",
    description: "Posts a message in the app, in this automation's thread.",
    config: sendMessageConfig,
    output: z.strictObject({ messageId: z.string() }),
    policy: DEFAULT_NODE_POLICY,
    summarize: (c) => cut(`Say: ${c.text.replace(/\s+/g, " ")}`, 120),
    async run(ctx) {
      const sessions = ctx.services.get(Sessions);
      const sessionId =
        ctx.config.sessionId ??
        (await sessions.routineThread(ctx.space, ctx.automation.id)).sessionId;
      const { messageId } = await sessions.post(ctx.space, sessionId, {
        author: { kind: "automation", automationId: ctx.automation.id },
        text: ctx.config.text,
        // By run and step, not by attempt: another try after a crash finds the message already
        // posted and answers with it, so the thread never shows it twice.
        idempotencyKey: `${ctx.automationRunId}:${ctx.nodeId}`,
      });
      return { status: "succeeded", output: { messageId }, summary: cut(ctx.config.text) };
    },
  });
  return {
    ...(node as NodeWithExtras),
    category: "message",
    paid: () => false,
    repeatable: () => true,
  };
}
