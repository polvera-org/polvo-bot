// Shared by every vitest config in the repo.
//
// `workspaceSource`: tests import the workspace packages (`@polvo/*`) from their TypeScript source,
// not from `dist/`. A test run then needs no prior build of its dependencies, a change in a package
// is seen by its dependents' tests at once, and `vitest --changed` can follow imports across
// packages. Each export of a package's `package.json` (`./dist/x.js`) is mapped to `./src/x.ts`
// (or `.tsx`). Only for tests: the packages themselves still publish and run from `dist/`.
//
// What still needs a build: anything that leaves the test process and resolves `@polvo/*` with
// Node itself (apps/api's `dist/main.js`, the site-kit bundler resolving `@polvo/ui`). Those
// packages' `test` tasks keep `dependsOn: ["^build"]` in turbo.json.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_DIRS = ["packages", "packages/plugins"];

interface Alias {
  find: RegExp;
  replacement: string;
}

type ExportEntry = string | { default?: string; types?: string };

/** `./dist/x/index.js` → the source file that compiles to it, when there is one. */
function sourceOf(dir: string, target: string): string | null {
  if (!target.startsWith("./dist/") || !target.endsWith(".js")) return null;
  const stem = path.join(dir, "src", target.slice("./dist/".length, -".js".length));
  for (const ext of [".ts", ".tsx"]) if (existsSync(stem + ext)) return stem + ext;
  return null;
}

function packageAliases(dir: string): Alias[] {
  const pkg = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as {
    name: string;
    exports?: Record<string, ExportEntry>;
  };
  const out: Alias[] = [];
  for (const [sub, entry] of Object.entries(pkg.exports ?? {})) {
    const target = typeof entry === "string" ? entry : entry.default;
    const src = target ? sourceOf(dir, target) : null;
    if (!src) continue;
    const spec = sub === "." ? pkg.name : `${pkg.name}/${sub.slice(2)}`;
    out.push({ find: new RegExp(`^${spec.replace(/[/.]/g, "\\$&")}$`), replacement: src });
  }
  return out;
}

function collect(): Alias[] {
  const aliases: Alias[] = [];
  for (const base of PACKAGE_DIRS) {
    for (const name of readdirSync(path.join(ROOT, base))) {
      const dir = path.join(ROOT, base, name);
      if (existsSync(path.join(dir, "package.json"))) aliases.push(...packageAliases(dir));
    }
  }
  return aliases;
}

/** `resolve.alias` entries: every `@polvo/*` export to its source file. */
export const workspaceSource: Alias[] = collect();
