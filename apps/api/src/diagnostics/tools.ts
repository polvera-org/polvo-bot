import { getAgent, writeAudit } from "@polvo/db";
import type { HostTool, HostToolContext, HostToolResult, RunScope } from "@polvo/engine";
import type { Redactor, SpaceRef } from "@polvo/kernel";
import type { Logger } from "pino";
import type { z } from "zod";

import { InvalidScorecardWindow } from "../scorecard/window.js";
import { checkDiagnosticAccess } from "./acl.js";
import type { DiagnosticActor, DiagnosticResource } from "./acl.js";

interface ToolDeps {
  log: Logger;
  redactor: Redactor;
}

interface DiagnosticTool<T> {
  name: string;
  description: string;
  input: z.ZodType<T>;
  resource: DiagnosticResource["kind"];
  targetId?: (input: T) => string | undefined;
  selfScoped?: true;
  read(space: SpaceRef, input: T, agentId: string): unknown;
}

export class DiagnosticMissing extends Error {}

function actorOf(scope: RunScope): DiagnosticActor {
  return {
    kind: "agent",
    agentId: scope.agentId,
    runId: scope.runId,
    spaceId: scope.space.id,
    origin: scope.origin,
    untrusted: scope.untrusted === true,
  };
}

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value) ?? "null");
const MAX_REPLY_BYTES = 60 * 1024;

/** Keep structured output valid when a stored record contains unusually large fields. */
export function boundValue(value: unknown, maxBytes: number): unknown {
  if (bytes(value) <= maxBytes) return value;
  return { truncated: true };
}

/** Clip an already-masked string by its encoded size, including JSON escapes. */
export function clipText(text: string, maxBytes: number): string {
  if (bytes(text) <= maxBytes) return text;
  let low = 0;
  let high = Math.min(text.length, maxBytes);
  while (low < high) {
    const end = Math.ceil((low + high) / 2);
    if (bytes(text.slice(0, end) + "…") <= maxBytes) low = end;
    else high = end - 1;
  }
  const prefix = text.slice(0, low).replace(/[\uD800-\uDBFF]$/, "");
  return prefix + "…";
}

/** Keep a contiguous page, so its cursor can resume at the first omitted row. */
export function boundedPage<T>(rows: T[], limit: number, maxBytes: number): T[] {
  const items: T[] = [];
  let left = maxBytes;
  for (const row of rows.slice(0, limit)) {
    left -= bytes(row) + 1;
    if (left < 0) break;
    items.push(row);
  }
  return items;
}

async function record(
  deps: ToolDeps,
  scope: RunScope,
  tool: string,
  resource: DiagnosticResource,
  reason?: string,
) {
  const action = reason ? "diagnostics.refused" : "diagnostics.read";
  const fields = {
    spaceId: scope.space.id,
    agentId: scope.agentId,
    runId: scope.runId,
    tool,
    resource: resource.kind,
    ...(reason ? { reason } : {}),
  };
  if (reason) deps.log.warn(fields, action);
  else deps.log.info(fields, action);
  await writeAudit(scope.space, {
    actor: { kind: "agent", ref: scope.agentId },
    action,
    target: resource.targetId ?? scope.runId,
    detail: fields,
  });
}

async function runDiagnosticTool<T>(
  deps: ToolDeps,
  definition: DiagnosticTool<T>,
  scope: RunScope,
  input: T,
): Promise<HostToolResult> {
  const targetId = definition.selfScoped ? scope.agentId : definition.targetId?.(input);
  const resource = {
    kind: definition.resource,
    spaceId: scope.space.id,
    ...(targetId ? { targetId } : {}),
  };
  const access = await checkDiagnosticAccess({ getAgent }, scope.space, actorOf(scope), resource);
  if (!access.allowed) {
    await record(deps, scope, definition.name, resource, access.reason);
    return { ok: false, status: "refused", reason: access.reason, message: access.message };
  }
  let output: unknown;
  try {
    output = boundValue(
      deps.redactor.redactJson(await definition.read(scope.space, input, scope.agentId)),
      MAX_REPLY_BYTES,
    );
  } catch (err) {
    const reason = err instanceof DiagnosticMissing ? "not_found"
      : err instanceof InvalidScorecardWindow ? "invalid_input" : null;
    await record(deps, scope, definition.name, resource, reason ?? "read_failed");
    if (!reason || !(err instanceof Error)) throw err;
    return { ok: false, status: "refused", reason, message: err.message };
  }
  await record(deps, scope, definition.name, resource);
  return { ok: true, output };
}

export function diagnosticTool<T>(deps: ToolDeps, definition: DiagnosticTool<T>): HostTool {
  const { name, description, input, resource } = definition;
  const resourceOf = (scope: RunScope) => ({
    kind: resource, spaceId: scope.space.id,
    ...(definition.selfScoped ? { targetId: scope.agentId } : {}),
  });
  return {
    name,
    description,
    input,
    available: async (scope) =>
      (await checkDiagnosticAccess({ getAgent }, scope.space, actorOf(scope), resourceOf(scope)))
        .allowed,
    onRefused: (scope, reason) => record(deps, scope, name, resourceOf(scope), reason),
    call: (data: unknown, { scope }: HostToolContext) =>
      runDiagnosticTool(deps, definition, scope, data as T),
  };
}
