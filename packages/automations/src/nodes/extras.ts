// What a node type may add on top of the kernel's `NodeType` for this package's validation,
// runner and editor catalog. All of it is optional: a plugin's node works without any of it.
import type { NodePolicy, NodeType, Registered, ToolDef } from "@polvo/kernel";
import type { z } from "zod";

/** What validation and the runner can look up in the space. */
export interface SpaceLookup {
  nodeType(type: string): Registered<NodeType> | undefined;
  tool?(name: string): Registered<ToolDef> | undefined;
  /** A plugin's display name, when the plugin is loaded (enabled or not). */
  pluginName?(pluginId: string): string | undefined;
  agentExists?(agentId: string): boolean;
  workspaceExists?(workspaceId: string): boolean;
}

export interface FieldProblem {
  /** Dotted path into the node's config: `input.query`. */
  field?: string;
  message: string;
}

export interface NodeExtras {
  /** Save-time checks beyond the config schema. `config` is as written, templates unresolved. */
  check?(config: Record<string, unknown>, lookup: SpaceLookup): FieldProblem[];
  /** Plugins the node needs besides the one that registered it (Call tool: the tool's plugin). */
  requires?(config: Record<string, unknown>, lookup: SpaceLookup): string[];
  /** Policy defaults that depend on the config (Call tool: 2 retries for a read tool). */
  policyFor?(config: Record<string, unknown>, lookup: SpaceLookup): Partial<NodePolicy>;
  /**
   * True when running the node can cost money, so the automation's daily cap is checked first
   * (AUTO-13). Default: true for a plugin's node, which usually wraps a tool.
   */
  paid?(config: Record<string, unknown>, lookup: SpaceLookup): boolean;
  /**
   * True when running the step a second time does no harm: it changes nothing (a branch, a read)
   * or its one side effect is keyed by run and step, not by attempt (Send message). Such a step
   * is run again after a restart whatever its retry setting; any other step that was running
   * when the app stopped fails with reason `restart` unless its retries allow another attempt.
   */
  repeatable?(config: Record<string, unknown>, lookup: SpaceLookup): boolean;
  /**
   * The output's schema when it depends on the config (Call tool: the chosen tool's output), so
   * a reference to a field that the result will not have is caught on save.
   */
  outputFor?(config: Record<string, unknown>, lookup: SpaceLookup): z.ZodType | undefined;
  /** Triggers: the payload of a run started by hand, so templates on this trigger still resolve. */
  manualPayload?(config: Record<string, unknown>, now: Date): Record<string, unknown>;
  /** Triggers: when it fires next, for lists (AUTO-18). */
  nextFire?(config: Record<string, unknown>, now: Date, timezone: string): Date | null;
  /** Editor hint: where the node sits in the palette. */
  category?: "trigger" | "agent" | "tool" | "logic" | "message";
}

export type NodeWithExtras<C = unknown, O = unknown> = NodeType<C, O> & NodeExtras;

/** The extras of any node type; an empty object for a plain plugin node. */
export const extrasOf = (node: NodeType): NodeExtras => node as NodeWithExtras;

/** The core read steps (`nodes/reads.ts`): they only read, so a run that stops after them is quiet. */
export const CORE_READ_NODE_TYPES: readonly string[] = [
  "core.read_agent_runs",
  "core.read_agents_working",
  "core.read_waiting_on_owner",
];
