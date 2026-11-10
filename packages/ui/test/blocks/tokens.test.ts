import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "../../src");
const TOKENS = readFileSync(join(SRC, "theme/tokens.css"), "utf8");

function blockCssFiles(dir = join(SRC, "blocks")): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? blockCssFiles(join(dir, e.name))
      : e.name.endsWith(".css") && e.name !== "blocks.css"
        ? [join(dir, e.name)]
        : [],
  );
}

const css = (file: string) => readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const FILES = blockCssFiles();

/** Innermost `selector { declarations }` rules, comments stripped. */
function rules(source: string): Array<{ selector: string; decls: Map<string, string> }> {
  const out: Array<{ selector: string; decls: Map<string, string> }> = [];
  for (const m of source.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const decls = new Map<string, string>();
    for (const d of m[2]!.split(";")) {
      const i = d.indexOf(":");
      if (i > 0) decls.set(d.slice(0, i).trim(), d.slice(i + 1).trim());
    }
    out.push({ selector: m[1]!.trim(), decls });
  }
  return out;
}

/** Split a selector list on top-level commas (not the ones inside `:is(...)`). */
function splitSelectors(selector: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of selector) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else current += ch;
  }
  return [...parts, current];
}

function themeVars(dark: boolean): Map<string, string> {
  const vars = new Map<string, string>();
  for (const r of rules(TOKENS)) {
    const applies = r.selector === ":root" || (dark && r.selector === ':root[data-theme="dark"]');
    if (applies) for (const [k, v] of r.decls) if (k.startsWith("--")) vars.set(k, v);
  }
  return vars;
}

function resolve(vars: Map<string, string>, name: string, depth = 0): string {
  const value = vars.get(name);
  if (value === undefined || depth > 10) throw new Error(`unresolved ${name}`);
  const ref = /^var\((--[\w-]+)\)$/.exec(value);
  return ref ? resolve(vars, ref[1]!, depth + 1) : value;
}

function luminance(hex: string): number {
  const n = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!n) throw new Error(`expected 6-digit hex, got ${hex}`);
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(n[1]!.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe("block CSS discipline", () => {
  it("found the block stylesheets", () => {
    expect(FILES.length).toBeGreaterThanOrEqual(15);
  });

  it("contains no raw colors (tokens only)", () => {
    for (const file of FILES) {
      expect(css(file), file).not.toMatch(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|\boklch\(/i);
    }
  });

  it("scopes every rule to .polvo-site-* classes, optionally wrapped in :where() (never bare elements or app classes)", () => {
    for (const file of FILES) {
      for (const { selector } of rules(css(file))) {
        if (selector.startsWith("@")) continue;
        for (const part of splitSelectors(selector)) {
          expect(part.trim(), `${file}: ${part.trim()}`).toMatch(/^(:where\()?\.polvo-site/);
        }
      }
    }
  });

  it("keeps every rule inside the polvo.components layer", () => {
    for (const file of FILES) {
      expect(css(file).trimStart(), file).toMatch(/^@layer polvo\.components \{/);
    }
  });

  it("only reads site or app tokens that exist", () => {
    const defined = new Set(themeVars(false).keys());
    for (const file of FILES) {
      for (const m of css(file).matchAll(/var\((--[\w-]+)/g)) {
        const name = m[1]!;
        if (name.startsWith("--_")) continue; // component-local custom property
        expect(defined.has(name), `${file}: ${name}`).toBe(true);
      }
    }
  });
});

describe("site token layer", () => {
  it("defaults every --polvo-site-* token to an existing token or a literal", () => {
    const light = themeVars(false);
    const site = [...light].filter(([k]) => k.startsWith("--polvo-site-"));
    expect(site.length).toBeGreaterThan(30);
    for (const [name] of site) expect(() => resolve(light, name), name).not.toThrow();
  });

  const PAIRS: Array<[string, string, number]> = [
    ["--polvo-site-text", "--polvo-site-bg", 4.5],
    ["--polvo-site-text", "--polvo-site-surface", 4.5],
    ["--polvo-site-text", "--polvo-site-surface-alt", 4.5],
    ["--polvo-site-text-muted", "--polvo-site-bg", 4.5],
    ["--polvo-site-text-muted", "--polvo-site-surface", 4.5],
    ["--polvo-site-text-muted", "--polvo-site-surface-alt", 4.5],
    ["--polvo-site-link", "--polvo-site-bg", 4.5],
    ["--polvo-site-link", "--polvo-site-surface", 4.5],
    ["--polvo-site-primary", "--polvo-site-bg", 4.5],
    ["--polvo-site-primary-contrast", "--polvo-site-primary", 4.5],
    ["--polvo-site-hero-fg", "--polvo-site-hero-bg", 4.5],
    ["--polvo-site-cta-fg", "--polvo-site-cta-bg", 4.5],
    ["--polvo-site-footer-fg", "--polvo-site-footer-bg", 4.5],
    ["--polvo-site-text-muted", "--polvo-site-footer-bg", 4.5],
    ["--polvo-site-focus", "--polvo-site-bg", 3],
  ];

  for (const dark of [false, true]) {
    it(`default text/background pairs meet WCAG AA in ${dark ? "dark" : "light"}`, () => {
      const vars = themeVars(dark);
      for (const [fg, bg, min] of PAIRS) {
        const ratio = contrast(resolve(vars, fg), resolve(vars, bg));
        expect(ratio, `${fg} on ${bg} (${dark ? "dark" : "light"})`).toBeGreaterThanOrEqual(min);
      }
    });
  }

  it("dark follows the app theme: no site token needs its own dark override", () => {
    const light = themeVars(false);
    const dark = themeVars(true);
    expect(resolve(dark, "--polvo-site-bg")).not.toBe(resolve(light, "--polvo-site-bg"));
    expect(resolve(dark, "--polvo-site-text")).not.toBe(resolve(light, "--polvo-site-text"));
    const darkRules = rules(TOKENS).filter((r) => r.selector === ':root[data-theme="dark"]');
    for (const r of darkRules) {
      for (const k of r.decls.keys()) expect(k.startsWith("--polvo-site-"), k).toBe(false);
    }
  });
});
