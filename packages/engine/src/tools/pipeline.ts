// The one invoke pipeline (architecture 7.2). `Tools.invoke` is the only way a tool runs: the
// MCP proxy calls it for agents, automations call it through the kernel's `Tools` key. In order:
//
//   1 find  2 grants  3 validate  4 budget  5 approval  6 execute  7 output  8 record
//
// A step that says no returns a typed outcome; nothing here throws for a tool failure.
import { randomUUID } from "node:crypto";

import type {
  Approval,
  Grants,
  Logger,
  Origin,
  Registry,
  Services,
  SpaceRef,
  ToolCall,
  ToolCallContext,
  ToolDef,
  ToolInvoker,
  ToolOutcome,
} from "@polvo/kernel";
import { spentOf } from "@polvo/kernel";
import { addRunToolCost, getSpaceSettings } from "@polvo/db";

import type { EngineApprovals } from "../approvals/index.js";
import type { EngineAudit } from "../audit/index.js";
import type { EngineBudget } from "../budget/index.js";
import { describeRefusal, formatMicrousd } from "../budget/index.js";
import { inSpace } from "../core/context.js";
import { clip } from "../core/util.js";
import type { SecretRedactor } from "../redact/index.js";
import type { CredentialStore } from "../secrets/index.js";
import type { RunScope } from "./scope.js";
import { untrustedBlock } from "./untrusted.js";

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

export interface EngineTools extends ToolInvoker {
  /** The same pipeline for an agent's call: grants, origin, cost and events come from the run's scope. */
  invokeForRun(scope: RunScope, call: RunToolCall): Promise<ToolOutcome>;
  /** The tools an agent with these grants is offered: granted, registered, and on the agent surface. */
  offered(spaceId: string, grants: Grants): ToolDef[];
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
}

const refused = (
  reason: Extract<ToolOutcome, { status: "refused" }>["reason"],
  message: string,
): ToolOutcome => ({ status: "refused", reason, message });

const onSurface = (tool: ToolDef, surface: "agent" | "automation"): boolean =>
  !tool.surface || tool.surface.includes(surface);

function cutText(text: string): string {
  if (text.length <= MAX_TOOL_TEXT) return text;
  return `${text.slice(0, MAX_TOOL_TEXT)}\n[The result was ${text.length} characters; the rest was cut.]`;
}

export function createToolPipeline(deps: ToolPipelineDeps): EngineTools {
  const { approvals, budget, credentials, redactor } = deps;
  // First successful result per idempotency key. Bounded: the oldest entries go first.
  const done = new Map<string, ToolOutcome>();
  const remember = (key: string, outcome: ToolOutcome) => {
    done.set(key, outcome);
    if (done.size > 2000) done.delete(done.keys().next().value!);
  };

  async function run(
    space: SpaceRef,
    call: { tool: string; input: unknown; origin: Origin; grants: Grants } & Partial<RunToolCall>,
    scope: RunScope | null,
  ): Promise<ToolOutcome> {
    // 1. Find. A disabled plugin's tools are not in the space's registry.
    const found = deps.registry(space.id).tool(call.tool);
    const surface = scope ? "agent" : "automation";
    if (!found || !onSurface(found.value, surface))
      return refused("unavailable", `There is no tool "${call.tool}" in this space.`);
    const tool = found.value;
    const pluginId = found.pluginId;

    // 2. Grants: the tool by name, then every credential its slots resolve to (AGT-5).
    if (!call.grants.tools.includes(tool.name))
      return refused("grant", `The tool "${tool.name}" is not granted to this agent.`);
    const slots = tool.credentialSlots ?? [];
    if (slots.length > 0) {
      const check = await credentials.checkGrant(space, {
        pluginId,
        slots,
        granted: call.grants.credentials,
      });
      if (!check.ok)
        return refused(
          "grant",
          `The tool "${tool.name}" needs a credential that is not granted: ${check.missing.join(", ")}.`,
        );
    }

    const key = call.idempotencyKey ? `${space.id}:${tool.name}:${call.idempotencyKey}` : null;
    const first = key ? done.get(key) : undefined;
    if (first) return first;

    // 3. Validate.
    const parsed = tool.input.safeParse(call.input);
    if (!parsed.success)
      return { status: "error", message: `Invalid input: ${clip(parsed.error.message, 600)}` };
    const input: unknown = parsed.data;

    const abort = new AbortController();
    const onRunEnd = () => abort.abort();
    scope?.signal.addEventListener("abort", onRunEnd);
    if (scope?.signal.aborted) abort.abort();
    const callId = call.toolCallId ?? randomUUID();
    const ctx: ToolCallContext = {
      callId,
      space,
      origin: call.origin,
      ...(scope
        ? {
            run: {
              runId: scope.runId,
              sessionId: scope.sessionId,
              agentId: scope.agentId,
              checkoutPath: scope.checkoutPath,
              workdir: scope.workdir,
            },
          }
        : {}),
      signal: abort.signal,
      idempotencyKey: call.idempotencyKey ?? callId,
      secrets: credentials.toolSecrets(space, pluginId, call.grants.credentials),
      services: deps.services,
      emit(e) {
        if (!scope) return;
        if (e.type === "card") scope.log.append({ type: "card", toolCallId: callId, card: e.card });
        else scope.log.append({ type: "tool.progress", toolCallId: callId, message: e.message });
      },
      log: deps.log.child({ tool: tool.name, callId }),
    };

    try {
      // 4. Budget.
      let estimate = 0;
      try {
        estimate = Math.max(0, Math.ceil(tool.estimateCost?.(input, ctx) ?? 0));
      } catch (err) {
        return { status: "error", message: redactor.redactError(err) };
      }
      const allowed = await budget.check(space, {
        ...(scope ? { agentId: scope.agentId } : {}),
        estimateMicrousd: estimate,
      });
      if (!allowed.ok)
        return refused("budget", describeRefusal(allowed, space.timezone, { estimated: true }));
      if (scope && estimate > 0 && !scope.meter.fits(estimate))
        return refused(
          "budget",
          `This call is estimated at ${formatMicrousd(estimate)}, more than is left of this run's budget.`,
        );

      let execInput: unknown = input;
      // 5. Approval: always for an outward tool, and for any call estimated above the per-call cap.
      const overCap = estimate > 0 && (await budget.needsCallApproval(space, estimate));
      if (tool.effect === "outward" || overCap) {
        if (!call.approvalId) {
          const asked = tool.confirm
            ? await tool.confirm(input, ctx)
            : {
                action: tool.title,
                summary: `This call is estimated at ${formatMicrousd(estimate)}, above the per-call limit.`,
                binding: input,
              };
          if ("blocked" in asked) return refused("blocked", redactor.redact(asked.blocked));
          const settings = await inSpace(space, (db) => getSpaceSettings(db));
          const draft = {
            origin: call.origin,
            tool: tool.name,
            ...(call.toolCallId ? { toolCallId: call.toolCallId } : {}),
            ...(scope ? { sessionId: scope.sessionId, agentId: scope.agentId } : {}),
            action: asked.action,
            summary: asked.summary,
            ...(asked.details ? { details: asked.details } : {}),
            binding: asked.binding,
            expiresInMs:
              call.origin.kind === "automation"
                ? AUTOMATION_APPROVAL_TTL_MS
                : settings.chatApprovalMinutes * 60_000,
          };
          const approvalId = scope
            ? (
                await approvals.requestForRun(space, draft, {
                  runId: scope.runId,
                  threadId: scope.threadId,
                })
              ).id
            : (await approvals.request(space, draft)).approvalId;
          return { status: "needs_approval", approvalId };
        }

        let approval: Approval;
        try {
          approval = await approvals.get(space, call.approvalId);
        } catch {
          return refused("denied", "That approval does not exist.");
        }
        if (approval.tool !== tool.name || !sameOrigin(approval.origin, call.origin))
          return refused("denied", "That approval is for another action.");
        if (approval.status === "pending" && new Date(approval.expiresAt).getTime() <= Date.now()) {
          // Past its time but not swept yet: expire it now rather than keep the caller waiting.
          await approvals.sweep(space);
          approval = await approvals.get(space, call.approvalId);
        }
        if (approval.status === "pending")
          return { status: "needs_approval", approvalId: approval.id };
        if (approval.status === "expired")
          return refused("expired", "The approval expired unanswered.");
        if (approval.status !== "approved")
          return refused("denied", "The owner did not approve this.");
        // Checked and marked used in one statement: an approval authorises one execution.
        const used = await approvals.consume(space, approval.id, {
          tool: tool.name,
          ...(scope ? { runId: scope.runId } : {}),
          ...(call.origin.kind === "automation"
            ? { automationRunId: call.origin.automationRunId, nodeId: call.origin.nodeId }
            : {}),
        });
        if (!used) return refused("denied", "That approval was already used.");
        ctx.approved = { approvalId: approval.id, binding: approval.binding };
        // A tool without its own `confirm` was approved on its input as it was then (the
        // binding): execute exactly that, never an input changed after the approval.
        if (!tool.confirm) {
          const bound = tool.input.safeParse(approval.binding);
          if (!bound.success)
            return refused("denied", "That approval does not match this tool's input.");
          execInput = bound.data;
        }
      }

      // 6. Execute, with a timeout. After an approval the tool acts on `ctx.approved.binding`
      // (a tool with `confirm` reads it itself; one without gets it as its input).
      let outcome: ToolOutcome;
      let timer: NodeJS.Timeout | null = null;
      try {
        const result = await Promise.race([
          tool.execute(execInput, ctx),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              abort.abort();
              reject(
                new Error(
                  `The tool did not finish within ${Math.round(deps.toolTimeoutMs / 1000)} s.`,
                ),
              );
            }, deps.toolTimeoutMs);
          }),
        ]);
        // 7. Output: validate, redact, wrap what came from outside, cut.
        const output = tool.output.safeParse(result.output);
        if (!output.success) {
          outcome = {
            status: "error",
            message: `The tool returned an invalid output: ${clip(output.error.message, 600)}`,
          };
        } else {
          const clean: unknown = redactor.redactJson(output.data);
          const json = JSON.stringify(clean) ?? "null";
          const costMicrousd = Math.max(0, Math.round(result.costMicrousd ?? 0));
          outcome = {
            status: "ok",
            output: clean,
            text: cutText(tool.untrusted ? untrustedBlock(tool.name, json) : json),
            costMicrousd,
          };
        }
      } catch (err) {
        // Paid calls made before the failure still cost money: the tool marks them (`withSpend`).
        const spent = spentOf(err);
        outcome = {
          status: "error",
          message: redactor.redactError(err),
          ...(spent > 0 ? { costMicrousd: spent } : {}),
        };
      } finally {
        if (timer) clearTimeout(timer);
      }

      // 8. Record: the cost against the run (also of a call that failed after spending, once),
      // and an audit row for an outward tool (SAFE-11).
      const spentNow =
        outcome.status === "ok" || outcome.status === "error" ? (outcome.costMicrousd ?? 0) : 0;
      if (spentNow > 0 && scope) {
        const cost = spentNow;
        scope.meter.addTool(cost);
        await inSpace(space, (db) => addRunToolCost(db, scope.runId, cost)).catch((err: unknown) =>
          deps.log.error({ err: redactor.redactError(err) }, "could not record a tool's cost"),
        );
      }
      if (tool.effect === "outward") {
        await deps.audit.record(space, {
          actor: scope
            ? { kind: "agent", ref: scope.agentId }
            : call.origin.kind === "automation"
              ? { kind: "automation", ref: call.origin.automationId }
              : call.origin.kind === "owner"
                ? { kind: "owner", ref: call.origin.userId }
                : { kind: "system" },
          action: `tool.${tool.name}`,
          target: ctx.approved?.approvalId ?? null,
          detail: {
            ok: outcome.status === "ok",
            ...(outcome.status === "error" ? { error: outcome.message } : {}),
            ...(scope ? { runId: scope.runId, sessionId: scope.sessionId } : {}),
            ...(call.origin.kind === "automation"
              ? { automationRunId: call.origin.automationRunId, nodeId: call.origin.nodeId }
              : {}),
            approvalId: ctx.approved?.approvalId ?? null,
          },
        });
      }
      if (key && outcome.status === "ok") remember(key, outcome);
      return outcome;
    } catch (err) {
      return { status: "error", message: redactor.redactError(err) };
    } finally {
      scope?.signal.removeEventListener("abort", onRunEnd);
    }
  }

  return {
    invoke: (space, call: ToolCall) => run(space, call, null),
    invokeForRun: (scope, call) =>
      run(scope.space, { ...call, origin: scope.origin, grants: scope.grants }, scope),
    offered(spaceId, grants) {
      const registry = deps.registry(spaceId);
      const out: ToolDef[] = [];
      for (const name of grants.tools) {
        const tool = registry.tool(name)?.value;
        if (tool && onSurface(tool, "agent")) out.push(tool);
      }
      return out;
    },
  };
}

/** An approval is for one origin: the same automation node, or the same kind of caller. */
function sameOrigin(a: Approval["origin"], b: Origin): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "automation" && b.kind === "automation")
    return a.automationRunId === b.automationRunId && a.nodeId === b.nodeId;
  return true;
}
