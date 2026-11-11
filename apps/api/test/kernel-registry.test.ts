// H-06: the API knows its first-party plugins in one place, `src/plugins/registry.ts`. Everything
// else reads plugins through the kernel (manifests, facts, registry), so a new plugin is one entry.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");
const REGISTRY = path.join("plugins", "registry.ts");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.tsx?$/.test(e.name) ? [p] : [];
  });
}

describe("plugin registry (H-06)", () => {
  it("only src/plugins/registry.ts imports a plugin package", () => {
    const offenders = sources(SRC)
      .filter((f) => path.relative(SRC, f) !== REGISTRY)
      .filter((f) => /from\s+["']@polvo\/plugin-[^"']+["']/.test(readFileSync(f, "utf8")))
      .map((f) => path.relative(SRC, f));
    expect(offenders).toEqual([]);
  });

  it("no route names a first-party plugin id to branch on", () => {
    const offenders = sources(path.join(SRC, "routes"))
      .filter((f) => /===?\s*["'](slack|claude|cursor|research)["']/.test(readFileSync(f, "utf8")))
      .map((f) => path.relative(SRC, f));
    expect(offenders).toEqual([]);
  });
});
