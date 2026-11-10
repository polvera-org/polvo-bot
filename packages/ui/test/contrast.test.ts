import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Numeric WCAG contrast for the polvera theme, both modes, read straight from tokens.css.
 * Covers resting text, text over the hover/active overlays, and text on the selected fill
 * while hovered or pressed (the "hover silently beats active" class of bug shows up here as a
 * pair that drops under AA). Run with POLVO_CONTRAST_REPORT=1 to print every ratio.
 */
const TOKENS = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../src/theme/tokens.css"),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//g, "");

type Rgb = [number, number, number];
type Vars = Map<string, string>;

function declarations(body: string): Vars {
  const vars: Vars = new Map();
  for (const d of body.split(";")) {
    const i = d.indexOf(":");
    if (i > 0)
      vars.set(
        d.slice(0, i).trim(),
        d
          .slice(i + 1)
          .trim()
          .replace(/\s+/g, " "),
      );
  }
  return vars;
}

/** Every innermost `selector { ... }` rule, in source order. */
function rules(): Array<{ selector: string; vars: Vars }> {
  return [...TOKENS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selector: m[1]!.trim(),
    vars: declarations(m[2]!),
  }));
}

const RULES = rules();
const MEDIA_DARK = RULES.find((r) => r.selector.endsWith(':root:not([data-theme="light"])'));
const FORCED_DARK = RULES.find((r) => r.selector === ':root[data-theme="dark"]');

function themeVars(dark: boolean): Vars {
  const vars: Vars = new Map();
  for (const r of RULES) {
    if (r.selector === ":root" || (dark && r === FORCED_DARK)) {
      for (const [k, v] of r.vars) if (k.startsWith("--")) vars.set(k, v);
    }
  }
  return vars;
}

function resolve(vars: Vars, name: string, depth = 0): string {
  const value = vars.get(name);
  if (value === undefined || depth > 10) throw new Error(`unresolved ${name}`);
  const ref = /^var\((--[\w-]+)\)$/.exec(value);
  return ref ? resolve(vars, ref[1]!, depth + 1) : value;
}

function hex(value: string): Rgb {
  const m = /^#([0-9a-f]{6})$/i.exec(value);
  if (!m) throw new Error(`expected 6-digit hex, got ${value}`);
  return [0, 2, 4].map((i) => parseInt(m[1]!.slice(i, i + 2), 16)) as Rgb;
}

/** `rgb(r g b / a)` overlay composited over an opaque colour. */
function over(overlay: string, base: Rgb): Rgb {
  const m = /^rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)$/.exec(overlay);
  if (!m) throw new Error(`expected rgb(r g b / a), got ${overlay}`);
  const a = Number(m[4]);
  const fg = [Number(m[1]), Number(m[2]), Number(m[3])] as Rgb;
  return base.map((c, i) => fg[i]! * a + c * (1 - a)) as Rgb;
}

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const SURFACES = ["bg", "surface", "surface-2", "raised", "sidebar-bg"] as const;
const TEXT = ["text", "text-muted", "text-subtle", "accent", "danger", "success", "warning"];
const STATES = [
  ["rest", undefined],
  ["hover", "hover-overlay"],
  ["active", "active-overlay"],
] as const;

interface Pair {
  label: string;
  ratio: number;
  min: number;
}

function pairs(dark: boolean): Pair[] {
  const vars = themeVars(dark);
  const color = (name: string) => hex(resolve(vars, `--polvo-${name}`));
  const fill = (name: string, overlay?: string) =>
    overlay ? over(resolve(vars, `--polvo-${overlay}`), color(name)) : color(name);
  const out: Pair[] = [];
  const add = (fg: string, bg: string, min: number, overlay?: string, state = "rest") =>
    out.push({
      label: `${fg} on ${bg}${overlay ? ` (${state})` : ""}`,
      ratio: contrast(color(fg), fill(bg, overlay)),
      min,
    });

  for (const [state, overlay] of STATES) {
    // reading and meaning-bearing text on every paper tone, resting and under the pointer
    for (const bg of SURFACES) for (const fg of TEXT) add(fg, bg, 4.5, overlay, state);
    // selected rows, chips and badges: text on the selected fill, also while hovered/pressed
    for (const fg of ["text", "text-muted", "accent"])
      add(fg, "accent-subtle", 4.5, overlay, state);
    // solid buttons
    add("accent-contrast", "accent", 4.5, overlay, state);
    add("danger-contrast", "danger", 4.5, overlay, state);
  }
  // status badges and banners: tone on its own tint, and ink on the tint
  for (const tone of ["success", "warning", "danger"]) {
    add(tone, `${tone}-subtle`, 4.5);
    add("text", `${tone}-subtle`, 4.5);
  }
  // code blocks sit on surface-2
  for (const s of ["comment", "keyword", "string", "number", "title", "attr", "variable"]) {
    add(`syntax-${s}`, "surface-2", 4.5);
  }
  // functional boundaries and focus: 3:1 against what they sit on
  for (const bg of ["bg", "surface-2", "raised"]) {
    add("border-strong", bg, 3);
    add("focus-ring", bg, 3);
  }
  // chat bubbles: message text, meta and links on each bubble, resting and under the pointer
  for (const who of ["own", "agent"]) {
    for (const [state, overlay] of STATES) {
      add(`bubble-${who}-fg`, `bubble-${who}-bg`, 4.5, overlay, state);
      add(`bubble-${who}-muted`, `bubble-${who}-bg`, 4.5, overlay, state);
    }
  }
  add("bubble-own-link", "bubble-own-bg", 4.5);
  add("accent", "bubble-agent-bg", 4.5);
  // presence marks are meaning-bearing graphics: 3:1 on every tone an avatar sits on
  for (const p of ["working", "waiting", "idle", "error"]) {
    for (const bg of ["bg", "surface", "surface-2", "raised", "accent-subtle"]) {
      add(`presence-${p}`, bg, 3);
    }
  }
  // crayon is for large handwritten notes only: the large-text threshold applies
  add("crayon", "bg", 3);
  add("crayon", "surface-2", 3);
  return out;
}

describe("polvera theme contrast", () => {
  for (const dark of [false, true]) {
    const mode = dark ? "dark" : "light";

    it(`meets WCAG AA for text and 3:1 for boundaries in ${mode}`, () => {
      const all = pairs(dark);
      if (process.env.POLVO_CONTRAST_REPORT) {
        console.log(
          [
            `--- ${mode}`,
            ...all.map((p) => `${p.ratio.toFixed(2).padStart(6)}  (min ${p.min})  ${p.label}`),
          ].join("\n"),
        );
      }
      const failures = all.filter((p) => p.ratio < p.min);
      expect(failures.map((p) => `${p.label}: ${p.ratio.toFixed(2)} < ${p.min}`)).toEqual([]);
    });

    it(`keeps selected distinguishable from hover and active in ${mode}`, () => {
      const vars = themeVars(dark);
      const color = (name: string) => hex(resolve(vars, `--polvo-${name}`));
      const selected = color("selected-bg");
      for (const bg of SURFACES) {
        for (const overlay of ["hover-overlay", "active-overlay"]) {
          const hovered = over(resolve(vars, `--polvo-${overlay}`), color(bg));
          // not the same fill: a hovered row must never read as the selected one
          const distance = Math.hypot(...selected.map((c, i) => c - hovered[i]!));
          expect(distance, `selected vs ${bg} + ${overlay}`).toBeGreaterThan(8);
        }
      }
    });
  }

  it("uses the exact brand palette", () => {
    const light = themeVars(false);
    const dark = themeVars(true);
    expect(resolve(light, "--polvo-bg")).toBe("#f5ebd3");
    expect(resolve(light, "--polvo-surface-2")).toBe("#ebdfc2");
    expect(resolve(light, "--polvo-text")).toBe("#0b1c3d");
    expect(resolve(light, "--polvo-accent")).toBe("#0b4a9e");
    expect(resolve(light, "--polvo-crayon")).toBe("#d6402f");
    expect(resolve(dark, "--polvo-text")).toBe("#f5ebd3");
  });

  it("puts dark on a neutral near-black page, with blue arriving in the layers above it", () => {
    const dark = themeVars(true);
    const rgb = (name: string) => hex(resolve(dark, `--polvo-${name}`));
    const [r, g, b] = rgb("bg");
    // near-black and neutral: dark, and no channel more than a whisper off the others
    expect(luminance([r, g, b])).toBeLessThan(0.012);
    expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThanOrEqual(6);
    // the ladder rises in blue: each step's blue lead over red grows
    const blueLead = (name: string) => {
      const [cr, , cb] = rgb(name);
      return cb - cr;
    };
    const ladder = ["bg", "surface", "raised", "accent-subtle", "bubble-own-bg"];
    for (let i = 1; i < ladder.length; i++) {
      expect(blueLead(ladder[i]!), `${ladder[i]} bluer than ${ladder[i - 1]}`).toBeGreaterThan(
        blueLead(ladder[i - 1]!),
      );
    }
  });

  it("keeps the two dark blocks identical", () => {
    expect(MEDIA_DARK).toBeDefined();
    expect(FORCED_DARK).toBeDefined();
    expect([...MEDIA_DARK!.vars]).toEqual([...FORCED_DARK!.vars]);
  });

  it("keeps elevation soft and low", () => {
    for (const r of RULES) {
      for (const [name, value] of r.vars) {
        if (!name.startsWith("--polvo-elevation-") || value === "none") continue;
        for (const layer of value.split(/,(?![^(]*\))/)) {
          const lengths = /^(?:inset )?(-?[\d.]+)(?:px)? (-?[\d.]+)(?:px)? ([\d.]+)(?:px)?/.exec(
            layer.trim(),
          );
          if (!lengths) continue; // a var() reference to another elevation part
          const [, x, y, blur] = lengths.map(Number);
          expect(x, `${name} x offset`).toBe(0);
          expect(y, `${name} y offset`).toBeLessThanOrEqual(16);
          expect(blur, `${name} blur`).toBeLessThanOrEqual(32);
        }
      }
      // shadow colours stay translucent: a lift, never a heavy drop
      for (const [name, value] of r.vars) {
        if (!name.startsWith("--polvo-shadow-color")) continue;
        const alpha = Number(/\/ ([\d.]+)\)$/.exec(value)?.[1]);
        expect(alpha, name).toBeLessThanOrEqual(0.5);
      }
    }
  });
});
