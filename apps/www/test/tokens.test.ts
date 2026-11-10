// @vitest-environment node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src", import.meta.url));
const TOKEN_FILE = join(SRC, "theme", "polvo-a.css");
const css = readFileSync(TOKEN_FILE, "utf8");

/** The `--a-*` colours declared in the first rule that starts with `selector {`. */
function palette(selector: string): Record<string, string> {
  const at = css.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThan(-1);
  const block = css.slice(at, css.indexOf("}", at));
  const out: Record<string, string> = {};
  for (const [, name, value] of block.matchAll(/--a-([a-z0-9-]+):\s*(#[0-9a-f]{6});/g)) {
    out[name!] = value!;
  }
  return out;
}

const LIGHT = palette(".polvo-a");
const DARK = palette('.polvo-a[data-theme="dark"]');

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
  ["body text in your bubble", "text", "sunken", "text"],
  ["second text on the page", "text-2", "bg", "text"],
  ["second text on a card", "text-2", "surface", "text"],
  ["second text on a hovered nav link or ghost button", "text-2", "sunken", "text"],
  ["text on a pressed ghost button", "text", "line", "text"],
  ["hint text on the page", "text-3", "bg", "text"],
  ["hint text on a card", "text-3", "surface", "text"],
  ["hint text on sunken", "text-3", "sunken", "text"],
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
  ["failed fill", "on-danger", "danger-fill", "text"],
  ["field and chip edge on the page", "line-strong", "bg", "ui"],
  ["field edge on a card", "line-strong", "surface", "ui"],
  ["switch that is on, against the page", "solid", "bg", "ui"],
];

describe("direction A tokens", () => {
  it("declares the same tokens in light and dark", () => {
    expect(Object.keys(LIGHT).length).toBeGreaterThan(25);
    expect(Object.keys(DARK).sort()).toEqual(Object.keys(LIGHT).sort());
  });

  it("uses the owner's palette", () => {
    expect(LIGHT.sky).toBe("#48cae4");
    expect(LIGHT.bg).toBe("#f1faee");
    expect(LIGHT.text).toBe("#252422");
    expect(LIGHT.lime).toBe("#d9ed92");
    expect(DARK.bg).toBe("#252422");
    expect(DARK.text).toBe("#f1faee");
  });

  for (const [theme, tokens] of [
    ["light", LIGHT],
    ["dark", DARK],
  ] as const) {
    it.each(PAIRS)(`${theme}: %s holds its contrast`, (_what, fg, bg, kind) => {
      const ratio = contrast(tokens[fg]!, tokens[bg]!);
      expect(ratio).toBeGreaterThanOrEqual(kind === "ui" ? 3 : 4.5);
    });
  }

  it("never uses raw sky or lime as text on the page in light", () => {
    expect(contrast(LIGHT.sky!, LIGHT.bg!)).toBeLessThan(4.5);
    expect(contrast(LIGHT.lime!, LIGHT.bg!)).toBeLessThan(4.5);
  });

  it("keeps raw colours in the token file and nowhere else in src", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(css|tsx?)$/.test(name) && path !== TOKEN_FILE) files.push(path);
      }
    };
    walk(SRC);
    expect(files.length).toBeGreaterThan(6);
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      expect(text, file).not.toMatch(
        /#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\b|\b(?:rgb|rgba|hsl|hsla|oklch)\(/i,
      );
    }
  });
});
