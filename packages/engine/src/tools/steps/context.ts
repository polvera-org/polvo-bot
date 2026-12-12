// Between validation and the budget: the call's context. Its signal aborts when the run ends or
// the tool times out; `close` unhooks it from the run.
import { randomUUID } from "node:crypto";

import type { ToolCallContext } from "@polvo/kernel";

import type { CallState, LiveCall } from "./types.js";

export function openCall(s: CallState): { live: LiveCall; close: () => void } {
  const { deps, space, call, scope, tool } = s;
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
            credentialIds: Array.isArray(call.grants.credentials) ? call.grants.credentials : [],
          },
        }
      : {}),
    ...(s.via
      ? {
          call: {
            callSessionId: s.via.callSessionId,
            agentId: s.via.agentId,
            credentialIds: Array.isArray(call.grants.credentials) ? call.grants.credentials : [],
          },
        }
      : {}),
    signal: abort.signal,
    idempotencyKey: call.idempotencyKey ?? callId,
    secrets: deps.credentials.toolSecrets(space, s.pluginId, call.grants.credentials),
    services: deps.services,
    emit(e) {
      if (!scope) return;
      if (e.type === "card") scope.log.append({ type: "card", toolCallId: callId, card: e.card });
      else scope.log.append({ type: "tool.progress", toolCallId: callId, message: e.message });
    },
    log: deps.log.child({ spaceId: space.id, tool: tool.name, callId }),
  };
  return {
    live: Object.assign(s, { ctx, abort }),
    close: () => scope?.signal.removeEventListener("abort", onRunEnd),
  };
}
