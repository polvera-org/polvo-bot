// In-memory `FastModel` (voice plan section 5; the spike's BRAIN_FAKE). No network and no key: each
// turn plays a script, word by word, the way the real stream sends text, then its tool calls, its
// usage and `done`. Turns queued with `push` are played first, in order; after that `reply` answers
// from the request (default: one plain line). Like the real one it never throws, ends with exactly
// one `done` or `error`, and stops with `aborted` when the request's signal fires.
import { sleep } from "@polvo/base";

import type { SpaceRef } from "../kernel.js";
import type {
  FastModelErrorCode,
  FastModelEvent,
  FastModelRequest,
  FastModelService,
  FastModelToolCall,
} from "../services.js";

/** One scripted turn. `toolCalls[].arguments` may be an object; it is sent as JSON text. */
export interface FakeFastModelTurn {
  text?: string;
  toolCalls?: { name: string; arguments?: unknown; id?: string }[];
  /** Reported as usage and on `done`. Default 0. */
  costMicrousd?: number;
  /** Answer with this error instead (after `text`, when both are given: a failure mid-reply). */
  error?: { code: FastModelErrorCode; message?: string };
  /** Pause before each word. Default: the fake's `wordMs`. */
  wordMs?: number;
}

export const FAKE_FAST_MODEL_REPLY = "Sure, I hear you. Tell me a bit more about what you need.";

export interface FakeFastModel extends FastModelService {
  /** Every request, in order (the signal left out). */
  calls: ({ spaceId: string } & Omit<FastModelRequest, "signal">)[];
  /** Turns to play next, before `reply` is asked. */
  push(...turns: FakeFastModelTurn[]): void;
  /** True: `ready` says ok. A string: `no_key` with that message. */
  setReady(v: true | string): void;
}

export function createFakeFastModel(
  o: {
    turns?: FakeFastModelTurn[];
    reply?: (req: FastModelRequest, space: SpaceRef) => FakeFastModelTurn;
    /** Default true. */
    ready?: true | string;
    /** Pause before each word. Default 0. */
    wordMs?: number;
  } = {},
): FakeFastModel {
  const queue = [...(o.turns ?? [])];
  const reply = o.reply ?? ((): FakeFastModelTurn => ({ text: FAKE_FAST_MODEL_REPLY }));
  let ready: true | string = o.ready ?? true;
  const calls: FakeFastModel["calls"] = [];

  async function* play(space: SpaceRef, req: FastModelRequest): AsyncGenerator<FastModelEvent> {
    const { signal, ...rest } = req;
    calls.push({ spaceId: space.id, ...structuredClone(rest) });
    const turn = queue.shift() ?? reply(req, space);
    const cost = Math.max(0, Math.round(turn.costMicrousd ?? 0));
    const attempts = [{ model: req.model, outcome: "ok" as const }];
    const end = (code: FastModelErrorCode, message: string, spent: number): FastModelEvent => ({
      type: "error",
      code,
      message,
      detail: code,
      costMicrousd: spent,
      usageKnown: spent > 0,
      attempts: [{ model: req.model, outcome: code }],
    });
    if (typeof ready === "string") return yield end("no_key", ready, 0);
    const wordMs = turn.wordMs ?? o.wordMs ?? 0;
    const text = turn.text ?? "";
    for (const word of text ? text.split(/(?<= )/) : []) {
      if (wordMs > 0) await sleep(wordMs, signal);
      if (signal?.aborted) return yield end("aborted", "The reply was stopped.", 0);
      yield { type: "text", delta: word };
    }
    if (signal?.aborted) return yield end("aborted", "The reply was stopped.", 0);
    if (turn.error)
      return yield end(turn.error.code, turn.error.message ?? "The fast model failed.", cost);
    const toolCalls: FastModelToolCall[] = (turn.toolCalls ?? []).map((c, i) => ({
      id: c.id ?? `call_fake_${calls.length}_${i}`,
      name: c.name,
      arguments:
        typeof c.arguments === "string" ? c.arguments : JSON.stringify(c.arguments ?? {}),
    }));
    const outputTokens = text ? text.split(" ").length : 0;
    yield { type: "usage", model: req.model, inputTokens: 0, outputTokens, costMicrousd: cost };
    for (const call of toolCalls) yield { type: "tool_call", call };
    yield {
      type: "done",
      model: req.model,
      text,
      toolCalls,
      costMicrousd: cost,
      usageKnown: true,
      attempts,
    };
  }

  return {
    calls,
    push(...turns) {
      queue.push(...turns);
    },
    setReady(v) {
      ready = v;
    },
    ready() {
      return Promise.resolve(
        ready === true
          ? { ok: true as const }
          : { ok: false as const, code: "no_key" as const, message: ready },
      );
    },
    stream: (space, req) => play(space, req),
  };
}
