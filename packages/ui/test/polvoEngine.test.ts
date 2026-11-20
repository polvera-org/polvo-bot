import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

import {
  POLVO,
  POLVO_ACCESSORIES,
  POLVO_EXPRESSIONS,
  POLVO_EXPRESSION_ORDER,
  POLVO_HEADS,
  POLVO_ROLES,
  POLVO_TEAM_COLORS,
  POLVO_TIERS,
  generatePolvoAgent,
  generatePolvoTeam,
  isPolvoExpression,
  normalizePolvoSpec,
  polvoColor,
  polvoSpeech,
  polvoSpeechAt,
  polvoStillFrame,
  polvoTarget,
  polvoTierFor,
  type PolvoExpression,
  type PolvoFrame,
  type PolvoHead,
  type PolvoSpec,
  type PolvoTier,
} from "../src/components/PolvoCharacter/engine.js";
import {
  advancePolvo,
  createPolvoState,
  finishPolvoSpeech,
  polvoStateFrame,
  startPolvoSpeech,
} from "../src/components/PolvoCharacter/runtime.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const TIERS = Object.keys(POLVO_TIERS) as PolvoTier[];
const EXPRESSIONS = Object.keys(POLVO_EXPRESSIONS) as PolvoExpression[];

/** Every path string of a frame, in paint order. */
function paths(frame: PolvoFrame): string[] {
  return [
    frame.arms,
    frame.back,
    frame.head,
    frame.acc.fill,
    frame.acc.thick,
    frame.acc.thin,
    frame.eyes[0].d,
    frame.eyes[1].d,
    frame.mouth?.d ?? "",
    frame.acc.ink,
    frame.glyph?.a?.d ?? "",
    frame.glyph?.b.d ?? "",
  ];
}

describe("size tiers", () => {
  it("picks the tier each size was designed at", () => {
    expect([16, 24, 28].map(polvoTierFor)).toEqual(["tiny", "tiny", "tiny"]);
    expect([29, 32, 44].map(polvoTierFor)).toEqual(["small", "small", "small"]);
    expect([45, 48, 79].map(polvoTierFor)).toEqual(["mid", "mid", "mid"]);
    expect([80, 96, 320].map(polvoTierFor)).toEqual(["full", "full", "full"]);
  });

  it("gives a smaller avatar a bigger head, a thicker line and fewer tentacles", () => {
    const order: PolvoTier[] = ["full", "mid", "small", "tiny"];
    for (let i = 1; i < order.length; i++) {
      const big = POLVO_TIERS[order[i - 1]!];
      const small = POLVO_TIERS[order[i]!];
      expect(small.head.rx).toBeGreaterThan(big.head.rx);
      expect(small.sw).toBeGreaterThan(big.sw);
      expect(small.eyeR).toBeGreaterThan(big.eyeR);
      expect(small.legs.length).toBeLessThanOrEqual(big.legs.length);
    }
    // 2 hands + 2 per leg: 8, 6, 4, 4
    expect(order.map((t) => 2 + POLVO_TIERS[t].legs.length * 2)).toEqual([8, 6, 4, 4]);
  });
});

describe("specs and the seeded generator", () => {
  it("draws Polvo bare: sky, its own head, no accessory", () => {
    expect(POLVO).toMatchObject({ name: "Polvo", color: "sky", head: "polvo", accessory: "none" });
    expect(normalizePolvoSpec()).toEqual(POLVO);
  });

  it("falls back for a shape it does not know", () => {
    const odd = normalizePolvoSpec({
      head: "cube" as PolvoHead,
      accessory: "crown" as PolvoSpec["accessory"],
    });
    expect(odd.head).toBe("round");
    expect(odd.accessory).toBe("none");
  });

  it("makes the same agent from the same seed, and another from another", () => {
    expect(generatePolvoAgent("seed-a")).toEqual(generatePolvoAgent("seed-a"));
    expect(generatePolvoAgent("seed-a")).not.toEqual(generatePolvoAgent("seed-b"));
  });

  it("never gives an agent Polvo's colour or head, and ties the accessory to the role", () => {
    for (let i = 0; i < 60; i++) {
      const role = POLVO_ROLES[i % POLVO_ROLES.length]!;
      const agent = generatePolvoAgent(`agent-${i}`, role);
      expect(POLVO_TEAM_COLORS).toContain(agent.color);
      expect(agent.color).not.toBe("sky");
      expect(agent.head).not.toBe("polvo");
      expect(Object.keys(POLVO_HEADS)).toContain(agent.head);
      expect(agent.accessory).toBe(role.acc);
      expect(agent.role).toBe(role.id);
    }
    expect(POLVO_ACCESSORIES).toContain(generatePolvoAgent("free").accessory);
  });

  it("builds a team of Polvo plus one agent per role, with no colour or name used twice", () => {
    for (const seed of ["team-001", "team-002", "team-777"]) {
      const team = generatePolvoTeam(seed);
      expect(team).toHaveLength(POLVO_ROLES.length + 1);
      expect(team[0]).toEqual(POLVO);
      const rest = team.slice(1);
      expect(new Set(rest.map((s) => s.color)).size).toBe(rest.length);
      expect(new Set(rest.map((s) => s.name)).size).toBe(rest.length);
      expect(generatePolvoTeam(seed)).toEqual(team);
    }
  });

  it("names crayons by token and passes any other colour through", () => {
    expect(polvoColor("sky")).toBe("var(--polvo-char-sky)");
    expect(polvoColor("coral")).toBe("var(--polvo-char-coral)");
    expect(polvoColor("currentColor")).toBe("currentColor");
  });
});

describe("frames", () => {
  const cast: PolvoSpec[] = [
    normalizePolvoSpec(),
    ...generatePolvoTeam("team-001").slice(1),
    ...POLVO_ACCESSORIES.map((accessory) =>
      normalizePolvoSpec({ seed: `acc-${accessory}`, color: "coral", head: "tall", accessory }),
    ),
  ];

  it("draws every character, size and state with real numbers only", () => {
    for (const spec of cast) {
      for (const tier of TIERS) {
        for (const expression of EXPRESSIONS) {
          const frame = polvoStillFrame(spec, tier, expression);
          const all = [...paths(frame), frame.transform].join(" ");
          expect(all, `${spec.seed} ${tier} ${expression}`).not.toMatch(/NaN|Infinity|undefined/);
          expect(frame.head).toMatch(/^M[\d.-]+ [\d.-]+Q.*Z$/);
          expect(frame.eyes).toHaveLength(2);
          expect(frame.color).toBe(spec.color);
        }
      }
    }
  });

  it("keeps every still pose inside the 100 x 100 box, give or take a stroke", () => {
    // the head never leaves the box at any size, with any head shape
    for (const head of Object.keys(POLVO_HEADS) as PolvoHead[]) {
      for (const tier of TIERS) {
        const frame = polvoStillFrame(normalizePolvoSpec({ head }), tier, "idle");
        const numbers = frame.head.match(/-?\d+(\.\d+)?/g)!.map(Number);
        expect(Math.min(...numbers), `${head} ${tier}`).toBeGreaterThanOrEqual(0);
        expect(Math.max(...numbers), `${head} ${tier}`).toBeLessThanOrEqual(100);
      }
    }
  });

  it("changes the face and the silhouette with every state, never only a colour", () => {
    const spec = normalizePolvoSpec();
    for (const tier of ["full", "mid"] as const) {
      const states = POLVO_EXPRESSION_ORDER.map((e) => polvoStillFrame(spec, tier, e));
      for (let a = 0; a < states.length; a++) {
        for (let b = a + 1; b < states.length; b++) {
          const names = `${tier}: ${POLVO_EXPRESSION_ORDER[a]} vs ${POLVO_EXPRESSION_ORDER[b]}`;
          const face = (f: PolvoFrame) => `${f.eyes[0].d}|${f.eyes[1].d}|${f.mouth?.d}`;
          const sameFace = face(states[a]!) === face(states[b]!);
          const sameArms = states[a]!.arms === states[b]!.arms;
          // idle and talking share a resting face (the mouth moves when it speaks)
          expect(sameFace && sameArms, names).toBe(false);
        }
      }
    }
  });

  it("draws a working face awake: open dot eyes on its work, never the shut line of sleep", () => {
    const y = (d: string) => Number(/^M[-\d.]+ ([-\d.]+)/.exec(d)![1]);
    for (const tier of TIERS) {
      const line = POLVO_TIERS[tier].line;
      for (const spec of [normalizePolvoSpec(), ...generatePolvoTeam("team-001")]) {
        const idle = polvoStillFrame(spec, tier, "idle");
        const working = polvoStillFrame(spec, tier, "working");
        const sleeping = polvoStillFrame(spec, tier, "sleeping");
        for (const i of [0, 1] as const) {
          const name = `${spec.name} ${tier} eye ${i}`;
          /* a dot is a point drawn with a round, thick stroke; a shut eye is a thin line */
          expect(working.eyes[i].d, name).toMatch(/h0\.01$/);
          expect(idle.eyes[i].d, name).toMatch(/h0\.01$/);
          expect(sleeping.eyes[i].d, name).not.toMatch(/h0\.01$/);
          expect(working.eyes[i].sw, name).toBeGreaterThan(line * 1.5);
          expect(sleeping.eyes[i].sw, name).toBe(line);
          /* nearly as big as a resting eye, and looking down at what the hands do */
          expect(working.eyes[i].sw, name).toBeGreaterThan(idle.eyes[i].sw * 0.8);
          expect(y(working.eyes[i].d), name).toBeGreaterThan(y(idle.eyes[i].d));
        }
      }
    }
  });

  it("draws state glyphs by size: all when large, only the three badges when small, none when tiny", () => {
    const spec = normalizePolvoSpec();
    const glyphOf = (tier: PolvoTier, e: PolvoExpression) => polvoStillFrame(spec, tier, e).glyph;
    for (const tier of ["full", "mid"] as const) {
      for (const e of [
        "thinking",
        "working",
        "needs",
        "done",
        "sleeping",
        "talking",
        "failed",
      ] as const)
        expect(glyphOf(tier, e), `${tier} ${e}`).not.toBeNull();
      for (const e of ["idle", "happy", "hello"] as const) expect(glyphOf(tier, e)).toBeNull();
    }
    for (const e of ["needs", "done", "failed"] as const)
      expect(glyphOf("small", e)).not.toBeNull();
    for (const e of ["thinking", "working", "sleeping", "talking"] as const)
      expect(glyphOf("small", e)).toBeNull();
    for (const e of EXPRESSIONS) expect(glyphOf("tiny", e)).toBeNull();
    expect(polvoStillFrame(spec, "full", "needs", { glyph: false }).glyph).toBeNull();
  });

  it("colours the badges by meaning: lime asks for you, flame failed, the check follows the page", () => {
    const spec = normalizePolvoSpec();
    const needs = polvoStillFrame(spec, "full", "needs").glyph!;
    expect(needs.a).toMatchObject({ fill: "lime", stroke: "limeRim" });
    expect(needs.b.stroke).toBe("ink");
    const done = polvoStillFrame(spec, "full", "done").glyph!;
    expect(done.a?.fill).toBe("fg");
    expect(done.b.stroke).toBe("bg");
    const failed = polvoStillFrame(spec, "full", "failed").glyph!;
    expect(failed.a?.fill).toBe("flame");
    expect(polvoStillFrame(spec, "full", "thinking").glyph!.a).toBeNull();
  });

  it("reduces quiet mode to a head and two eyes", () => {
    const loud = polvoStillFrame(
      normalizePolvoSpec({ accessory: "cap", color: "coral" }),
      "full",
      "needs",
    );
    expect(loud.arms).not.toBe("");
    expect(loud.acc.fill).not.toBe("");
    const quiet = polvoStillFrame(
      normalizePolvoSpec({ accessory: "cap", color: "coral" }),
      "full",
      "needs",
      { quiet: true },
    );
    expect(quiet.arms).toBe("");
    expect(quiet.mouth).toBeNull();
    expect(quiet.glyph).toBeNull();
    expect(quiet.acc).toMatchObject({ fill: "", thick: "", thin: "", ink: "" });
    expect(quiet.head).not.toBe("");
  });

  it("holds the pencil in a tentacle, and only for whoever has one", () => {
    const writer = normalizePolvoSpec({ accessory: "pencil", color: "sun" });
    for (const tier of ["full", "mid", "small"] as const)
      expect(polvoStillFrame(writer, tier, "idle").back, tier).toMatch(/^M.*Z$/);
    expect(polvoStillFrame(writer, "tiny", "idle").back).toBe("");
    expect(polvoStillFrame(normalizePolvoSpec(), "full", "idle").back).toBe("");
    // the holding arm changes pose, the other one keeps resting
    const plain = polvoTarget(normalizePolvoSpec(), "full", "idle");
    const held = polvoTarget(writer, "full", "idle");
    expect(held.h1l).toBe(POLVO_TIERS.full.poses.hold!.len);
    expect(held.h0l).toBe(plain.h0l);
  });

  it("keeps glasses on the face: the eyes sit in the ring centres", () => {
    const spec = normalizePolvoSpec({ accessory: "glasses", head: "tall", color: "leaf" });
    const frame = polvoStillFrame(spec, "small", "idle");
    expect(frame.acc.ink).not.toBe("");
    expect(polvoStillFrame(spec, "tiny", "idle").acc.ink).toBe("");
  });

  it("opens the mouth while speaking", () => {
    const spec = normalizePolvoSpec();
    const shut = polvoStillFrame(spec, "full", "talking");
    const open = polvoStillFrame(spec, "full", "talking", { talk: 0.9 });
    expect(open.mouth?.d).not.toBe(shut.mouth?.d);
    expect(polvoStillFrame(spec, "tiny", "idle", { mouth: false }).mouth).toBeNull();
  });

  it("knows its own state names", () => {
    expect(isPolvoExpression("needs")).toBe(true);
    expect(isPolvoExpression("toString")).toBe(false);
    expect(POLVO_EXPRESSION_ORDER).not.toContain("hello");
  });
});

describe("speech", () => {
  it("turns a line into one mouth movement per vowel group, with a start per word", () => {
    const line = polvoSpeech("Hi, I'm Polvo!");
    expect(line.words).toHaveLength(3);
    expect([...line.words]).toEqual([...line.words].sort((a, b) => a - b));
    const times = line.keys.map((k) => k[0]);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    for (const [, open] of line.keys) {
      expect(open).toBeGreaterThanOrEqual(0);
      expect(open).toBeLessThanOrEqual(1);
    }
    expect(line.total).toBeGreaterThan(line.words[2]!);
    expect(polvoSpeechAt(line, 0)).toBe(0);
    expect(polvoSpeechAt(line, line.total + 1)).toBe(0);
    // somewhere in the first word the mouth is open
    expect(polvoSpeechAt(line, line.words[0]! + 0.06)).toBeGreaterThan(0.3);
  });

  it("pauses after punctuation and survives a word with no vowel", () => {
    const flat = polvoSpeech("one two");
    const paused = polvoSpeech("one. two");
    expect(paused.words[1]!).toBeGreaterThan(flat.words[1]!);
    expect(polvoSpeech("hmm").keys.length).toBeGreaterThan(2);
    expect(polvoSpeech("").words).toEqual([]);
  });
});

describe("a live character", () => {
  const run = (state: ReturnType<typeof createPolvoState>, seconds: number, dt = 1 / 60) => {
    for (let t = 0; t < seconds; t += dt) advancePolvo(state, dt);
  };

  it("blends from one state's pose into the next instead of jumping", () => {
    const state = createPolvoState(normalizePolvoSpec(), "full", "idle");
    const idle = polvoTarget(state.spec, "full", "idle");
    const needs = polvoTarget(state.spec, "full", "needs");
    state.expr = state.base = "needs";
    advancePolvo(state, 1 / 60);
    // one frame in: on the way, at neither end
    expect(state.v.h1a).toBeLessThan(idle.h1a!);
    expect(state.v.h1a).toBeGreaterThan(needs.h1a!);
    run(state, 2);
    for (const key of Object.keys(needs)) expect(state.v[key]).toBeCloseTo(needs[key]!, 2);
  });

  it("blinks only while both eyes are open dots", () => {
    const awake = createPolvoState(normalizePolvoSpec(), "full", "idle");
    let blinked = false;
    for (let i = 0; i < 60 * 12; i++) {
      advancePolvo(awake, 1 / 60);
      if (awake.blink > 0.5) blinked = true;
    }
    expect(blinked).toBe(true);

    const asleep = createPolvoState(normalizePolvoSpec(), "full", "sleeping");
    for (let i = 0; i < 60 * 12; i++) {
      advancePolvo(asleep, 1 / 60);
      expect(asleep.blink).toBe(0);
    }
  });

  it("pops a new state's glyph in, and stands still with motion off", () => {
    const state = createPolvoState(normalizePolvoSpec(), "full", "idle");
    state.expr = state.base = "needs";
    advancePolvo(state, 1 / 60);
    expect(state.glyphName).toBe("alert");
    expect(state.glyphT).toBeLessThan(0.05);
    const still = polvoStateFrame(state, false);
    const stillAgain = polvoStateFrame(state, false);
    expect(stillAgain).toEqual(still);
    run(state, 1);
    const moving = polvoStateFrame(state, true);
    expect(moving.glyph).not.toBeNull();
    expect(moving.arms).not.toBe(polvoStateFrame(state, false).arms);
  });

  it("speaks a line word by word, then goes back to what it was doing", () => {
    const state = createPolvoState(normalizePolvoSpec(), "full", "thinking");
    const words: number[] = [];
    let ended = 0;
    startPolvoSpeech(state, "Hi, I'm Polvo!", {
      wave: true,
      onWord: (i) => words.push(i),
      onEnd: () => ended++,
    });
    expect(state.expr).toBe("hello");
    advancePolvo(state, 0.2);
    expect(words).toEqual([0]);
    expect(state.talk).toBeGreaterThanOrEqual(0);
    run(state, 4);
    expect(words).toEqual([0, 1, 2]);
    expect(ended).toBe(1);
    expect(state.expr).toBe("thinking");
    expect(state.talk).toBe(-1);
  });

  it("cut short, still reports every word and the end exactly once", () => {
    const state = createPolvoState(normalizePolvoSpec(), "full", "idle");
    const words: number[] = [];
    let ended = 0;
    startPolvoSpeech(state, "one two three", {
      onWord: (i) => words.push(i),
      onEnd: () => ended++,
    });
    expect(state.expr).toBe("talking");
    advancePolvo(state, 0.2);
    finishPolvoSpeech(state);
    finishPolvoSpeech(state);
    expect(words).toEqual([0, 1, 2]);
    expect(ended).toBe(1);
    expect(state.expr).toBe("idle");
  });
});

describe("character colours (theme/tokens.css)", () => {
  const tokens = readFileSync(join(HERE, "../src/theme/tokens.css"), "utf8");
  const token = (name: string): string => {
    const m = new RegExp(`--polvo-char-${name}:\\s*(#[0-9a-f]{6});`, "i").exec(tokens);
    if (!m) throw new Error(`--polvo-char-${name} is not a hex colour in tokens.css`);
    return m[1]!;
  };
  const luminance = (hex: string): number => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string): number => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
    return (hi + 0.05) / (lo + 0.05);
  };

  it("has a token for every body colour, and an ink face reads on each at 6:1 or better", () => {
    const ink = token("ink");
    for (const id of ["sky", ...POLVO_TEAM_COLORS]) {
      expect(contrast(ink, token(id)), id).toBeGreaterThanOrEqual(6);
    }
    for (const badge of ["lime", "flame"]) {
      expect(contrast(ink, token(badge)), badge).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps raw colours out of the engine", () => {
    for (const file of [
      "engine.ts",
      "runtime.ts",
      "parts.tsx",
      "PolvoCharacter.tsx",
      "PolvoLogo.tsx",
    ]) {
      const source = readFileSync(join(HERE, "../src/components/PolvoCharacter", file), "utf8");
      expect(source, file).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
    }
  });
});

/*
 * The engine is a port of the moodboard prototype. While that prototype is in the repo, the port
 * must draw exactly what it draws: same team from the same seed, same path data for every
 * character, size and state.
 */
const PROTOTYPE = join(HERE, "../../../docs/design/moodboard-a/polvo-engine.js");

interface Prototype {
  POLVO: Record<string, unknown>;
  COLORS: { id: string; hex: string }[];
  team(seed: string): Array<Record<string, unknown>>;
  inner(spec: Record<string, unknown>, opts: Record<string, unknown>): string;
}

/* The prototype is a classic script (it also fills `module.exports`); this repo is ES modules. */
function loadPrototype(): Prototype {
  const sandbox = { module: { exports: {} as Prototype } };
  runInNewContext(readFileSync(PROTOTYPE, "utf8"), sandbox);
  return sandbox.module.exports;
}

describe.skipIf(!existsSync(PROTOTYPE))("parity with the moodboard A prototype", () => {
  const proto = loadPrototype();
  const drawn = (markup: string) => [...markup.matchAll(/ d="([^"]*)"/g)].map((m) => m[1]!);

  it("generates the same team from the same seed", () => {
    for (const seed of ["team-001", "team-002", "team-042"]) {
      const theirs = proto.team(seed);
      const ours = generatePolvoTeam(seed);
      expect(ours).toHaveLength(theirs.length);
      ours.forEach((spec, i) => {
        const other = theirs[i]!;
        for (const key of ["seed", "name", "role", "title", "job", "head", "accessory"] as const)
          expect(spec[key], `${seed} ${i} ${key}`).toBe(other[key]);
        for (const key of ["gapK", "eyeYK", "mouthK", "spread", "curlK", "phase"] as const)
          expect(spec[key], `${seed} ${i} ${key}`).toBe(other[key]);
        if (i > 0) expect(spec.color).toBe(other.colorId);
      });
    }
  });

  it("uses the prototype's palette", () => {
    const tokens = readFileSync(join(HERE, "../src/theme/tokens.css"), "utf8");
    for (const { id, hex } of proto.COLORS) expect(tokens).toContain(`--polvo-char-${id}: ${hex};`);
    expect([...POLVO_TEAM_COLORS]).toEqual(proto.COLORS.map((c) => c.id));
  });

  it("draws the same paths for every character, size and state", () => {
    const theirs = proto.team("team-001");
    const ours = generatePolvoTeam("team-001");
    for (let i = 0; i < ours.length; i++) {
      for (const tier of TIERS) {
        for (const expression of EXPRESSIONS) {
          for (const quiet of [false, true]) {
            const expected = drawn(
              proto.inner(theirs[i]!, { detail: tier, expr: expression, quiet }),
            );
            const got = paths(polvoStillFrame(ours[i]!, tier, expression, { quiet })).filter(
              (d) => d !== "",
            );
            /* the working eyes are ours: the prototype's short flat line read as asleep at the
               desk, so they are open dots now. Everything else in that state is still the same. */
            if (expression === "working") {
              const frame = polvoStillFrame(ours[i]!, tier, expression, { quiet });
              const eyes = [got.indexOf(frame.eyes[0].d), got.lastIndexOf(frame.eyes[1].d)];
              expect(expected).toHaveLength(got.length);
              for (const at of eyes) expected[at] = got[at]!;
            }
            expect(got, `${ours[i]!.name} ${tier} ${expression} quiet=${quiet}`).toEqual(expected);
          }
        }
      }
    }
  });

  it("draws the same open mouth and the same icon", () => {
    const talk = drawn(proto.inner(proto.POLVO, { detail: "full", expr: "talking", talk: 0.7 }));
    expect(
      paths(polvoStillFrame(normalizePolvoSpec(), "full", "talking", { talk: 0.7 })).filter(
        (d) => d !== "",
      ),
    ).toEqual(talk);
    const icon = drawn(
      proto.inner(proto.POLVO, { detail: "tiny", expr: "idle", mouth: false, glyph: false }),
    );
    expect(
      paths(
        polvoStillFrame(normalizePolvoSpec(), "tiny", "idle", { mouth: false, glyph: false }),
      ).filter((d) => d !== ""),
    ).toEqual(icon);
  });
});
