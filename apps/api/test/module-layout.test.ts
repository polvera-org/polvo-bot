// Where API code goes (AGENTS.md, "Where code goes"). A route file is
// `src/modules/<domain>/<name>.routes.ts`, imported and called by `src/app.ts` and by no other
// file in `src/`. A module never imports another module. Everything else a second module needs is
// host code outside `modules/`. Read from disk, the way `kernel-registry.test.ts` checks plugin
// imports. Tests may import any file.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * Exceptions to the import rules, each with its reason. Paths are relative to `src/`, as
 * `modules/a/a.routes.ts`. An entry that matches no import fails, so the list cannot go stale.
 */
const ALLOWED: { from: string; to: string; why: string }[] = [];

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");
const MODULES = path.join(SRC, "modules");
const APP = "app.ts";
const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const FILE_NAME = /^[a-z0-9]+(-[a-z0-9]+)*(\.routes)?\.ts$/;
const ROUTES_FILE = /\.routes\.ts$/;
/** `from "./x.js"`, `import "./x.js"`, `import("./x.js")`: every relative specifier. */
const RELATIVE_IMPORT = /(?:\bfrom|\bimport)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g;

const rel = (f: string): string => path.relative(SRC, f).split(path.sep).join("/");

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? files(p) : [p];
  });
}

function dirs(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .flatMap((e) => [path.join(dir, e.name), ...dirs(path.join(dir, e.name))]);
}

/** The file a relative specifier lands on, relative to `src/` (`./a.js` → `a.ts`). */
function resolveImport(from: string, spec: string): string {
  const target = path.resolve(path.dirname(path.join(SRC, from)), spec);
  return rel(target.replace(/\.js$/, ".ts"));
}

/** Every relative import in `src/`, as `{ from, to }` paths relative to `src/`. */
function imports(): { from: string; to: string }[] {
  return files(SRC)
    .filter((f) => f.endsWith(".ts"))
    .flatMap((f) => {
      const from = rel(f);
      return [...readFileSync(f, "utf8").matchAll(RELATIVE_IMPORT)].map((m) => ({
        from,
        to: resolveImport(from, m[1]!),
      }));
    });
}

/** The module a path is in (`modules/agents/x.ts` → `agents`), or null outside `modules/`. */
const moduleOf = (p: string): string | null => /^modules\/([^/]+)\//.exec(p)?.[1] ?? null;

const allowed = (i: { from: string; to: string }): boolean =>
  ALLOWED.some((a) => a.from === i.from && a.to === i.to);

describe("API module layout", () => {
  it("has no src/routes/ folder", () => {
    expect(existsSync(path.join(SRC, "routes"))).toBe(false);
  });

  it("keeps every route file at src/modules/<domain>/, and every module has one", () => {
    const misplaced = files(SRC)
      .map(rel)
      .filter((f) => ROUTES_FILE.test(f) && !/^modules\/[^/]+\/[^/]+\.routes\.ts$/.test(f));
    expect(misplaced).toEqual([]);

    const loose = readdirSync(MODULES).filter((n) => !statSync(path.join(MODULES, n)).isDirectory());
    expect(loose).toEqual([]);
    const empty = readdirSync(MODULES)
      .filter((n) => statSync(path.join(MODULES, n)).isDirectory())
      .filter((n) => !readdirSync(path.join(MODULES, n)).some((f) => ROUTES_FILE.test(f)));
    expect(empty).toEqual([]);
  });

  it("holds no index, controller, service or schema file in a module", () => {
    const banned = files(MODULES)
      .map(rel)
      .filter((f) => /\/(index|[^/]+\.(controller|service|schema))\.ts$/.test(f));
    expect(banned).toEqual([]);
  });

  it("registers every route file in src/app.ts, each with exactly one <name>Routes export", () => {
    const app = readFileSync(path.join(SRC, APP), "utf8");
    const problems: string[] = [];
    for (const f of files(MODULES).map(rel).filter((p) => ROUTES_FILE.test(p))) {
      const code = readFileSync(path.join(SRC, f), "utf8");
      const exported = [...code.matchAll(/^export function (\w+Routes)\(/gm)].map((m) => m[1]!);
      if (exported.length !== 1) {
        problems.push(`${f}: ${exported.length} exported <name>Routes functions, want 1`);
        continue;
      }
      const name = exported[0]!;
      const spec = `./${f.replace(/\.ts$/, ".js")}`;
      if (!new RegExp(`import \\{ ${name} \\} from "${spec.replaceAll(".", "\\.")}";`).test(app))
        problems.push(`${f}: src/app.ts does not import ${name} from "${spec}"`);
      if (!new RegExp(`^\\s*${name}\\(z, ctx\\);$`, "m").test(app))
        problems.push(`${f}: src/app.ts does not call ${name}(z, ctx)`);
    }
    expect(problems).toEqual([]);
  });

  it("imports a route file only from src/app.ts", () => {
    const offenders = imports()
      .filter((i) => ROUTES_FILE.test(i.to) && i.from !== APP && !allowed(i))
      .map((i) => `${i.from} → ${i.to}`);
    expect(offenders).toEqual([]);
  });

  it("imports a module only from src/app.ts or from inside that module", () => {
    const offenders = imports()
      .filter((i) => {
        const target = moduleOf(i.to);
        return target !== null && i.from !== APP && moduleOf(i.from) !== target && !allowed(i);
      })
      .map((i) => `${i.from} → ${i.to}`);
    expect(offenders).toEqual([]);
  });

  it("lists no exception that matches no import", () => {
    const all = imports();
    const stale = ALLOWED.filter((a) => !all.some((i) => i.from === a.from && i.to === a.to)).map(
      (a) => `${a.from} → ${a.to}`,
    );
    expect(stale).toEqual([]);
  });

  it("names every file and folder in src/ in kebab-case (route files end in .routes.ts)", () => {
    const badFiles = files(SRC)
      .filter((f) => !FILE_NAME.test(path.basename(f)))
      .map(rel);
    const badDirs = dirs(SRC)
      .filter((d) => !KEBAB.test(path.basename(d)))
      .map(rel);
    expect([...badFiles, ...badDirs]).toEqual([]);
  });
});
