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
import { existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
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

// --- Test database: Postgres or SQLite ------------------------------------------------------------
//
// One switch for every database suite in the repo: `POLVO_TEST_DB`. Unset or `pg`: Postgres, from
// `TEST_DATABASE_URL` (else `POLVO_TEST_DATABASE_URL`), skipped or failed as above when it is
// missing. `sqlite`: SQLite, a fresh directory under the temp dir per test file, no server at all.
// Suites that test Postgres itself (its migrations, pool, pgvector, the test-database server) skip
// on SQLite with `describe.skipIf(pgOnly)`; everything else runs on both.

/** The backend the database suites run on. Anything but `pg`, `sqlite` or unset throws. */
export function testDbKind(): "pg" | "sqlite" {
  const raw = process.env.POLVO_TEST_DB?.trim().toLowerCase() ?? "";
  if (raw === "" || raw === "pg" || raw === "postgres") return "pg";
  if (raw === "sqlite") return "sqlite";
  throw new Error(`POLVO_TEST_DB=${JSON.stringify(process.env.POLVO_TEST_DB)} is not understood: use pg or sqlite.`);
}

/** True when the database suites run on SQLite. */
export const SQLITE_TEST_DB = testDbKind() === "sqlite";

/** For `describe.skipIf` / `it.skipIf`: a test of Postgres itself, which does not apply on SQLite. */
export const pgOnly = SQLITE_TEST_DB;

/** The Postgres the database suites use (never `DATABASE_URL`, which may be a real install). */
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.POLVO_TEST_DATABASE_URL;

/** The development install's own database; tests must never touch it. */
function refuseLiveDatabase(url: string): void {
  if (new URL(url).pathname.slice(1) === "polvo")
    throw new Error('TEST_DATABASE_URL points at "polvo", which tests must never use');
}

/** A test file's database, in `@polvo/db`'s `DbConfig` shape. */
export type TestDbConfig = { kind: "postgres"; url: string } | { kind: "sqlite"; dir: string };

/**
 * Where this test file's database is. SQLite: a new directory under the temp dir (the caller
 * removes it; `openTestDatabase` does). Postgres: `TEST_DATABASE_URL`, or `null` when it is not
 * set (with `POLVO_REQUIRE_TEST_DB`, a throw). Refuses the `polvo` database.
 */
export function testDbConfig(skipMessage: string): TestDbConfig | null {
  if (SQLITE_TEST_DB) return { kind: "sqlite", dir: mkdtempSync(path.join(tmpdir(), "polvo-test-db-")) };
  if (!TEST_DATABASE_URL) {
    skipOrFail(skipMessage);
    return null;
  }
  refuseLiveDatabase(TEST_DATABASE_URL);
  return { kind: "postgres", url: TEST_DATABASE_URL };
}

/**
 * Whether the database suites run: always on SQLite; on Postgres when `TEST_DATABASE_URL` is set.
 * Without it, `false` (skip) or a throw under `POLVO_REQUIRE_TEST_DB`.
 */
export function testDbConfigured(skipMessage: string): boolean {
  if (SQLITE_TEST_DB) return true;
  if (!TEST_DATABASE_URL) return skipOrFail(skipMessage);
  refuseLiveDatabase(TEST_DATABASE_URL);
  return true;
}

/** {@link testDbConfigured}, and on Postgres `ping` (connect and query, throwing) succeeds too. */
export async function testDbReachable(skipMessage: string, ping: (url: string) => Promise<void>): Promise<boolean> {
  if (!testDbConfigured(skipMessage)) return false;
  if (SQLITE_TEST_DB) return true;
  const url = TEST_DATABASE_URL!;
  return reachableOrFail(() => ping(url), skipMessage);
}

// --- Loopback suites: skip, or fail ---------------------------------------------------------------
//
// Some suites start a server on 127.0.0.1 and talk to it (the pages listener, a fake GitHub's git
// over HTTP). The fixer's check sandbox allows its uid no connection at all, loopback included (the
// egress filter's `untrusted_out` chain), so there they cannot pass whatever the change. They skip
// when a loopback connection is refused, and fail instead under `POLVO_REQUIRE_TEST_DB`, as the
// database suites do: CI sets it and always has loopback.

export const LOOPBACK_SKIP_MESSAGE =
  "Loopback TCP refused: this process may not connect to 127.0.0.1 (a sandbox with no network). Loopback tests skipped.";

/** Listen on 127.0.0.1, connect to it once; throws when the connection is refused or hangs. */
function probeLoopback(): Promise<void> {
  return new Promise((resolve, reject) => {
    const server = createServer((s) => s.destroy());
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      const socket = connect({ host: "127.0.0.1", port });
      const done = (err?: Error) => {
        clearTimeout(timer);
        socket.destroy();
        server.close();
        if (err) reject(err);
        else resolve();
      };
      const timer = setTimeout(() => done(new Error("loopback connect timed out")), 2_000);
      socket.on("connect", () => done());
      socket.on("error", done);
    });
  });
}

let loopback: Promise<boolean> | null = null;

/** Whether this process may connect to 127.0.0.1: `false` (skip, said once), or a throw when required. */
export function loopbackReachable(): Promise<boolean> {
  loopback ??= reachableOrFail(probeLoopback, LOOPBACK_SKIP_MESSAGE).then((ok) => {
    if (!ok) console.warn(LOOPBACK_SKIP_MESSAGE);
    return ok;
  });
  return loopback;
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
