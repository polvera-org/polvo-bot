// The `dither` style is loaded only when used: nothing the main entry imports statically reaches its
// code, the registry reaches it through one dynamic import (a bundler makes that its own chunk),
// and the mesh is a file the style fetches, not a module anyone imports (so it is never inlined).
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "../src");

/** Relative specifiers a file imports or re-exports statically (`import()` is left out). */
function staticImports(file: string): string[] {
  const source = readFileSync(file, "utf8");
  const out: string[] = [];
  for (const m of source.matchAll(
    /(?:^|\n)\s*(?:import|export)\b[^;"']*?\bfrom\s*["'](\.[^"']+)["']/g,
  ))
    out.push(m[1]!);
  for (const m of source.matchAll(/(?:^|\n)\s*import\s*["'](\.[^"']+)["']/g)) out.push(m[1]!);
  return out;
}

/** The source file a `.js` specifier compiles from. */
function sourceOf(from: string, spec: string): string {
  const stem = resolve(dirname(from), spec.replace(/\.js$/, ""));
  for (const ext of [".ts", ".tsx"]) if (existsSync(stem + ext)) return stem + ext;
  throw new Error(`${relative(SRC, from)} imports ${spec}, which has no source file`);
}

/** Every file reached from `entry` by static imports. */
function graph(entry: string): Set<string> {
  const seen = new Set<string>();
  const walk = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const spec of staticImports(file)) walk(sourceOf(file, spec));
  };
  walk(entry);
  return seen;
}

describe("the dither style is loaded only when used", () => {
  it("is out of the main entry's static import graph", () => {
    const files = [...graph(join(SRC, "index.ts"))].map((f) => relative(SRC, f));
    expect(files).toContain("registry.ts");
    expect(files).toContain("style.ts");
    expect(files.filter((f) => f.startsWith("dither/"))).toEqual([]);
  });

  it("is reached from the registry through one dynamic import", () => {
    const registry = readFileSync(join(SRC, "registry.ts"), "utf8");
    expect(registry.match(/import\(\s*["']\.\/dither\/index\.js["']\s*\)/g)).toHaveLength(1);
    expect(staticImports(join(SRC, "registry.ts")).some((s) => s.includes("dither"))).toBe(false);
  });

  it("fetches the mesh as a file next to the package, and no module imports it", () => {
    const entry = readFileSync(join(SRC, "dither/index.ts"), "utf8");
    expect(entry).toMatch(/new URL\("\.\.\/\.\.\/assets\/dither-mesh\.json", import\.meta\.url\)/);
    for (const file of graph(join(SRC, "dither/index.ts")))
      expect(readFileSync(file, "utf8"), relative(SRC, file)).not.toMatch(
        /from\s*["'][^"']*\.json["']/,
      );
    const mesh = join(SRC, "../assets/dither-mesh.json");
    expect(statSync(mesh).size).toBeGreaterThan(1_000_000);
  });
});
