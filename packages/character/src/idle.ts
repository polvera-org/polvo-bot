/*
 * What a character does when nobody asks anything of it: now and then it looks around, blinks
 * twice, waves, hops, thinks for a moment or looks pleased. Pure logic: it is given the time and
 * a random source and answers with the next thing to do, so it can be tested without a clock.
 *
 * It is paced so it never feels twitchy: one thing at a time, a rest after each, a cooldown per
 * kind of thing, and never the same thing twice in a row. Only harmless expressions are played;
 * "needs you", "done" and "failed" mean something, so they are never shown for fun.
 */
import type { PolvoExpression, PolvoGaze } from "./engine.js";

export type PolvoIdleAction =
  | { kind: "blink"; seconds: number }
  | { kind: "look"; to: PolvoGaze; seconds: number }
  | { kind: "hop"; seconds: number }
  | { kind: "emote"; expression: PolvoExpression; seconds: number };

export interface PolvoIdleRule {
  id: string;
  /** How likely this is next to the others that are allowed right now. */
  weight: number;
  /** Seconds before the same thing may happen again. */
  cooldown: number;
  make(rng: () => number): PolvoIdleAction;
}

const between = (rng: () => number, a: number, b: number): number => a + rng() * (b - a);

/** The default repertoire. Looking around is common; a wave or a hop is a rare treat. */
export const POLVO_IDLE_RULES: readonly PolvoIdleRule[] = [
  {
    id: "look",
    weight: 6,
    cooldown: 3,
    make: (rng) => ({
      kind: "look",
      to: [(rng() < 0.5 ? -1 : 1) * between(rng, 0.45, 1), between(rng, -0.5, 0.45)],
      seconds: between(rng, 1.1, 2.3),
    }),
  },
  { id: "blink", weight: 3, cooldown: 5, make: () => ({ kind: "blink", seconds: 0.5 }) },
  { id: "hop", weight: 2, cooldown: 14, make: () => ({ kind: "hop", seconds: 0.5 }) },
  {
    id: "think",
    weight: 2,
    cooldown: 20,
    make: (rng) => ({ kind: "emote", expression: "thinking", seconds: between(rng, 1.8, 2.6) }),
  },
  {
    id: "happy",
    weight: 2,
    cooldown: 16,
    make: (rng) => ({ kind: "emote", expression: "happy", seconds: between(rng, 1.4, 2.1) }),
  },
  {
    id: "wave",
    weight: 1.5,
    cooldown: 26,
    make: () => ({ kind: "emote", expression: "hello", seconds: 1.5 }),
  },
];

export interface PolvoIdleOptions {
  rules?: readonly PolvoIdleRule[];
  /** Seconds of rest after one thing ends before the next may start: a random time in this range. */
  rest?: readonly [number, number];
  /** Seconds before the very first thing. */
  firstAfter?: number;
}

export interface PolvoIdle {
  /**
   * The thing to do at `now` (seconds, any steady clock), or null for "nothing yet". While
   * `busy` (speaking, being played with) nothing starts, and the rest begins again after.
   */
  next(now: number, busy?: boolean): PolvoIdleAction | null;
  /** Push the next thing at least `seconds` away: the visitor just did something. */
  defer(now: number, seconds: number): void;
}

export function createPolvoIdle(rng: () => number, options: PolvoIdleOptions = {}): PolvoIdle {
  const rules = options.rules ?? POLVO_IDLE_RULES;
  const [restMin, restMax] = options.rest ?? [2.4, 6];
  const lastAt = new Map<string, number>();
  let lastId = "";
  let nextAt: number | null = null;
  const first = options.firstAfter ?? 3;

  return {
    next(now, busy = false) {
      nextAt ??= now + first;
      if (busy) {
        /* whatever it was doing, it rests again once that is over */
        nextAt = Math.max(nextAt, now + restMin);
        return null;
      }
      if (now < nextAt) return null;
      const ready = rules.filter(
        (rule) => now - (lastAt.get(rule.id) ?? -Infinity) >= rule.cooldown,
      );
      /* never the same thing twice in a row (unless it is all it knows): rather do nothing */
      const pool = rules.length > 1 ? ready.filter((rule) => rule.id !== lastId) : ready;
      if (pool.length === 0) {
        nextAt = now + 1;
        return null;
      }
      let pick = rng() * pool.reduce((sum, rule) => sum + rule.weight, 0);
      let chosen = pool[pool.length - 1]!;
      for (const rule of pool) {
        pick -= rule.weight;
        if (pick < 0) {
          chosen = rule;
          break;
        }
      }
      const action = chosen.make(rng);
      lastAt.set(chosen.id, now);
      lastId = chosen.id;
      nextAt = now + action.seconds + between(rng, restMin, restMax);
      return action;
    },
    defer(now, seconds) {
      nextAt = Math.max(nextAt ?? 0, now + seconds);
    },
  };
}
