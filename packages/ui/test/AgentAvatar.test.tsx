import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRef } from "react";
import { describe, expect, it } from "vitest";

import {
  AGENT_AVATAR_PALETTE_COUNT,
  AgentAvatar,
  agentAvatarDetail,
  agentAvatarTraits,
} from "../src/index.js";
import {
  AGENT_AVATAR_TIERS,
  AGENT_AVATAR_VIEWBOX,
  faceBudget,
  octopusGeometry,
  type AgentAvatarDetail,
  type FacePart,
  type OctopusGeometry,
} from "../src/components/AgentAvatar/geometry.js";
import {
  AGENT_AVATAR_ARMS,
  AGENT_AVATAR_BODIES,
  AGENT_AVATAR_EYES,
  AGENT_AVATAR_EYE_SHAPES,
  AGENT_AVATAR_MARKINGS,
  AGENT_AVATAR_MOODS,
  AGENT_AVATAR_MOUTHS,
  AGENT_AVATAR_MOUTH_SHAPES,
  AGENT_AVATAR_STATES,
  agentAvatarFace,
  type AgentAvatarFace,
  type AgentAvatarTraits,
} from "../src/components/AgentAvatar/traits.js";

const here = dirname(fileURLToPath(import.meta.url));
const seeds = Array.from({ length: 200 }, (_, i) => `agent-${i}`);
const DETAILS: readonly AgentAvatarDetail[] = ["tiny", "small", "full"];
/** The chat list and bubble sizes the avatar is designed for. */
const PRIMARY_PX = [24, 32, 40, 48] as const;

/* ---- a coarse rasteriser: which pixels of a px×px grid the face ink covers ---- */

function covers(p: FacePart, x: number, y: number): boolean {
  if (p.kind === "ellipse") return ((x - p.cx) / p.rx) ** 2 + ((y - p.cy) / p.ry) ** 2 <= 1;
  const pts = p.points;
  if (p.kind === "stroke") {
    for (let i = 1; i < pts.length; i += 1) {
      const [ax, ay] = pts[i - 1]!;
      const [bx, by] = pts[i]!;
      const dx = bx - ax;
      const dy = by - ay;
      const t = Math.max(
        0,
        Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)),
      );
      if ((ax + t * dx - x) ** 2 + (ay + t * dy - y) ** 2 <= (p.width / 2) ** 2) return true;
    }
    return false;
  }
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i, i += 1) {
    const [xi, yi] = pts[i]!;
    const [xj, yj] = pts[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** A pixel is ink when at least half of its 4×4 samples are, like antialiasing rounded off. */
function rasterise(parts: readonly FacePart[], g: OctopusGeometry, px: number): boolean[] {
  const { x, y, size } = g.viewBox;
  const S = 4;
  const cells: boolean[] = [];
  for (let row = 0; row < px; row += 1) {
    for (let col = 0; col < px; col += 1) {
      let hits = 0;
      for (let i = 0; i < S; i += 1) {
        for (let j = 0; j < S; j += 1) {
          const ux = x + ((col + (i + 0.5) / S) / px) * size;
          const uy = y + ((row + (j + 0.5) / S) / px) * size;
          if (parts.some((p) => covers(p, ux, uy))) hits += 1;
        }
      }
      cells.push(hits >= (S * S) / 2);
    }
  }
  return cells;
}

const differing = (a: readonly boolean[], b: readonly boolean[]) =>
  a.reduce((n, v, i) => n + (v !== b[i] ? 1 : 0), 0);

const faceParts = (g: OctopusGeometry) => [...g.eyes.flatMap((e) => e.parts), g.mouth.part];

/** Pixels two expressions must differ in at 24px to count as told apart. */
const MIN_DIFF_PX = 6;

/** One seed per body and eye spacing, so the narrowest and widest faces are both covered. */
function faceSamples(): AgentAvatarTraits[] {
  const base = agentAvatarTraits("sample");
  return AGENT_AVATAR_BODIES.flatMap((body) =>
    ([0, 1, 2] as const).map((eyeGap) => ({ ...base, body, eyeGap })),
  );
}

describe("agentAvatarTraits", () => {
  it("is deterministic", () => {
    for (const seed of ["Polvo", "Finance Bot", "Reviewer"]) {
      expect(agentAvatarTraits(seed)).toEqual(agentAvatarTraits(seed));
    }
  });

  it("keeps the character of seeds from before the expression set was reduced", () => {
    // values from the previous trait model: palette, body and marking are untouched;
    // tall eyes became a wink, the cat mouth a smile, the waving arm a splay
    const { wobble: _w, phase: _p, ...planner } = agentAvatarTraits("Planner");
    expect(planner).toEqual({
      seed: "Planner",
      palette: 8,
      body: "wide",
      eyes: "wink",
      eyeGap: 1,
      mouth: "smile",
      arms: "sprawl",
      curl: 0,
      marking: "spot",
      side: "right",
    });
    expect(agentAvatarTraits("Builder")).toMatchObject({
      palette: 6,
      body: "round",
      eyes: "round",
      mouth: "grin",
      marking: "blaze",
    });
  });

  it("covers every option across seeds", () => {
    const all = seeds.map(agentAvatarTraits);
    const distinct = (pick: (t: (typeof all)[number]) => unknown) => new Set(all.map(pick)).size;
    expect(distinct((t) => t.palette)).toBe(AGENT_AVATAR_PALETTE_COUNT);
    expect(distinct((t) => t.body)).toBe(AGENT_AVATAR_BODIES.length);
    expect(distinct((t) => t.eyes)).toBe(AGENT_AVATAR_EYES.length);
    expect(distinct((t) => t.mouth)).toBe(AGENT_AVATAR_MOUTHS.length);
    expect(distinct((t) => t.arms)).toBe(AGENT_AVATAR_ARMS.length);
    expect(distinct((t) => t.marking)).toBe(AGENT_AVATAR_MARKINGS.length);
    expect(distinct((t) => t.eyeGap)).toBe(3);
    expect(distinct((t) => t.curl)).toBe(3);
  });

  it("keeps 30 agents apart on the cues that survive at small sizes", () => {
    // colour, silhouette, eyes and marking are what read at 28–40px
    const looks = seeds
      .slice(0, 30)
      .map(agentAvatarTraits)
      .map((t) => `${t.palette}|${t.body}|${t.eyes}|${t.marking}|${t.arms}`);
    expect(new Set(looks).size).toBe(30);
  });

  it("keeps values in range", () => {
    for (const t of seeds.map(agentAvatarTraits)) {
      expect(t.palette).toBeGreaterThanOrEqual(1);
      expect(t.palette).toBeLessThanOrEqual(AGENT_AVATAR_PALETTE_COUNT);
      expect(t.phase).toBeGreaterThanOrEqual(0);
      expect(t.phase).toBeLessThan(1);
      for (const w of t.wobble) expect(Math.abs(w)).toBeLessThanOrEqual(1);
    }
  });

  it("has no hat or glasses trait: those belong to polvera", () => {
    const keys = Object.keys(agentAvatarTraits("Polvo")).join(" ");
    expect(keys).not.toMatch(/hat|glass/i);
  });

  it("falls back to a stable seed when empty", () => {
    expect(agentAvatarTraits("")).toEqual(agentAvatarTraits("   "));
    expect(agentAvatarTraits("").seed).not.toBe("");
  });
});

describe("agentAvatarFace", () => {
  const t = agentAvatarTraits("Planner");

  it("is the seeded face when idle, the mood's when given", () => {
    expect(agentAvatarFace(t)).toEqual({ eyes: t.eyes, mouth: t.mouth, pose: "rest" });
    expect(agentAvatarFace(t, "idle", "happy")).toEqual({
      eyes: "happy",
      mouth: "grin",
      pose: "rest",
    });
  });

  it("gives every state an eye shape no resting face uses, plus a pose, over any mood", () => {
    const resting = new Set<string>(AGENT_AVATAR_EYES);
    for (const state of AGENT_AVATAR_STATES.filter((s) => s !== "idle")) {
      for (const mood of [undefined, ...AGENT_AVATAR_MOODS]) {
        const face = agentAvatarFace(t, state, mood);
        expect(resting.has(face.eyes), `${state} ${mood}`).toBe(false);
      }
    }
    expect(agentAvatarFace(t, "waiting").pose).toBe("raise");
    expect(agentAvatarFace(t, "error").pose).toBe("tilt");
    expect(agentAvatarFace(t, "error").mouth).toBe("frown");
  });
});

describe("octopusGeometry", () => {
  it("picks the detail tier from pixel size", () => {
    expect(agentAvatarDetail(20)).toBe("tiny");
    expect(agentAvatarDetail(24)).toBe("tiny");
    expect(agentAvatarDetail(28)).toBe("tiny");
    expect(agentAvatarDetail(32)).toBe("small");
    expect(agentAvatarDetail(40)).toBe("small");
    expect(agentAvatarDetail(48)).toBe("small");
    expect(agentAvatarDetail(64)).toBe("full");
    expect(agentAvatarDetail(128)).toBe("full");
  });

  it("draws fewer arms where they would be noise: 4 front always, back 0 / 2 / 4", () => {
    const back: Record<AgentAvatarDetail, number> = { tiny: 0, small: 2, full: 4 };
    for (const seed of seeds) {
      const t = agentAvatarTraits(seed);
      for (const detail of DETAILS) {
        const g = octopusGeometry(t, detail);
        expect(g.frontArms).toHaveLength(4);
        expect(g.backArms).toHaveLength(back[detail]);
        expect(g.eyes).toHaveLength(2);
        expect(g.mouth).toBeTruthy();
      }
    }
  });

  it("drops markings at tiny and wherever they would crowd the face", () => {
    for (const seed of seeds) {
      const t = agentAvatarTraits(seed);
      expect(octopusGeometry(t, "tiny").marking).toBeNull();
      if (t.marking === "none") continue;
      for (const detail of ["small", "full"] as const) {
        const g = octopusGeometry(t, detail);
        if (!g.marking) continue;
        const px = AGENT_AVATAR_TIERS[detail].designPx;
        const b = faceBudget(g, px);
        expect(b.marking!.extent, seed).toBeGreaterThanOrEqual(3);
        expect(b.marking!.clear, seed).toBeGreaterThanOrEqual(1.5);
      }
    }
    // most markings survive at full detail
    const kept = seeds
      .map(agentAvatarTraits)
      .filter((t) => t.marking !== "none" && octopusGeometry(t, "full").marking).length;
    expect(kept).toBeGreaterThan(0);
  });

  it("back arms start inside the mantle and rest low, like legs", () => {
    for (const seed of seeds) {
      for (const detail of ["small", "full"] as const) {
        const g = octopusGeometry(agentAvatarTraits(seed), detail);
        const mantleBottom = Math.max(...g.mantleOutline.map((p) => p[1]));
        for (const arm of g.backArms) {
          expect(arm.root[1]).toBeLessThan(mantleBottom);
          const lowest = Math.max(...arm.outline.map((p) => p[1]));
          const highest = Math.min(...arm.outline.map((p) => p[1]));
          expect(lowest).toBeGreaterThan(mantleBottom + 8); // the tip reaches the floor
          expect(highest).toBeGreaterThan(arm.root[1] - 6); // never raised like a wing
        }
      }
    }
  });

  it("raises exactly one front arm when waiting, on the seeded side, and leans only on error", () => {
    for (const seed of seeds.slice(0, 40)) {
      const t = agentAvatarTraits(seed);
      for (const detail of DETAILS) {
        const idle = octopusGeometry(t, detail, agentAvatarFace(t));
        expect(idle.frontArms.filter((a) => a.raised)).toHaveLength(0);
        expect(idle.tilt).toBe(0);

        const waiting = octopusGeometry(t, detail, agentAvatarFace(t, "waiting"));
        const raised = waiting.frontArms.filter((a) => a.raised);
        expect(raised).toHaveLength(1);
        const arm = raised[0]!;
        expect(Math.sign(arm.root[0] - 50)).toBe(t.side === "left" ? -1 : 1);
        expect(Math.min(...arm.outline.map((p) => p[1]))).toBeLessThan(arm.root[1] - 8);
        expect(waiting.tilt).toBe(0);

        expect(octopusGeometry(t, detail, agentAvatarFace(t, "error")).tilt).not.toBe(0);
      }
    }
  });

  it("keeps every shape inside its viewBox, in every state", () => {
    for (const seed of seeds) {
      const t = agentAvatarTraits(seed);
      for (const detail of DETAILS) {
        for (const state of AGENT_AVATAR_STATES) {
          const g = octopusGeometry(t, detail, agentAvatarFace(t, state));
          const { x, y, size } = AGENT_AVATAR_VIEWBOX[detail];
          const points = [
            ...g.mantleOutline,
            ...[...g.backArms, ...g.frontArms].flatMap((a) => a.outline),
          ];
          const xs = points.map((p) => p[0]);
          const ys = points.map((p) => p[1]);
          const where = `${seed} ${detail} ${state}`;
          expect(Math.min(...xs), where).toBeGreaterThanOrEqual(x);
          expect(Math.max(...xs), where).toBeLessThanOrEqual(x + size);
          expect(Math.min(...ys), where).toBeGreaterThanOrEqual(y);
          expect(Math.max(...ys), where).toBeLessThanOrEqual(y + size);
        }
      }
    }
  });
});

describe("pixel budget at the chat sizes", () => {
  // every seed shape × every eye and mouth shape, at 24, 32, 40 and 48px (1x)
  const cases = seeds.slice(0, 40).map(agentAvatarTraits);

  it.each(PRIMARY_PX)("%ipx: lines ≥ 2px, shapes ≥ 3px, eyes apart and inside the body", (px) => {
    const detail = agentAvatarDetail(px);
    for (const t of cases) {
      for (const eyes of AGENT_AVATAR_EYE_SHAPES) {
        for (const mouth of AGENT_AVATAR_MOUTH_SHAPES) {
          const face: AgentAvatarFace = { eyes, mouth, pose: "rest" };
          const b = faceBudget(octopusGeometry(t, detail, face), px);
          const where = `${t.seed} ${eyes}/${mouth} @${px}`;
          for (const f of [...b.eyes, b.mouth]) {
            expect(f.thin, where).toBeGreaterThanOrEqual(1.95);
            expect(f.extent, where).toBeGreaterThanOrEqual(3);
          }
          expect(b.eyeGap, where).toBeGreaterThanOrEqual(1);
          expect(b.eyeToMouth, where).toBeGreaterThanOrEqual(0.95);
          expect(b.rim, where).toBeGreaterThanOrEqual(0.5);
        }
      }
    }
  });

  it("gives an open eye at least 4px and a mouth at least 6px across from 24px up", () => {
    for (const px of PRIMARY_PX) {
      const t = agentAvatarTraits("Planner");
      const g = octopusGeometry(t, agentAvatarDetail(px), {
        eyes: "round",
        mouth: "smile",
        pose: "rest",
      });
      const b = faceBudget(g, px);
      expect(b.eyes[0]!.thin).toBeGreaterThanOrEqual(4);
      expect(b.mouth.extent).toBeGreaterThanOrEqual(6);
    }
  });
});

describe("expressions stay apart at 24px (rasterised)", () => {
  const px = 24;
  const detail = agentAvatarDetail(px);

  it.each(faceSamples().map((t) => [`${t.body} gap ${t.eyeGap}`, t] as const))(
    "every pair of eye shapes and of mouth shapes differs (%s)",
    (_label, t) => {
      const eyes = AGENT_AVATAR_EYE_SHAPES.map((shape) => {
        const g = octopusGeometry(t, detail, { eyes: shape, mouth: "flat", pose: "rest" });
        return [
          shape,
          rasterise(
            g.eyes.flatMap((e) => e.parts),
            g,
            px,
          ),
        ] as const;
      });
      const mouths = AGENT_AVATAR_MOUTH_SHAPES.map((shape) => {
        const g = octopusGeometry(t, detail, { eyes: "round", mouth: shape, pose: "rest" });
        return [shape, rasterise([g.mouth.part], g, px)] as const;
      });
      for (const set of [eyes, mouths]) {
        for (let i = 0; i < set.length; i += 1) {
          for (let j = i + 1; j < set.length; j += 1) {
            const [a, ra] = set[i]!;
            const [b, rb] = set[j]!;
            expect(differing(ra, rb), `${a} vs ${b}`).toBeGreaterThanOrEqual(MIN_DIFF_PX);
          }
        }
      }
    },
  );

  it("every state face differs from every resting face of the same octopus", () => {
    for (const t of faceSamples()) {
      const resting = AGENT_AVATAR_EYES.flatMap((eyes) =>
        AGENT_AVATAR_MOUTHS.map((mouth) => {
          const g = octopusGeometry(t, detail, { eyes, mouth, pose: "rest" });
          return rasterise(faceParts(g), g, px);
        }),
      );
      for (const state of ["working", "waiting", "error"] as const) {
        for (const mood of AGENT_AVATAR_MOODS) {
          const g = octopusGeometry(t, detail, agentAvatarFace(t, state, mood));
          const r = rasterise(faceParts(g), g, px);
          for (const rest of resting) {
            expect(differing(r, rest), `${t.body} ${state} ${mood}`).toBeGreaterThanOrEqual(
              MIN_DIFF_PX,
            );
          }
        }
      }
    }
  });
});

describe("palette", () => {
  const css = readFileSync(join(here, "../src/theme/tokens.css"), "utf8").replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );
  /** The avatar tokens of each theme block, in source order: light, dark (media), dark (forced). */
  const blocks = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map((m) => ({
      selector: m[1]!.trim(),
      vars: new Map(
        [...m[2]!.matchAll(/(--polvo-[\w-]+)\s*:\s*([^;]+);/g)].map((d) => [d[1]!, d[2]!.trim()]),
      ),
    }))
    .filter((b) => [...b.vars.keys()].some((k) => k.startsWith("--polvo-avatar-")));

  const lum = (hex: string) => {
    const n = Number.parseInt(hex.slice(1), 16);
    return [n >> 16, (n >> 8) & 255, n & 255]
      .map((v) => v / 255)
      .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0);
  };
  const contrast = (a: string, b: string) => {
    const [x, y] = [lum(a), lum(b)];
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  };
  const avatar = (vars: Map<string, string>, n: number, role: string) => {
    const v = vars.get(`--polvo-avatar-${n}-${role}`);
    expect(v, `--polvo-avatar-${n}-${role}`).toMatch(/^#[0-9a-f]{6}$/i);
    return v!;
  };

  it("has the avatar block in light, dark (media) and dark (forced)", () => {
    expect(blocks.map((b) => b.selector)).toEqual([
      ":root",
      ':root:not([data-theme="light"])',
      ':root[data-theme="dark"]',
    ]);
  });

  it("keeps face ink at 4.5:1 or better on every body, in both themes", () => {
    for (const b of blocks) {
      for (let n = 1; n <= AGENT_AVATAR_PALETTE_COUNT; n += 1) {
        const ratio = contrast(avatar(b.vars, n, "face"), avatar(b.vars, n, "body"));
        expect(ratio, `${b.selector} palette ${n}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("keeps dark bodies at 3:1 on night blue and on a near-black neutral page", () => {
    // night is today's dark page; the dark theme is moving to a near-black grey
    for (const page of ["#0b1c3d", "#111111", "#161618", "#1c1c1f"]) {
      for (const b of blocks.slice(1)) {
        for (let n = 1; n <= AGENT_AVATAR_PALETTE_COUNT; n += 1) {
          const ratio = contrast(avatar(b.vars, n, "body"), page);
          expect(ratio, `${page} palette ${n}`).toBeGreaterThanOrEqual(3);
        }
      }
    }
  });

  it("keeps the forced dark avatar tokens identical to the media-query ones", () => {
    const [, media, forced] = blocks;
    const pick = (vars: Map<string, string>) =>
      [...vars].filter(([k]) => k.startsWith("--polvo-avatar-"));
    expect(pick(forced!.vars)).toEqual(pick(media!.vars));
  });

  it("uses no cobalt and no crayon as a body colour", () => {
    for (const b of blocks) {
      for (let n = 1; n <= AGENT_AVATAR_PALETTE_COUNT; n += 1) {
        expect(avatar(b.vars, n, "body").toLowerCase()).not.toMatch(/^#(0b4a9e|d6402f)$/);
      }
    }
  });
});

describe("AgentAvatar", () => {
  it("renders the same markup for the same seed", () => {
    const a = renderToStaticMarkup(<AgentAvatar seed="Builder" />);
    const b = renderToStaticMarkup(<AgentAvatar seed="Builder" />);
    expect(a).toBe(b);
    expect(a).not.toBe(renderToStaticMarkup(<AgentAvatar seed="Reviewer" />));
  });

  it("is flat solid ink in every state: no gradients, opacity, filters, patterns or raw colours", () => {
    for (const seed of seeds.slice(0, 30)) {
      for (const size of ["xs", "lg", "2xl"] as const) {
        for (const state of AGENT_AVATAR_STATES) {
          const html = renderToStaticMarkup(
            <AgentAvatar seed={seed} size={size} animated state={state} />,
          );
          expect(html).not.toMatch(/gradient|opacity|filter|pattern|<mask|<image|shadow/i);
          expect(html).not.toMatch(/#[0-9a-f]{3,8}\b/i);
          expect(html).not.toMatch(/rgb|hsl/i);
          const { palette } = agentAvatarTraits(seed);
          for (const role of ["body", "back", "mark", "face"]) {
            expect(html).toContain(`var(--polvo-avatar-${palette}-${role})`);
          }
        }
      }
    }
  });

  it("keeps motion in CSS, off under reduced motion, and never recolours a state", () => {
    const source = readFileSync(
      join(here, "../src/components/AgentAvatar/AgentAvatar.tsx"),
      "utf8",
    );
    expect(source).not.toMatch(/setTimeout|setInterval|requestAnimationFrame/);
    const stylesheet = readFileSync(
      join(here, "../src/components/AgentAvatar/AgentAvatar.css"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//g, "");
    expect(stylesheet).not.toMatch(/gradient|opacity|filter|shadow/i);
    const reduced = stylesheet.slice(stylesheet.indexOf("prefers-reduced-motion"));
    for (const state of ["animated", "working", "waiting", "error"]) {
      expect(reduced).toContain(`.polvo-agent-avatar--${state} *`);
    }
    // no state recolours the octopus: colour vars are only ever the seeded palette
    expect(stylesheet).not.toMatch(
      /--(working|waiting|error)[^{]*\{[^}]*(fill|stroke|color|--polvo-agent-avatar-(body|back|mark|face))/,
    );
  });

  it("draws back arms before the mantle and front arms after it", () => {
    const { container } = render(<AgentAvatar seed="Polvo" size="xl" />);
    const parts = [...container.querySelectorAll("path")].map((p) => p.getAttribute("class") ?? "");
    const mantle = parts.findIndex((c) => c.includes("__mantle"));
    const back = parts.map((c, i) => (c.includes("__back") ? i : -1)).filter((i) => i >= 0);
    const front = parts
      .map((c, i) => (c.includes("__arm") && c.includes("__body") ? i : -1))
      .filter((i) => i >= 0);
    expect(back).toHaveLength(4);
    expect(front).toHaveLength(4);
    expect(Math.max(...back)).toBeLessThan(mantle);
    expect(Math.min(...front)).toBeGreaterThan(mantle);
  });

  it("is still by default; animated and every state opt in", () => {
    const { container } = render(
      <>
        <AgentAvatar seed="a" />
        <AgentAvatar seed="b" animated />
        <AgentAvatar seed="c" state="working" />
        <AgentAvatar seed="d" state="waiting" />
        <AgentAvatar seed="e" state="error" />
      </>,
    );
    const [still, idle, busy, waiting, error] = container.querySelectorAll(".polvo-agent-avatar");
    expect(still).not.toHaveClass("polvo-agent-avatar--animated");
    expect(still).not.toHaveClass("polvo-agent-avatar--working");
    expect(still).toHaveAttribute("data-state", "idle");
    expect(idle).toHaveClass("polvo-agent-avatar--animated");
    expect(busy).toHaveClass("polvo-agent-avatar--working");
    expect(busy).toHaveAttribute("data-state", "working");
    expect(waiting).toHaveClass("polvo-agent-avatar--waiting");
    expect(error).toHaveClass("polvo-agent-avatar--error");
  });

  it("changes the face and pose with the state, not the colour", () => {
    const eyes = (el: Element) =>
      [...el.querySelectorAll("[data-eye]")].map((e) => e.getAttribute("data-eye"));
    const { container } = render(
      <>
        <AgentAvatar seed="Planner" size="md" />
        <AgentAvatar seed="Planner" size="md" state="working" />
        <AgentAvatar seed="Planner" size="md" state="waiting" />
        <AgentAvatar seed="Planner" size="md" state="error" />
      </>,
    );
    const [idle, working, waiting, error] = [
      ...container.querySelectorAll(".polvo-agent-avatar"),
    ] as HTMLElement[];
    expect(eyes(working!)).toEqual(["focus", "focus"]);
    expect(eyes(waiting!)).toEqual(["up", "up"]);
    expect(eyes(error!)).toEqual(["cross", "cross"]);
    expect(waiting!.querySelectorAll(".polvo-agent-avatar__arm--raised")).toHaveLength(1);
    expect(idle!.querySelectorAll(".polvo-agent-avatar__arm--raised")).toHaveLength(0);
    expect(error!.querySelector(".polvo-agent-avatar__pose")).toHaveAttribute(
      "transform",
      expect.stringMatching(/^rotate\(/),
    );
    expect(idle!.querySelector(".polvo-agent-avatar__pose")).not.toHaveAttribute("transform");
    for (const el of [working, waiting, error]) {
      expect(el!.style.getPropertyValue("--polvo-agent-avatar-body")).toBe(
        idle!.style.getPropertyValue("--polvo-agent-avatar-body"),
      );
    }
  });

  it("applies a mood while idle; a state overrides it", () => {
    const { container } = render(
      <>
        <AgentAvatar seed="Builder" mood="sleepy" />
        <AgentAvatar seed="Builder" mood="sleepy" state="error" />
      </>,
    );
    const [sleepy, error] = container.querySelectorAll(".polvo-agent-avatar");
    expect(sleepy).toHaveAttribute("data-mood", "sleepy");
    expect(sleepy!.querySelector("[data-eye]")).toHaveAttribute("data-eye", "sleepy");
    expect(error!.querySelector("[data-eye]")).toHaveAttribute("data-eye", "cross");
  });

  it("accepts a pixel size and picks the detail from it", () => {
    const { container } = render(
      <>
        <AgentAvatar seed="a" size={64} />
        <AgentAvatar seed="a" size="xs" />
        <AgentAvatar seed="a" size="xs" detail="full" />
        <AgentAvatar seed="a" size={48} />
      </>,
    );
    const [px, xs, forced, row] = container.querySelectorAll<HTMLElement>(".polvo-agent-avatar");
    expect(px!.style.width).toBe("64px");
    expect(px).toHaveAttribute("data-detail", "full");
    expect(xs).toHaveAttribute("data-detail", "tiny");
    expect(forced).toHaveAttribute("data-detail", "full");
    expect(row).toHaveAttribute("data-detail", "small");
  });

  it("is a named image with name, decorative without", () => {
    const { container } = render(
      <>
        <AgentAvatar seed="Polvo" name="Polvo" size="xl" />
        <AgentAvatar seed="Ana" />
      </>,
    );
    const img = screen.getByRole("img", { name: "Polvo" });
    expect(img).toHaveClass("polvo-agent-avatar", "polvo-agent-avatar--xl");
    expect(screen.getAllByRole("img")).toHaveLength(1);
    const decorative = container.querySelectorAll(".polvo-agent-avatar")[1];
    expect(decorative).toHaveAttribute("aria-hidden", "true");
    expect(decorative).toHaveClass("polvo-agent-avatar--md");
  });

  it("gives every marking its own clip id", () => {
    const seed = seeds.find((s) => octopusGeometry(agentAvatarTraits(s), "small").marking)!;
    const { container } = render(
      <>
        <AgentAvatar seed={seed} />
        <AgentAvatar seed={seed} />
      </>,
    );
    const ids = [...container.querySelectorAll("clipPath")].map((c) => c.id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) {
      expect(id).toMatch(/^[\w-]+$/);
      expect(container.querySelector(`[clip-path="url(#${id})"]`)).not.toBeNull();
    }
  });

  it("forwards ref and merges className", () => {
    const ref = createRef<HTMLSpanElement>();
    render(<AgentAvatar ref={ref} seed="Polvo" name="Polvo" className="extra" />);
    expect(ref.current).toBe(screen.getByRole("img", { name: "Polvo" }));
    expect(ref.current).toHaveClass("polvo-agent-avatar", "extra");
  });
});
