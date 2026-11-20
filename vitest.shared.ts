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

// --- jsdom suites on Node 25 and later ----------------------------------------------------------
//
// Node 25 turned Web Storage on: `localStorage` and `sessionStorage` are globals of the test process
// itself (undefined without `--localstorage-file`). Vitest's jsdom environment does not replace a
// global that already exists, so tests never see jsdom's Storage (vitest issues 8757 and 10867).
// With the flag off in the test processes, jsdom's Storage is the one tests get, as on Node 22.

/** Spread into `test` of a jsdom config. Forks only (the default pool): workers refuse the flag. */
export const jsdomStorage = {
  poolOptions: { forks: { execArgv: ["--no-experimental-webstorage"] } },
};

// --- Test database: skip, or fail -----------------------------------------------------------------
//
// The database suites skip when Postgres is not configured or does not answer, so a laptop with no
// Postgres still runs everything else. In CI that would turn a slow or missing database into a
// green run with half the suites gone. `POLVO_REQUIRE_TEST_DB=1` (set by CI; `true` and `yes` work
// too) makes it a failure: the probe is retried for up to 15 seconds, then the helper throws with
// the message it would have printed. Without the variable nothing changes. Used by every test
// helper that decides "reachable or skipped".

const REQUIRED_WAIT_MS = 15_000;
const RETRY_EVERY_MS = 1_000;

const REQUIRE_ON = new Set(["1", "true", "yes"]);
const REQUIRE_OFF = new Set(["", "0", "false", "no"]);

/**
 * True when `POLVO_REQUIRE_TEST_DB` is `1`, `true` or `yes` (any case): database suites must run,
 * never skip. Unset, empty, `0`, `false` or `no` mean "skip when there is no database". Any other
 * value throws, so a typo cannot quietly bring the skips back.
 */
export function testDbRequired(): boolean {
  const raw = process.env.POLVO_REQUIRE_TEST_DB;
  if (raw === undefined) return false;
  const value = raw.trim().toLowerCase();
  if (REQUIRE_ON.has(value)) return true;
  if (REQUIRE_OFF.has(value)) return false;
  throw new Error(`POLVO_REQUIRE_TEST_DB=${JSON.stringify(raw)} is not understood: use 1, true or yes (or 0, false, no).`);
}

/** The skip message, reworded for a failure. */
function requiredMessage(skipMessage: string): string {
  const reason = skipMessage.replace(/\s*[^.]*skipped\.$/i, "");
  return `${reason} POLVO_REQUIRE_TEST_DB is set, so this fails instead of skipping.`;
}

/** The test database is not configured: `false` (skip), or a throw when it is required. */
export function skipOrFail(skipMessage: string): false {
  if (testDbRequired()) throw new Error(requiredMessage(skipMessage));
  return false;
}

/**
 * Whether `probe` (connect and query, throwing on failure) succeeds. Without
 * `POLVO_REQUIRE_TEST_DB`: one try, `false` on any error. With it: retried for up to 15 seconds,
 * then a throw that carries the last error.
 */
export async function reachableOrFail(probe: () => Promise<void>, skipMessage: string): Promise<boolean> {
  const required = testDbRequired();
  const deadline = Date.now() + (required ? REQUIRED_WAIT_MS : 0);
  for (;;) {
    try {
      await probe();
      return true;
    } catch (err) {
      if (!required) return false;
      if (Date.now() >= deadline) {
        const why = err instanceof Error ? err.message : String(err);
        throw new Error(`${requiredMessage(skipMessage)} Last error: ${why}`, { cause: err });
      }
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_EVERY_MS));
  }
}

// --- Isolation suites: skip, or fail ---------------------------------------------------------------
//
// The isolation suites (`test/isolation/` of the engine, the API and the Cursor plugin) test the
// real walls: setpriv, the per-uid firewall, folder modes. They only mean something inside the
// workspace container, started by its entrypoint, so they skip unless `POLVO_WORKSPACE=container`.
// `pnpm test:isolation` (scripts/test-isolation.mjs) runs them there with
// `POLVO_REQUIRE_ISOLATION=1`: then a suite that would skip fails instead, the same pattern as
// `POLVO_REQUIRE_TEST_DB` above.

/** True when `POLVO_REQUIRE_ISOLATION` is `1`, `true` or `yes`; a value it does not know throws. */
export function isolationRequired(): boolean {
  const raw = process.env.POLVO_REQUIRE_ISOLATION;
  if (raw === undefined) return false;
  const value = raw.trim().toLowerCase();
  if (REQUIRE_ON.has(value)) return true;
  if (REQUIRE_OFF.has(value)) return false;
  throw new Error(`POLVO_REQUIRE_ISOLATION=${JSON.stringify(raw)} is not understood: use 1, true or yes (or 0, false, no).`);
}

/**
 * Whether the isolation suites run here: `POLVO_WORKSPACE=container` on Linux. Otherwise `false`
 * (skip), or a throw when `POLVO_REQUIRE_ISOLATION` is set.
 */
export function inWorkspaceOrFail(): boolean {
  if (process.platform === "linux" && process.env.POLVO_WORKSPACE?.trim() === "container") return true;
  if (isolationRequired())
    throw new Error(
      "Not inside the workspace container (POLVO_WORKSPACE is not container, or this is not Linux). POLVO_REQUIRE_ISOLATION is set, so this fails instead of skipping. Run `pnpm test:isolation`.",
    );
  return false;
}
