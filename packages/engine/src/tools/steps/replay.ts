// Between grants and validation: a call with an idempotency key that already succeeded gets the
// first result again, without running.
import type { ToolOutcome } from "@polvo/kernel";

import type { CallState, StepResult } from "./types.js";
import { CONTINUE } from "./types.js";

/** Bounded: past this many keys the oldest go first. */
export const REPLAY_LIMIT = 2000;

export interface ReplayMemo {
  get(key: string): ToolOutcome | undefined;
  remember(key: string, outcome: ToolOutcome): void;
}

/** First successful result per idempotency key, for one pipeline. */
export function createReplayMemo(limit = REPLAY_LIMIT): ReplayMemo {
  const done = new Map<string, ToolOutcome>();
  return {
    get: (key) => done.get(key),
    remember(key, outcome) {
      done.set(key, outcome);
      if (done.size > limit) done.delete(done.keys().next().value!);
    },
  };
}

export const idempotencyKey = (s: Pick<CallState, "space" | "tool" | "call">): string | null =>
  s.call.idempotencyKey ? `${s.space.id}:${s.tool.name}:${s.call.idempotencyKey}` : null;

export function replay(memo: ReplayMemo) {
  return (s: CallState): StepResult => {
    const first = s.key ? memo.get(s.key) : undefined;
    return first ?? CONTINUE;
  };
}
