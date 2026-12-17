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
const CODE_TOKENS = ["comment", "keyword", "string", "number", "fn", "attr", "variable"] as const;
const STATES = [
  ["rest", undefined],
  ["hover", "hover-overlay"],
  ["active", "active-overlay"],
] as const;

/**
 * Every ink holds AA (4.5) on every paper tone at rest and under the pointer too: a hovered or
 * pressed row darkens the paper, and the quiet inks (muted, subtle, danger) are dark enough to
 * stay readable there. No floors under 4.5 for text.
 */
const UNDER_POINTER: Record<string, number> = {};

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
    const min = (fg: string) => (state === "rest" ? 4.5 : (UNDER_POINTER[fg] ?? 4.5));
    // reading and meaning-bearing text on every paper tone, resting and under the pointer
    for (const bg of SURFACES) for (const fg of TEXT) add(fg, bg, min(fg), overlay, state);
    // selected rows, chips and badges: text on the selected fill, also while hovered/pressed
    for (const fg of ["text", "text-muted", "accent"])
      add(fg, "accent-subtle", min(fg), overlay, state);
  }
  // Filled buttons: hover and pressed are fills of their own (an ink tint over ink would not
  // show), so the words are checked on each of the three fills.
  for (const [on, fill] of [
    ["on-solid", "solid"],
    ["on-sky", "sky"],
    ["on-flame", "flame"],
  ] as const) {
    for (const step of ["", "-hover", "-active"]) add(on, `${fill}${step}`, 4.5);
  }
  add("on-lime", "lime", 4.5);
  add("on-lime", "lime-hover", 4.5);
  add("accent-contrast", "accent", 4.5);
  add("danger-contrast", "danger", 4.5);
  // sky and lime never carry words as fills on paper: their text shades do
  for (const bg of ["bg", "surface", "surface-2", "sky-tint"]) add("sky-text", bg, 4.5);
  for (const bg of ["bg", "surface", "surface-2", "lime-tint"]) add("lime-text", bg, 4.5);
  // the rim that holds a lime fill on paper is a boundary; flame is a mark of meaning
  add("lime-line", "lime", 1.3);
  // (on the page and on a surface; on the sunken tone a failure is said in `danger` words)
  for (const bg of ["bg", "surface"]) add("flame", bg, 3);
  // status badges and banners: tone on its own tint, and ink on the tint
  for (const tone of ["success", "warning", "danger"]) {
    add(tone, `${tone}-subtle`, 4.5);
    add("text", `${tone}-subtle`, 4.5);
  }
  // a diff's counts are small words on the page (the chat's status line) and on a surface (the
  // Changes sheet's rows), both of which can be hovered and pressed
  for (const [state, overlay] of STATES) {
    for (const fg of ["diff-add", "diff-del"]) {
      for (const bg of ["bg", "surface"]) add(fg, bg, 4.5, overlay, state);
    }
  }
  // a diff's lines: ink words on each tint; the sign in its colour is a glyph (3:1), and every
  // line also says "Added" or "Removed" to a screen reader
  for (const [sign, tint] of [
    ["diff-add", "diff-add-bg"],
    ["diff-del", "diff-del-bg"],
  ] as const) {
    add("text", tint, 4.5);
    add(sign, tint, 3);
  }
  // code blocks sit on surface-2
  for (const s of ["comment", "keyword", "string", "number", "title", "attr", "variable"]) {
    add(`syntax-${s}`, "surface-2", 4.5);
  }
  // code in a diff and in fenced code: every colour holds 5.2:1 on the sunken tone and on both
  // line tints, so a keyword on an added line reads as well as on a kept one
  for (const s of CODE_TOKENS) {
    for (const bg of ["surface-2", "diff-add-bg", "diff-del-bg"]) add(`code-${s}`, bg, 5.2);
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
  // the pressed ghost button: text on the border tone
  add("text", "border", 4.5);
  // the map's attribution over a white and a mid-grey tile, and the lightbox over white
  const push = (label: string, fg: Rgb, bg: Rgb, min: number) =>
    out.push({ label, ratio: contrast(fg, bg), min });
  for (const tile of [[255, 255, 255], [128, 128, 128]] as Rgb[]) {
    const bg = over(resolve(vars, "--polvo-map-attribution-bg"), tile);
    for (const fg of ["text-muted", "sky-text"]) {
      push(`${fg} on map-attribution-bg over ${tile[0]}`, color(fg), bg, 4.5);
    }
  }
  push(
    "site-lightbox-fg on site-lightbox-bg over white",
    color("site-lightbox-fg"),
    over(resolve(vars, "--polvo-site-lightbox-bg"), [255, 255, 255]),
    4.5,
  );
  // a modal stands off the scrimmed page: its surface in light, its hairline in dark
  push(
    dark ? "border-strong on overlay-scrim over bg" : "surface on overlay-scrim over bg",
    color(dark ? "border-strong" : "surface"),
    over(resolve(vars, "--polvo-overlay-scrim"), color("bg")),
    3,
  );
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

  it("uses direction A's exact palette", () => {
    const light = themeVars(false);
    const dark = themeVars(true);
    expect(resolve(light, "--polvo-bg")).toBe("#f6f7f5");
    expect(resolve(light, "--polvo-text")).toBe("#141615");
    expect(resolve(light, "--polvo-sky")).toBe("#48cae4");
    expect(resolve(light, "--polvo-lime")).toBe("#d9ed92");
    expect(resolve(light, "--polvo-flame")).toBe("#eb5e28");
    // dark swaps paper and ink; sky, lime and flame are the same fills in both
    expect(resolve(dark, "--polvo-bg")).toBe("#101110");
    expect(resolve(dark, "--polvo-text")).toBe("#f4f5f3");
    for (const fill of ["sky", "lime", "flame"]) {
      expect(resolve(dark, `--polvo-${fill}`)).toBe(resolve(light, `--polvo-${fill}`));
    }
  });

  it("defines the code and severity colours in both themes", () => {
    for (const dark of [false, true]) {
      const vars = themeVars(dark);
      for (const s of CODE_TOKENS) expect(resolve(vars, `--polvo-code-${s}`)).toMatch(/^#/);
      // attr and variable reuse keyword and number, so a theme sets five colours, not seven
      expect(resolve(vars, "--polvo-code-attr")).toBe(resolve(vars, "--polvo-code-keyword"));
      expect(resolve(vars, "--polvo-code-variable")).toBe(resolve(vars, "--polvo-code-number"));
      // a finding's dot: needs a person is lime (your turn), held by lime's rim
      expect(resolve(vars, "--polvo-sev-minor")).toMatch(/^#/);
      expect(resolve(vars, "--polvo-sev-major")).toBe(resolve(vars, "--polvo-flame"));
      expect(resolve(vars, "--polvo-sev-human")).toBe(resolve(vars, "--polvo-lime"));
      expect(resolve(vars, "--polvo-sev-human-rim")).toBe(resolve(vars, "--polvo-lime-line"));
    }
  });

  it("gives each colour its one job", () => {
    for (const dark of [false, true]) {
      const vars = themeVars(dark);
      // consent is ink: the primary action is the solid, never sky
      expect(resolve(vars, "--polvo-accent")).toBe(resolve(vars, "--polvo-solid"));
      expect(resolve(vars, "--polvo-accent")).toBe(resolve(vars, "--polvo-text"));
      // sky is conversation and work in motion: the selected fill is its tint
      expect(resolve(vars, "--polvo-selected-bg")).toBe(resolve(vars, "--polvo-sky-tint"));
      // lime is "your turn"
      expect(resolve(vars, "--polvo-warning")).toBe(resolve(vars, "--polvo-lime-text"));
      expect(resolve(vars, "--polvo-warning-subtle")).toBe(resolve(vars, "--polvo-lime-tint"));
    }
  });

  it("orders the paper tones in each theme", () => {
    const lum = (dark: boolean, name: string) =>
      luminance(hex(resolve(themeVars(dark), `--polvo-${name}`)));
    // light: a surface lifts off the page, the sunken tone sits under it
    expect(lum(false, "surface"), "surface lifts").toBeGreaterThan(lum(false, "bg"));
    expect(lum(false, "surface-2"), "surface-2 sinks").toBeLessThan(lum(false, "bg"));
    // dark: surface-2 is set apart above surface, which sits above the page
    expect(lum(true, "surface-2")).toBeGreaterThan(lum(true, "surface"));
    expect(lum(true, "surface")).toBeGreaterThan(lum(true, "bg"));
  });

  it("is flat: every elevation is a hairline, not a shadow", () => {
    const vars = themeVars(false);
    for (const level of ["1", "2", "3"]) {
      expect(vars.get(`--polvo-elevation-${level}`)).toMatch(/^0 0 0 1px var\(--polvo-border/);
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
