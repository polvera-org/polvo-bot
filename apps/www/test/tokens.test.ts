// @vitest-environment node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src", import.meta.url));
/* The landing has no tokens of its own: it reads the kit's, the same file the app reads. */
const TOKEN_FILE = fileURLToPath(
  new URL("../../../packages/ui/src/theme/tokens.css", import.meta.url),
);
const css = readFileSync(TOKEN_FILE, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** Every `--polvo-*` declaration of the first rule whose selector is exactly `selector`. */
function declarations(selector: string): Record<string, string> {
  const rule = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((m) => m[1]!.trim() === selector);
  expect(rule, selector).toBeDefined();
  const out: Record<string, string> = {};
  for (const [, name, value] of rule![2]!.matchAll(/--polvo-([a-z0-9-]+):\s*([^;]+);/g)) {
    out[name!] = value!.trim();
  }
  return out;
}

const LIGHT_VARS = declarations(":root");
const DARK_OVERRIDES = declarations(':root[data-theme="dark"]');
const DARK_VARS = { ...LIGHT_VARS, ...DARK_OVERRIDES };

/** A token's colour, following `var(--polvo-x)` aliases to the hex they end in. */
function color(vars: Record<string, string>, name: string, depth = 0): string {
  const value = vars[name];
  if (value === undefined || depth > 10) throw new Error(`unresolved --polvo-${name}`);
  const alias = /^var\(--polvo-([a-z0-9-]+)\)$/.exec(value);
  if (alias) return color(vars, alias[1]!, depth + 1);
  expect(value, `--polvo-${name}`).toMatch(/^#[0-9a-f]{6}$/);
  return value;
}

function luminance(hex: string): number {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/* [what it is, foreground, background, kind]. text needs 4.5:1, an edge needs 3:1. Every pair
   the page uses, with its hover and pressed fills, so a state can never lose its words. */
const PAIRS: ReadonlyArray<readonly [string, string, string, "text" | "ui"]> = [
  ["body text on the page", "text", "bg", "text"],
  ["body text on a card", "text", "surface", "text"],
  ["body text in your bubble", "text", "surface-2", "text"],
  ["second text on the page", "text-muted", "bg", "text"],
  ["second text on a card", "text-muted", "surface", "text"],
  ["second text on a hovered nav link or ghost button", "text-muted", "surface-2", "text"],
  ["text on a pressed ghost button", "text", "border", "text"],
  ["hint text on the page", "text-subtle", "bg", "text"],
  ["hint text on a card", "text-subtle", "surface", "text"],
  ["hint text on sunken", "text-subtle", "surface-2", "text"],
  ["working and link text on the page", "sky-text", "bg", "text"],
  ["link text on a card", "sky-text", "surface", "text"],
  ["needs-you text on the page", "lime-text", "bg", "text"],
  ["text on a selected row", "text", "sky-tint", "text"],
  ["failed text on the page", "danger", "bg", "text"],
  ["failed text on a card", "danger", "surface", "text"],
  ["sky button, rest", "on-sky", "sky", "text"],
  ["sky button, hover", "on-sky", "sky-hover", "text"],
  ["sky button, pressed", "on-sky", "sky-active", "text"],
  ["lime chip", "on-lime", "lime", "text"],
  ["lime chip, hover", "on-lime", "lime-hover", "text"],
  ["consent button, rest", "on-solid", "solid", "text"],
  ["consent button, hover", "on-solid", "solid-hover", "text"],
  ["consent button, pressed", "on-solid", "solid-active", "text"],
  ["failed fill", "on-flame", "flame", "text"],
  ["field and chip edge on the page", "border-strong", "bg", "ui"],
  ["field edge on a card", "border-strong", "surface", "ui"],
  ["switch that is on, against the page", "solid", "bg", "ui"],
];

/** The papers and inks that turn over in dark. Sky, lime and flame fills stay as they are. */
const TURNED_IN_DARK = [
  "bg",
  "surface",
  "surface-2",
  "border",
  "border-strong",
  "text",
  "text-muted",
  "text-subtle",
  "solid",
  "solid-hover",
  "solid-active",
  "on-solid",
  "sky-hover",
  "sky-active",
  "sky-tint",
  "sky-text",
  "lime-hover",
  "lime-tint",
  "lime-line",
  "lime-text",
  "danger",
  "danger-subtle",
];

describe("direction A tokens", () => {
  it("reads the kit's token file, the app's own", () => {
    expect(Object.keys(LIGHT_VARS).length).toBeGreaterThan(25);
    expect(Object.keys(DARK_OVERRIDES).length).toBeGreaterThan(15);
  });

  it("turns every paper and ink over in dark", () => {
    for (const name of TURNED_IN_DARK) {
      expect(DARK_OVERRIDES[name], `--polvo-${name} in dark`).toBeDefined();
      expect(color(DARK_VARS, name), `--polvo-${name}`).not.toBe(color(LIGHT_VARS, name));
    }
  });

  it("uses the owner's palette", () => {
    expect(color(LIGHT_VARS, "sky")).toBe("#48cae4");
    expect(color(LIGHT_VARS, "bg")).toBe("#f1faee");
    expect(color(LIGHT_VARS, "text")).toBe("#252422");
    expect(color(LIGHT_VARS, "lime")).toBe("#d9ed92");
    expect(color(DARK_VARS, "bg")).toBe("#252422");
    expect(color(DARK_VARS, "text")).toBe("#f1faee");
  });

  for (const [theme, vars] of [
    ["light", LIGHT_VARS],
    ["dark", DARK_VARS],
    ["homepage light", { ...LIGHT_VARS, ...declarations(":root.polvo-home") }],
    ["homepage dark", { ...DARK_VARS, ...declarations(':root.polvo-home[data-theme="dark"]') }],
  ] as const) {
    it.each(PAIRS)(`${theme}: %s holds its contrast`, (_what, fg, bg, kind) => {
      const ratio = contrast(color(vars, fg), color(vars, bg));
      expect(ratio).toBeGreaterThanOrEqual(kind === "ui" ? 3 : 4.5);
    });
  }

  it("never uses raw sky or lime as text on the page in light", () => {
    expect(contrast(color(LIGHT_VARS, "sky"), color(LIGHT_VARS, "bg"))).toBeLessThan(4.5);
    expect(contrast(color(LIGHT_VARS, "lime"), color(LIGHT_VARS, "bg"))).toBeLessThan(4.5);
  });

  it("keeps raw colours out of the landing's source: they live in the kit's token file", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(css|tsx?)$/.test(name)) files.push(path);
      }
    };
    walk(SRC);
    expect(files.length).toBeGreaterThan(6);
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      expect(text, file).not.toMatch(
        /#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\b|\b(?:rgb|rgba|hsl|hsla|oklch)\(/i,
      );
      // and no second set of tokens: the landing reads the kit's names
      expect(text, file).not.toMatch(/--a-[a-z]/);
    }
  });
});
