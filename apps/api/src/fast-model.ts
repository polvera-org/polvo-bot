// The host's `FastModel` service (voice plan section 5): one streamed model turn for a voice call,
// through `@polvo/router`'s streaming client. The exception to "Polvo never runs the agent loop"
// lives here and in the talker that calls it.
//
// Before the turn: the agent's week and the space's week are checked (a small estimate; a refusal
// is an `error` event `budget` with the cap, and nothing is asked). The key: the same order as the
// web tools (web-keys.ts), with the agent as the caller: a saved OpenRouter key granted to that
// agent, then a space-wide one, then POLVO_OPENROUTER_API_KEY. It is used only inside the
// credential store's callback, for the length of the stream, and goes nowhere but the client.
// After the turn: what it cost, when the provider reported it, is recorded as spend `voice` against
// the agent, also when the caller aborted after usage arrived. A turn the caller aborted after the
// request went out, with no usage reported, is recorded as the estimate above (`estimated: true`):
// the provider bills the input all the same, so a stream of cancelled turns cannot spend for
// nothing. The stream ends after that record.
import { listAgentCredentialIds } from "@polvo/db";
import type {
  BudgetCap,
  BudgetService,
  FastModelEvent,
  FastModelRequest,
  FastModelService,
  SpaceRef,
} from "@polvo/kernel";
import type { StreamChat } from "@polvo/router";
import type { WebKeyCaller, WebKeys } from "@polvo/web-tools";
import type { Logger } from "pino";

/** What the budget check assumes one spoken turn costs: a tenth of a cent. */
export const FAST_MODEL_TURN_ESTIMATE_MICROUSD = 1_000;

export const FAST_MODEL_NO_KEY =
  "No OpenRouter key is set. Add one under Keys & logins (host openrouter.ai), or set POLVO_OPENROUTER_API_KEY on the server.";

export const FAST_MODEL_NOT_GRANTED =
  "The OpenRouter key under Keys & logins is not granted to this agent. Grant it to this agent on the agent's page, or call an agent that has it.";

/** `ready` without an agent, and its hint for one: a key granted to any agent counts. */
const ANY_AGENT: WebKeyCaller = { anyAgent: true };

const CAP_WORDS: Record<BudgetCap, string> = {
  run: "This turn reached its spending limit.",
  agent_week: "This agent has used its budget for the week.",
  space_week: "This space has used its budget for the week.",
  call: "This turn costs more than the per-call limit.",
};

export interface FastModelDeps {
  /** `webKeys(config, credentials, log)`: saved keys first, then the env. */
  keys: WebKeys;
  budget: Pick<BudgetService, "check" | "record">;
  client: StreamChat;
  log: Pick<Logger, "warn" | "error">;
  /** The credential ids granted to the agent. Default: the database. */
  agentKeys?: (space: SpaceRef, agentId: string) => Promise<readonly string[]>;
  estimateMicrousd?: number;
}

export function createFastModel(deps: FastModelDeps): FastModelService {
  const agentKeys = deps.agentKeys ?? listAgentCredentialIds;
  const estimate = deps.estimateMicrousd ?? FAST_MODEL_TURN_ESTIMATE_MICROUSD;
  const nothingSpent = { costMicrousd: 0, usageKnown: false, attempts: [] };
  const noKey: FastModelEvent = {
    type: "error",
    code: "no_key",
    message: FAST_MODEL_NO_KEY,
    detail: "no key",
    ...nothingSpent,
  };

  /** The agent as the key's caller: its own granted keys may be used, before space-wide ones. */
  async function callerOf(space: SpaceRef, agentId: string): Promise<WebKeyCaller | undefined> {
    try {
      return { agentId, credentialIds: await agentKeys(space, agentId) };
    } catch (err) {
      deps.log.warn({ err, spaceId: space.id, agentId }, "fast model: the agent's keys could not be read, using space-wide keys");
      return undefined;
    }
  }

  async function record(space: SpaceRef, req: FastModelRequest, end: FastModelEvent | null) {
    if (!end || (end.type !== "done" && end.type !== "error")) return;
    // Aborted with at least one request sent (an attempt was made) and no usage known.
    const guessed = end.type === "error" && end.code === "aborted" && !end.usageKnown && end.attempts.length > 0;
    if (!guessed && (!end.usageKnown || end.costMicrousd <= 0)) return;
    try {
      await deps.budget.record(space, {
        kind: "voice",
        microusd: guessed ? estimate : end.costMicrousd,
        estimated: guessed,
        agentId: req.agentId,
        ...(req.ref ? { ref: req.ref } : {}),
      });
    } catch (err) {
      deps.log.error({ err, spaceId: space.id, agentId: req.agentId }, "fast model: the turn's spend was not recorded");
    }
  }

  async function* turn(space: SpaceRef, req: FastModelRequest): AsyncGenerator<FastModelEvent> {
    let verdict: Awaited<ReturnType<BudgetService["check"]>>;
    try {
      verdict = await deps.budget.check(space, { agentId: req.agentId, estimateMicrousd: estimate });
    } catch (err) {
      deps.log.warn({ err, spaceId: space.id, agentId: req.agentId }, "fast model: the budget could not be checked");
      return yield {
        type: "error",
        code: "unavailable",
        message: "The budget could not be checked, so the fast model was not asked. Try again.",
        detail: "budget check failed",
        ...nothingSpent,
      };
    }
    if (!verdict.ok) {
      const when = verdict.resetsAt ? ` It resets at ${verdict.resetsAt}.` : "";
      return yield {
        type: "error",
        code: "budget",
        message: `${CAP_WORDS[verdict.cap]}${when} Nothing was spent. Raise the limit in Settings to keep talking.`,
        detail: verdict.cap,
        cap: verdict.cap,
        ...(verdict.resetsAt ? { resetsAt: verdict.resetsAt } : {}),
        ...nothingSpent,
      };
    }
    const caller = await callerOf(space, req.agentId);

    // The key exists only inside `keys.use`'s callback, so the stream runs there and its events
    // cross over through this queue. Leaving early aborts the request.
    const queue: FastModelEvent[] = [];
    let wake: (() => void) | null = null;
    let finished = false;
    const ping = () => {
      const w = wake;
      wake = null;
      w?.();
    };
    const push = (e: FastModelEvent) => {
      queue.push(e);
      ping();
    };
    const stop = new AbortController();
    const signal = req.signal ? AbortSignal.any([req.signal, stop.signal]) : stop.signal;
    const work = (async () => {
      try {
        const used = await deps.keys.use(
          space,
          "openrouter",
          async (apiKey) => {
            let end: FastModelEvent | null = null;
            for await (const e of deps.client.stream({
              apiKey,
              model: req.model,
              ...(req.fallbackModel ? { fallbackModel: req.fallbackModel } : {}),
              reasoning: req.reasoning,
              messages: req.messages,
              ...(req.tools ? { tools: req.tools } : {}),
              signal,
            })) {
              if (e.type === "done" || e.type === "error") end = e;
              else push(e);
            }
            return end;
          },
          caller,
        );
        if (!used.found) return push(noKey);
        await record(space, req, used.value);
        push(
          used.value ?? {
            type: "error",
            code: "provider",
            message: "The fast model ended without an answer.",
            detail: "no final event",
            ...nothingSpent,
          },
        );
      } catch (err) {
        deps.log.warn({ err, spaceId: space.id, agentId: req.agentId }, "fast model: the turn failed");
        push({
          type: "error",
          code: "unavailable",
          message: "The fast model could not be used. Try again.",
          detail: "host failure",
          ...nothingSpent,
        });
      } finally {
        finished = true;
        ping();
      }
    })();

    try {
      for (;;) {
        const e = queue.shift();
        if (e) {
          yield e;
          continue;
        }
        if (finished) return;
        await new Promise<void>((resolve) => (wake = resolve));
      }
    } finally {
      stop.abort();
      await work;
    }
  }

  return {
    // With an agent: the keys its turn would use; when none, whether another agent's key exists
    // (the message then says to grant it). Without: whether any agent could talk.
    async ready(space, q) {
      const found = async (caller?: WebKeyCaller) =>
        (await deps.keys.use(space, "openrouter", () => Promise.resolve(true), caller)).found;
      const missing = (message: string) => ({ ok: false as const, code: "no_key" as const, message });
      if (q.agentId) {
        if (await found(await callerOf(space, q.agentId))) return { ok: true };
        return missing((await found(ANY_AGENT)) ? FAST_MODEL_NOT_GRANTED : FAST_MODEL_NO_KEY);
      }
      if (await found()) return { ok: true };
      return (await found(ANY_AGENT)) ? { ok: true, someAgentsOnly: true } : missing(FAST_MODEL_NO_KEY);
    },
    stream: (space, req) => turn(space, req),
  };
}
