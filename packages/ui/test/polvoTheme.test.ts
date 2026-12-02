/*
 * The Polvo character engine (@polvo/character) against what this kit owns: the colours it names
 * live in theme/tokens.css, and the port must keep drawing what the moodboard A prototype draws.
 * The engine's own tests are in packages/character/test.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

import {
  POLVO_EXPRESSIONS,
  POLVO_TEAM_COLORS,
  POLVO_TIERS,
  generatePolvoTeam,
  normalizePolvoSpec,
  polvoStillFrame,
  type PolvoExpression,
  type PolvoFrame,
  type PolvoTier,
} from "../src/index.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const TIERS = Object.keys(POLVO_TIERS) as PolvoTier[];
const EXPRESSIONS = Object.keys(POLVO_EXPRESSIONS) as PolvoExpression[];
/* `listening` is ours, added for voice calls: the prototype has no such state to compare with */
const PROTOTYPE_EXPRESSIONS = EXPRESSIONS.filter((e) => e !== "listening");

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

  it("keeps raw colours out of the kit's character components", () => {
    for (const file of ["PolvoCharacter.tsx", "PolvoLogo.tsx"]) {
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
        for (const expression of PROTOTYPE_EXPRESSIONS) {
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
