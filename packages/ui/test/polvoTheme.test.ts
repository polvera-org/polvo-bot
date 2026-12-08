/*
 * The Polvo character engine (@polvo/character) against what this kit owns: the colours it names
 * live in theme/tokens.css, in the moodboard A prototype's palette.
 * The engine's own tests are in packages/character/test.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

import { POLVO_TEAM_COLORS, SILHOUETTE_COLORS } from "../src/index.js";

const HERE = dirname(fileURLToPath(import.meta.url));

describe("character colours (theme/tokens.css)", () => {
  const tokens = readFileSync(join(HERE, "../src/theme/tokens.css"), "utf8");
  const token = (name: string): string => {
    const m = new RegExp(`--polvo-char-${name}:\\s*(#[0-9a-f]{6});`, "i").exec(tokens);
    if (!m) throw new Error(`--polvo-char-${name} is not a hex colour in tokens.css`);
    return m[1]!;
  };
  /* the light page and the dark page (tokens.css: --polvo-bg in each theme) */
  const PAPER = "#f1faee";
  const INK_PAGE = "#252422";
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

  it("has a token for every silhouette body: ink eyes at 6:1, and it stands off light and dark pages", () => {
    const ink = token("ink");
    for (const id of SILHOUETTE_COLORS) {
      const body = token(`sil-${id}`);
      expect(contrast(ink, body), id).toBeGreaterThanOrEqual(6);
      expect(contrast(PAPER, body), `${id} on paper`).toBeGreaterThanOrEqual(1.8);
      expect(contrast(INK_PAGE, body), `${id} on the dark page`).toBeGreaterThanOrEqual(5);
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
 * The engine started as a port of the moodboard prototype. The bodies and faces have moved on from
 * it (procedural blobs, nubs, per-seed faces), so only the palette is still held to it.
 */
const PROTOTYPE = join(HERE, "../../../docs/design/moodboard-a/polvo-engine.js");

interface Prototype {
  COLORS: { id: string; hex: string }[];
}

/* The prototype is a classic script (it also fills `module.exports`); this repo is ES modules. */
function loadPrototype(): Prototype {
  const sandbox = { module: { exports: {} as Prototype } };
  runInNewContext(readFileSync(PROTOTYPE, "utf8"), sandbox);
  return sandbox.module.exports;
}

describe.skipIf(!existsSync(PROTOTYPE))("parity with the moodboard A prototype", () => {
  const proto = loadPrototype();

  it("uses the prototype's palette", () => {
    const tokens = readFileSync(join(HERE, "../src/theme/tokens.css"), "utf8");
    for (const { id, hex } of proto.COLORS) expect(tokens).toContain(`--polvo-char-${id}: ${hex};`);
    expect([...POLVO_TEAM_COLORS]).toEqual(proto.COLORS.map((c) => c.id));
  });
});
