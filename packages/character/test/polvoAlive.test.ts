import { describe, expect, it } from "vitest";

import {
  POLVO,
  POLVO_IDLE_RULES,
  POLVO_TIERS,
  advancePolvo,
  attendPolvo,
  blinkPolvo,
  createPolvoIdle,
  createPolvoState,
  emotePolvo,
  glancePolvo,
  hopPolvo,
  normalizePolvoSpec,
  polvoFrame,
  polvoGaze,
  polvoReachFor,
  polvoStateFrame,
  polvoStillFrame,
  polvoTarget,
  settlePolvo,
  type PolvoClock,
  type PolvoIdleAction,
  type PolvoState,
} from "../src/index.js";
import { polvoStaticClock } from "../src/engine.js";
import { startPolvoSpeech } from "../src/runtime.js";

const spec = normalizePolvoSpec();
const run = (state: PolvoState, seconds: number, dt = 1 / 60) => {
  for (let t = 0; t < seconds; t += dt) advancePolvo(state, dt);
};
/** A repeatable random source. */
const seeded = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};
const moving = (extra: Partial<PolvoClock>): PolvoClock => ({
  ...polvoStaticClock(),
  motion: true,
  ...extra,
});
const firstX = (d: string) => Number(/^M(-?[\d.]+)/.exec(d)![1]);
/** Where an open path ends: the tip of the first tentacle in the arms path. */
const tipOf = (arms: string, index: number): [number, number] => {
  const strokes = arms.split("M").filter(Boolean);
  const end = /L(-?[\d.]+) (-?[\d.]+)$/.exec(strokes[index]!)!;
  return [Number(end[1]), Number(end[2])];
};

describe("looking", () => {
  it("looks straight ahead at its own face, and fully at something far away", () => {
    const head = POLVO_TIERS.full.head;
    expect(polvoGaze("full", [head.cx, head.cy])).toEqual([0, 0]);
    const near = polvoGaze("full", [head.cx + 7, head.cy]);
    expect(near[0]).toBeCloseTo(0.1);
    expect(near[1]).toBeCloseTo(0);
    const far = polvoGaze("full", [900, head.cy - 900]);
    expect(Math.hypot(...far)).toBeCloseTo(1);
    expect(far[0]).toBeGreaterThan(0);
    expect(far[1]).toBeLessThan(0);
  });

  it("moves the eyes and mouth toward the look and leans the body, a little", () => {
    const v = polvoTarget(spec, "full", "idle");
    const ahead = polvoFrame(spec, "full", "idle", v, moving({}));
    const right = polvoFrame(spec, "full", "idle", v, moving({ look: [1, 0] }));
    const shift = firstX(right.eyes[0].d) - firstX(ahead.eyes[0].d);
    expect(shift).toBeGreaterThan(1);
    expect(shift).toBeLessThan(POLVO_TIERS.full.eyeR);
    expect(firstX(right.mouth!.d)).toBeGreaterThan(firstX(ahead.mouth!.d));
    expect(right.transform).not.toBe(ahead.transform);
    expect(right.head).toBe(ahead.head);
  });

  it("leaves a still pose alone: attention is motion", () => {
    const v = polvoTarget(spec, "full", "idle");
    const still = polvoFrame(spec, "full", "idle", v, {
      ...polvoStaticClock(),
      look: [1, 1],
      hop: 4,
      reach: [
        { amount: 1, angle: -60 },
        { amount: 1, angle: -60 },
      ],
    });
    expect(still).toEqual(polvoStillFrame(spec, "full", "idle"));
  });
});

describe("reaching", () => {
  it("turns only the hand on the pointer's side, and only when the pointer is close", () => {
    const root = POLVO_TIERS.full.hand.root;
    const [left, right] = polvoReachFor("full", [root[0] + 20, root[1] - 20]);
    expect(left.amount).toBe(0);
    expect(right.amount).toBeGreaterThan(0.3);
    expect(right.angle).toBeCloseTo(-45);

    const mirrored = polvoReachFor("full", [100 - root[0] - 20, root[1] - 20]);
    expect(mirrored[0].amount).toBeCloseTo(right.amount);
    expect(mirrored[0].angle).toBeCloseTo(-45);
    expect(mirrored[1].amount).toBe(0);

    expect(polvoReachFor("full", [400, 50]).map((r) => r.amount)).toEqual([0, 0]);
    /* an arm never folds back through the body */
    expect(polvoReachFor("full", [51, 10])[1].angle).toBeGreaterThanOrEqual(-100);
  });

  it("brings the tip of that hand closer to the point", () => {
    const point: [number, number] = [96, 30];
    const v = polvoTarget(spec, "full", "idle");
    const rest = polvoFrame(spec, "full", "idle", v, moving({}));
    const reach = polvoFrame(
      spec,
      "full",
      "idle",
      v,
      moving({ reach: polvoReachFor("full", point) }),
    );
    /* four nubs, left side first: hand, foot; then the right hand and foot. A nub is short (a
       fifth of the body's half-height), so turning it toward the point moves its tip about half a
       unit (0.49, measured, at this reach); the old long arms moved theirs more than 4. */
    const far = (tip: [number, number]) => Math.hypot(tip[0] - point[0], tip[1] - point[1]);
    expect(polvoReachFor("full", point)[1].amount).toBeGreaterThan(0.5);
    expect(far(tipOf(reach.arms, 2))).toBeLessThan(far(tipOf(rest.arms, 2)) - 0.3);
    /* the left hand and both feet stay where they were */
    for (const nub of [0, 1, 3]) expect(tipOf(reach.arms, nub)).toEqual(tipOf(rest.arms, nub));
  });
});

describe("a character with a life of its own", () => {
  it("follows a pointer with its eyes, smoothly, and lets go when it leaves", () => {
    const state = createPolvoState(spec, "full", "idle");
    attendPolvo(state, [400, 36]);
    advancePolvo(state, 1 / 60);
    expect(state.look[0]).toBeGreaterThan(0);
    expect(state.look[0]).toBeLessThan(0.3);
    run(state, 1.5);
    expect(state.look[0]).toBeCloseTo(1, 2);

    attendPolvo(state, null);
    run(state, 1.5);
    expect(state.look[0]).toBeCloseTo(0, 2);
  });

  it("reaches for a pointer that is close, but not while its hands are busy", () => {
    const state = createPolvoState(spec, "full", "idle");
    attendPolvo(state, [90, 30]);
    run(state, 1);
    expect(state.reach[1].amount).toBeGreaterThan(0.2);
    expect(state.reach[0].amount).toBe(0);
    expect(polvoStateFrame(state, true).arms).not.toBe(
      polvoStateFrame(createPolvoState(spec, "full", "idle"), true).arms,
    );

    state.expr = "working";
    run(state, 1);
    expect(state.reach[1].amount).toBe(0);
  });

  it("glances away by itself, but a pointer has its attention first", () => {
    const state = createPolvoState(spec, "full", "idle");
    glancePolvo(state, [-1, 0], 1);
    run(state, 0.8);
    expect(state.look[0]).toBeLessThan(-0.8);
    run(state, 1.5);
    expect(state.look[0]).toBeCloseTo(0, 2);

    glancePolvo(state, [-1, 0], 5);
    attendPolvo(state, [400, 36]);
    run(state, 1.5);
    expect(state.look[0]).toBeGreaterThan(0.9);
  });

  it("plays an emote for a moment and returns to the state it is really in", () => {
    const state = createPolvoState(spec, "full", "working");
    emotePolvo(state, "happy", 1);
    expect(state.expr).toBe("happy");
    run(state, 0.9);
    expect(state.expr).toBe("happy");
    run(state, 0.2);
    expect(state.expr).toBe("working");
    expect(state.base).toBe("working");
  });

  it("never lets an emote interrupt a line being spoken", () => {
    const state = createPolvoState(spec, "full", "idle");
    startPolvoSpeech(state, "Hi, I'm Polvo!", { wave: true });
    emotePolvo(state, "thinking", 1);
    expect(state.expr).toBe("hello");
    expect(state.emoteUntil).toBe(0);
  });

  it("hops once and lands", () => {
    const state = createPolvoState(spec, "full", "idle");
    const ground = polvoStateFrame(state, true).transform;
    hopPolvo(state);
    run(state, 0.2);
    expect(state.hopT).toBeGreaterThan(0);
    const air = /translate\(\S+ (-?[\d.]+)\)/.exec(polvoStateFrame(state, true).transform)!;
    expect(Number(air[1])).toBeLessThan(-2);
    hopPolvo(state);
    run(state, 0.4);
    expect(state.hopT).toBe(-1);
    expect(polvoStateFrame(state, true).transform).toBe(ground);
  });

  it("blinks when told, and settles to a still, attentive nothing", () => {
    const state = createPolvoState(spec, "full", "idle");
    blinkPolvo(state);
    advancePolvo(state, 0.08);
    expect(state.blink).toBeGreaterThan(0.5);

    attendPolvo(state, [90, 30]);
    emotePolvo(state, "happy", 5);
    hopPolvo(state);
    run(state, 0.2);
    settlePolvo(state);
    expect(state.look).toEqual([0, 0]);
    expect(state.pointer).toBeNull();
    expect(state.reach.map((r) => r.amount)).toEqual([0, 0]);
    expect(state.hopT).toBe(-1);
    expect(state.expr).toBe("idle");
  });

  it("draws exactly what it drew before when nothing has its attention", () => {
    const state = createPolvoState(POLVO, "full", "idle");
    run(state, 0.5);
    const plain = polvoFrame(state.spec, state.tier, state.expr, state.v, {
      t: state.t,
      swayPh: state.swayPh,
      blink: state.blink,
      talk: state.talk,
      breathPh: state.breathPh,
      motion: true,
      pop: 1,
    });
    expect(polvoStateFrame(state, true)).toEqual(plain);
  });
});

describe("idle scheduler", () => {
  const play = (seed: number, seconds: number, busy: (t: number) => boolean = () => false) => {
    const idle = createPolvoIdle(seeded(seed));
    const log: { at: number; action: PolvoIdleAction }[] = [];
    for (let t = 0; t <= seconds; t += 0.2) {
      const action = idle.next(t, busy(t));
      if (action) log.push({ at: t, action });
    }
    return log;
  };
  const idOf = (action: PolvoIdleAction) =>
    action.kind === "emote" ? `emote:${action.expression}` : action.kind;

  it("waits before the first thing, then does one thing at a time with a rest after each", () => {
    const log = play(7, 600);
    expect(log.length).toBeGreaterThan(40);
    expect(log[0]!.at).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < log.length; i++) {
      const gap = log[i]!.at - log[i - 1]!.at;
      expect(gap).toBeGreaterThanOrEqual(log[i - 1]!.action.seconds + 2.4 - 1e-9);
    }
    /* and it does not go quiet for long either: something every ten seconds or so */
    expect(600 / log.length).toBeLessThan(10);
  });

  it("never does the same thing twice in a row, and respects each cooldown", () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const log = play(seed, 900);
      const last = new Map<string, number>();
      const cooldown = new Map([
        ["look", 3],
        ["blink", 5],
        ["hop", 14],
        ["emote:thinking", 20],
        ["emote:happy", 16],
        ["emote:hello", 26],
      ]);
      log.forEach(({ at, action }, i) => {
        const id = idOf(action);
        if (i > 0) expect(id).not.toBe(idOf(log[i - 1]!.action));
        if (last.has(id)) expect(at - last.get(id)!).toBeGreaterThanOrEqual(cooldown.get(id)!);
        last.set(id, at);
      });
    }
  });

  it("uses the whole repertoire, mostly looking around, and only harmless expressions", () => {
    const log = play(11, 3000);
    const count = new Map<string, number>();
    for (const { action } of log) count.set(idOf(action), (count.get(idOf(action)) ?? 0) + 1);
    expect([...count.keys()].sort()).toEqual(
      ["blink", "emote:happy", "emote:hello", "emote:thinking", "hop", "look"].sort(),
    );
    expect(count.get("look")).toBeGreaterThan(count.get("hop")!);
    expect(count.get("look")).toBeGreaterThan(count.get("emote:hello")!);
    for (const rule of POLVO_IDLE_RULES) {
      const action = rule.make(seeded(3));
      if (action.kind === "emote") {
        expect(["thinking", "happy", "hello"]).toContain(action.expression);
      }
      if (action.kind === "look") {
        expect(Math.abs(action.to[0])).toBeLessThanOrEqual(1);
        expect(Math.abs(action.to[1])).toBeLessThanOrEqual(1);
      }
    }
  });

  it("starts nothing while busy, and rests again afterwards", () => {
    const log = play(5, 120, (t) => t >= 20 && t < 60);
    expect(log.some(({ at }) => at >= 20 && at < 60)).toBe(false);
    const after = log.find(({ at }) => at >= 60)!;
    expect(after.at).toBeGreaterThanOrEqual(60 + 2.4 - 0.2 - 1e-9);
  });

  it("is repeatable from the same random source, and can be pushed back", () => {
    expect(play(9, 200)).toEqual(play(9, 200));
    const idle = createPolvoIdle(seeded(9));
    idle.next(0);
    idle.defer(0, 30);
    for (let t = 0; t < 30; t += 0.2) expect(idle.next(t)).toBeNull();
    expect(idle.next(30)).not.toBeNull();
  });
});
