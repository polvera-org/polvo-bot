// A busy chat on the fake engine. The real engine refuses a new run in a chat that has one active
// (`EngineError` code `busy`, packages/engine/src/runs/start-session.ts); its check for a known
// idempotency key comes first, so a start under a key already used answers that run instead.
import { CodedError } from "@polvo/base";
import type { FakeRuns } from "@polvo/kernel/testing";

export interface BusyChat {
  /** Starts refused so far. */
  readonly refused: number;
  /** From now on every new start is refused. */
  occupy(): void;
  /** From now on new starts go through. */
  free(): void;
}

/**
 * Refuses new starts with `busy` while the chat is occupied. `firstRefusals`: instead of a switch,
 * each new idempotency key is refused that many times and then goes through, so a run reaches
 * the same end however often the app is killed in between.
 */
export function busyChat(
  runs: FakeRuns,
  o: { occupied?: boolean; firstRefusals?: number } = {},
): BusyChat {
  let occupied = o.occupied ?? o.firstRefusals === undefined;
  let refused = 0;
  const perKey = new Map<string, number>();
  const start = runs.start.bind(runs);
  runs.start = (space, input) => {
    const key = input.idempotencyKey;
    const known = key !== undefined && runs.started.some((s) => s.input.idempotencyKey === key);
    let refuse = !known && occupied;
    if (!known && key !== undefined && o.firstRefusals !== undefined) {
      const seen = perKey.get(key) ?? 0;
      refuse = seen < o.firstRefusals;
      if (refuse) perKey.set(key, seen + 1);
    }
    if (refuse) {
      refused++;
      return Promise.reject(
        new CodedError("busy", "A run is already active in this chat.", {
          details: { activeRunId: "the-owners-run" },
        }),
      );
    }
    return start(space, input);
  };
  return {
    get refused() {
      return refused;
    },
    occupy() {
      occupied = true;
    },
    free() {
      occupied = false;
    },
  };
}
