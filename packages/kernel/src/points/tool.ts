// Tool provider contract (architecture 3.2). A plugin defines tools with `defineTool` and
// registers them in `enable`. Tools reach every harness through the MCP proxy and every
// automation through `Tools.invoke`; nothing else runs a tool.
import { z } from "zod";

import type { Services, SpaceRef } from "../kernel.js";
import type { Origin } from "../services.js";
import type { Logger } from "../types.js";
import type { Card } from "./run-events.js";
import type { PluginSecrets } from "./secrets.js";

/** Underscores only: the name surfaces to a harness as `mcp__polvo__<name>`. */
export const TOOL_NAME_RE = /^[a-z][a-z0-9_]{1,47}$/;
export const MCP_SERVER_NAME = "polvo";
/** The name a harness sees for an app tool. */
export const mcpToolName = (tool: string): string => `mcp__${MCP_SERVER_NAME}__${tool}`;

export const TOOL_EFFECTS = ["read", "write", "outward"] as const;
/**
 * `read`: no change anywhere. `write`: changes the space's own data. `outward`: something leaves
 * the app (a post, a publish, a push). Outward always needs approval (G-3).
 */
export type ToolEffect = (typeof TOOL_EFFECTS)[number];

export interface ToolDef<I extends z.ZodType = z.ZodType, O extends z.ZodType = z.ZodType> {
  /** `<plugin>_<verb>`: `research_web`, `slack_post`, `page_publish`. */
  name: string;
  title: string;
  /** Shown to the model. */
  description: string;
  input: I;
  output: O;
  effect: ToolEffect;
  /** Where it is offered. Default: both. */
  surface?: ("agent" | "automation")[];
  /**
   * Granted to every agent without being listed in its tools (web search, web questions). Only a
   * `read` tool with no credential slots may be: nothing it does needs the owner's say.
   */
  everyAgent?: boolean;
  /**
   * A delegated helper keeps this tool when its own agent lists it, even if its caller does not
   * (the one exception to DEL-4's intersection). For tools whose job belongs to the helper and
   * that give the caller nothing it could misuse: no credential slots, and anything outward still
   * asks the owner. The page tools are: the main agent hands a page to Pixel, which must deploy it.
   */
  helperKeeps?: boolean;
  /** Plugin secret fields it reads; checked against the caller's grants. */
  credentialSlots?: string[];
  /** The output is wrapped as untrusted content before a model sees it (SAFE-12). */
  untrusted?: boolean;
  /** Integer micro-USD, for the per-call cap and the budget check. */
  estimateCost?(input: z.output<I>, ctx: ToolCallContext): number;
  /**
   * Describes the approval card, or says why the action is blocked, before anything runs.
   * Required when `effect` is `outward`.
   */
  confirm?(input: z.output<I>, ctx: ToolCallContext): Promise<ConfirmRequest | { blocked: string }>;
  /**
   * Does the work. After an approval, `ctx.approved.binding` is the thing that was approved:
   * act on it and on nothing else, not on `input`.
   */
  execute(
    input: z.output<I>,
    ctx: ToolCallContext,
  ): Promise<{ output: z.input<O>; costMicrousd?: number }>;
}

/** True for a Zod schema (duck-typed, so two copies of zod still pass). */
export const isZodType = (v: unknown): boolean =>
  !!v && typeof v === "object" && typeof (v as { safeParse?: unknown }).safeParse === "function";

/**
 * Every invariant of a tool definition except its name pattern, as sentences. One rule set for
 * `defineTool` and the kernel's `register.tool` (H-08): a plugin that builds a `ToolDef` by hand
 * gets the same checks.
 */
export function checkTool(t: ToolDef): string[] {
  return [...checkToolShape(t), ...checkToolGrants(t)];
}

/** Required fields, schemas and the effect. */
function checkToolShape(t: ToolDef): string[] {
  const problems: string[] = [];
  if (typeof t.title !== "string" || !t.title) problems.push("title is required");
  if (typeof t.description !== "string" || !t.description)
    problems.push("description is required");
  if (!isZodType(t.input)) problems.push("input must be a zod schema");
  if (!isZodType(t.output)) problems.push("output must be a zod schema");
  if (!(TOOL_EFFECTS as readonly string[]).includes(t.effect))
    problems.push(`effect must be one of ${TOOL_EFFECTS.join(", ")}`);
  if (typeof t.execute !== "function") problems.push("execute() is required");
  return problems;
}

/** Confirmation, surfaces and who may be granted the tool. */
function checkToolGrants(t: ToolDef): string[] {
  const problems: string[] = [];
  const hasCredentials = (t.credentialSlots?.length ?? 0) > 0;
  if (t.effect === "outward" && typeof t.confirm !== "function")
    problems.push("an outward tool must define confirm()");
  if (t.surface && !t.surface.every((s) => s === "agent" || s === "automation"))
    problems.push('surface takes "agent" and "automation" only');
  if (t.everyAgent && (t.effect !== "read" || hasCredentials))
    problems.push("only a read tool with no credential slots may be granted to every agent");
  if (t.helperKeeps && hasCredentials)
    problems.push("a tool with credential slots cannot be kept by a helper");
  return problems;
}

/** Identity helper that infers the schema types. Validates the name and every invariant eagerly. */
export function defineTool<I extends z.ZodType, O extends z.ZodType>(
  t: ToolDef<I, O>,
): ToolDef<I, O> {
  if (!TOOL_NAME_RE.test(t.name)) throw new Error(`invalid tool name: ${JSON.stringify(t.name)}`);
  const problems = checkTool(t);
  if (problems.length) throw new Error(`tool ${t.name}: ${problems.join("; ")}`);
  return t;
}

const onAgentSurface = (t: Pick<ToolDef, "surface">): boolean =>
  !t.surface || t.surface.includes("agent");

/**
 * The tool names an agent's run is granted: the ones it lists that are registered and offered to
 * agents, then every registered `everyAgent` tool it does not list. One rule for a run of its own,
 * a delegated helper and an automation's "ask an agent" step.
 */
export function agentToolGrants(
  allowed: readonly string[],
  registry: { tool(name: string): { value: ToolDef } | undefined; tools(): { value: ToolDef }[] },
): string[] {
  const out = allowed.filter((name) => {
    const tool = registry.tool(name)?.value;
    return !!tool && onAgentSurface(tool);
  });
  const seen = new Set(out);
  for (const { value: t } of registry.tools())
    if (t.everyAgent && onAgentSurface(t) && !seen.has(t.name)) {
      out.push(t.name);
      seen.add(t.name);
    }
  return out;
}

/**
 * A tool's input as a JSON Schema object, the way a model is told about it: zod's conversion of the
 * input side, without `$schema`. A schema that does not convert, or is not an object, is offered
 * as an empty object.
 */
export function toolParameters(tool: Pick<ToolDef, "input">): Record<string, unknown> {
  try {
    const out = z.toJSONSchema(tool.input, { io: "input", unrepresentable: "any" }) as Record<
      string,
      unknown
    >;
    delete out.$schema;
    return out.type === "object" ? out : { type: "object", properties: {} };
  } catch {
    // ignore: a schema zod cannot convert is offered as a plain object
    return { type: "object", properties: {} };
  }
}

export interface ConfirmRequest {
  /** "Publish page", "Post to #launch". */
  action: string;
  summary: string;
  details?: { label: string; value: string }[];
  /** The exact thing approved, JSON-serialisable. `execute` acts on this and nothing else. */
  binding: unknown;
}

export type ToolEmit = { type: "card"; card: Card } | { type: "progress"; message: string };

export interface ToolCallContext {
  callId: string;
  space: SpaceRef;
  origin: Origin;
  /** Set when an agent called the tool. */
  /** `workdir` is the run's cwd: the checkout, or the scratch folder when `checkoutPath` is null. */
  run?: {
    runId: string;
    sessionId: string;
    agentId: string;
    checkoutPath: string | null;
    workdir?: string;
    /**
     * The credential ids this run may use (its grants: for a helper, only what both it and its
     * lead may use, DEL-4). Empty when the run's grants are not a list of ids.
     */
    credentialIds: readonly string[];
  };
  /**
   * Set when a voice call's talker called the tool (`ToolInvoker.invokeForCall`); never with `run`.
   * There is no run, so this says who the call is for: the agent on the call and the credential ids
   * granted to it, read from the database for this call, as its run's `credentialIds` would be.
   */
  call?: {
    callSessionId: string;
    agentId: string;
    credentialIds: readonly string[];
  };
  signal: AbortSignal;
  idempotencyKey: string;
  /** Set only after the owner approved this call. */
  approved?: { approvalId: string; binding: unknown };
  /** Scoped to the tool's own plugin. */
  secrets: PluginSecrets;
  services: Services;
  /** Cards and progress lines for the transcript. Never carries secrets. */
  emit(e: ToolEmit): void;
  log: Logger;
}

const SPENT = "spentMicrousd";

/**
 * Marks an error thrown by `execute` with what the call had already spent (paid calls made before
 * it failed), so the engine still counts it against the run. Returns the same error when it can
 * carry the mark, else a new one with it as the cause.
 */
export function withSpend(err: unknown, microusd: number): Error {
  const amount = Math.max(0, Math.round(microusd));
  const e = err instanceof Error ? err : new Error(String(err), { cause: err });
  if (Object.isExtensible(e)) {
    Object.defineProperty(e, SPENT, { value: amount, enumerable: false, configurable: true });
    return e;
  }
  const wrapped = new Error(e.message, { cause: e });
  Object.defineProperty(wrapped, SPENT, { value: amount, enumerable: false, configurable: true });
  return wrapped;
}

/** What a failed `execute` spent before it failed (see `withSpend`); 0 when unmarked. */
export function spentOf(err: unknown): number {
  const v = err && typeof err === "object" ? (err as Record<string, unknown>)[SPENT] : undefined;
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 0;
}
