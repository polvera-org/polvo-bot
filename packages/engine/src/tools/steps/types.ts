// What the invoke pipeline's steps share (H-16). Each numbered step is one function that answers
// either a final `ToolOutcome` or `CONTINUE`; `run` in ../pipeline.ts folds over them in order.
import type {
  Grants,
  Logger,
  Origin,
  Registry,
  Services,
  SpaceRef,
  ToolCallContext,
  ToolDef,
  ToolOutcome,
} from "@polvo/kernel";

import type { EngineApprovals } from "../../approvals/index.js";
import type { EngineAudit } from "../../audit/index.js";
import type { EngineBudget } from "../../budget/index.js";
import type { SecretRedactor } from "../../redact/index.js";
import type { CredentialStore } from "../../secrets/index.js";
import type { RunScope } from "../scope.js";

/** What a model may be sent for one tool result. */
export const MAX_TOOL_TEXT = 64 * 1024;
/** AUTO-11. */
export const AUTOMATION_APPROVAL_TTL_MS = 24 * 60 * 60_000;

export interface RunToolCall {
  tool: string;
  input: unknown;
  /** The id of the `tool.started` event the proxy wrote for this call. */
  toolCallId: string;
  approvalId?: string;
  idempotencyKey?: string;
}

export interface ToolPipelineDeps {
  registry: (spaceId: string) => Registry;
  services: Services;
  approvals: EngineApprovals;
  budget: EngineBudget;
  credentials: CredentialStore;
  redactor: SecretRedactor;
  audit: EngineAudit;
  log: Logger;
  toolTimeoutMs: number;
  /**
   * The grants for a voice call's tool call: the agent's own, as its run would get them, once the
   * call session is checked. A string is the refusal. Default: read from the space's database
   * (`./call.ts`); tests without a database pass their own.
   */
  callGrants?: (space: SpaceRef, via: CallVia) => Promise<Grants | string>;
  /** The tools an agent lists, for `readToolsFor`; null: no such agent. Default: the database. */
  allowedTools?: (space: SpaceRef, agentId: string) => Promise<string[] | null>;
}

/**
 * A tool call from a voice call's talker (`invokeForCall`): the agent on the call, its session, and
 * the user the plugin says placed it (checked against the session's origin).
 */
export interface CallVia {
  kind: "call";
  agentId: string;
  callSessionId: string;
  userId: string;
}

/** One call as the pipeline receives it, from an automation (`invoke`) or a run (`invokeForRun`). */
export type PipelineCall = {
  tool: string;
  input: unknown;
  origin: Origin;
  grants: Grants;
} & Partial<RunToolCall>;

/** A step said "go on": the next step runs. */
export const CONTINUE = Symbol("tool-pipeline.continue");
export type Continue = typeof CONTINUE;
export type StepResult = ToolOutcome | Continue;

/** The call once its tool is found. Steps fill in the later fields as they pass. */
export interface CallState {
  deps: ToolPipelineDeps;
  space: SpaceRef;
  call: PipelineCall;
  /** Null for an automation's call. */
  scope: RunScope | null;
  /** Set for a voice call's (`invokeForCall`); absent on every other path. */
  via?: CallVia | null;
  tool: ToolDef;
  pluginId: string;
  /** The idempotency key, scoped to the space and the tool. Null without one. */
  key: string | null;
  /** The input, parsed by `validate`. */
  input: unknown;
  /** The cost estimate, set by `budget`. */
  estimate: number;
  /** What `execute` runs: the input, or an approval's binding (set by `approval`). */
  execInput: unknown;
}

/** A call past validation: it has a context and an abort controller. */
export interface LiveCall extends CallState {
  ctx: ToolCallContext;
  abort: AbortController;
}

export const refused = (
  reason: Extract<ToolOutcome, { status: "refused" }>["reason"],
  message: string,
): ToolOutcome => ({ status: "refused", reason, message });
