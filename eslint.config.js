// Flat ESLint config (ESLint 9 + typescript-eslint 8).
//
// Type-checked linting. Real correctness/type-safety issues are errors; the
// noisy `unsafe-*` family is a warning so it stays visible without blocking.

import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";

import polvo from "./eslint-rules/index.js";

// ---------- health ratchet (docs/reviews/codebase-health.md §3) ----------
//
// Nothing may get worse, and the build stays unblocked:
// - Tier A warns everywhere at the target limits.
// - Tier B makes a limit an error only where the code already meets it today.
// When a refactor brings a package under a target, move its glob into Tier B in the same PR.
// Cognitive complexity has no core eslint rule (it needs eslint-plugin-sonarjs, a new dependency).

const SOURCES = ["apps/*/src/**/*.{ts,tsx}", "packages/**/src/**/*.{ts,tsx}"];
const MAX_LINES_PER_FUNCTION = { max: 150, skipBlankLines: true, skipComments: true };

/** Tier A: warnings at the target, everywhere. */
const TARGET = {
  complexity: ["warn", 20],
  "max-depth": ["warn", 4],
  "max-lines-per-function": ["warn", MAX_LINES_PER_FUNCTION],
  "max-params": ["warn", 5],
  "max-lines": ["warn", { max: 500, skipBlankLines: true, skipComments: true }],
  "max-nested-callbacks": ["warn", 4],
  // H-22: an empty catch says why it is empty, in a comment. Already an error through
  // js.configs.recommended, and the code meets it, so it stays an error rather than a warning.
  "no-empty": ["error", { allowEmptyCatch: false }],
};

const healthRatchet = [
  { files: SOURCES, rules: TARGET },
  // Tier B: errors where the code already meets the target.
  {
    files: [
      "packages/{kernel,db,shared,router,web-tools,workspaces,bundles,acp}/src/**/*.ts",
      "packages/plugins/{cursor,codex,antigravity,crabagent,pi}/src/**/*.ts",
      "apps/www/src/**/*.{ts,tsx}",
    ],
    // The kernel's test fakes (fake services, fake harness) are over the target; Tier A warns.
    ignores: ["packages/kernel/src/testing/**"],
    rules: { complexity: ["error", 20] },
  },
  {
    files: [
      "packages/{db,shared,router,web-tools,bundles,site-kit,acp}/src/**/*.ts",
      "packages/plugins/{claude,cursor,research,codex,antigravity,crabagent,pi}/src/**/*.ts",
      "apps/www/src/**/*.{ts,tsx}",
    ],
    rules: { "max-lines-per-function": ["error", MAX_LINES_PER_FUNCTION] },
  },
  {
    files: [
      "packages/{bundles,router,shared,site-kit,web-tools,engine,db,acp}/src/**/*.ts",
      "packages/plugins/*/src/**/*.ts",
      "apps/www/src/**/*.{ts,tsx}",
    ],
    rules: { "max-params": ["error", 5] },
  },
  {
    files: [
      "apps/**/src/**/*.{ts,tsx}",
      "packages/{kernel,db,shared,router,web-tools,workspaces,bundles,engine,ui,character,site-kit,acp}/src/**/*.ts",
      "packages/plugins/{claude,slack,codex,antigravity,crabagent,pi}/src/**/*.ts",
    ],
    rules: { "max-depth": ["error", 4] },
  },
  {
    files: [
      "packages/{bundles,router,web-tools,pages,site-kit,acp}/src/**/*.ts",
      "packages/plugins/*/src/**/*.ts",
    ],
    rules: { "max-lines": ["error", { max: 600, skipBlankLines: true, skipComments: true }] },
  },
  // Plugins: no hand-rolled timers once ctx.jobs exists (H-11). Warn for now.
  {
    files: ["packages/plugins/*/src/**/*.ts"],
    rules: {
      "no-restricted-globals": ["warn", { name: "setInterval", message: "Use ctx.jobs (H-11)." }],
    },
  },
  // Security parsers: exempt until fuzz tests exist (H-25).
  { files: ["packages/pages/src/{markup,tar,validate}.ts"], rules: { complexity: "off" } },
];

// ---------- no spawn outside the launcher (docs/plans/project-structure/01-launcher.spec.md) ----------
//
// Every process polvo starts goes through a `Launcher` (@polvo/kernel/harness); only the local
// launcher (packages/kernel/src/harness/local/) imports node:child_process. A local rule, not
// no-restricted-imports: a later block setting that rule would replace dbBoundary's options.
// The local launcher's own pieces (dropPrivileges, spawnHarness, ...) are not exported by
// @polvo/kernel/harness, so the typecheck refuses them; no file is exempt from the rule.
const NO_SPAWN = { modules: ["node:child_process", "child_process", "node:cluster", "execa"] };
// Exported for eslint-rules/index.test.mjs, which lints probe files with it.
export const noSpawn = [
  {
    files: ["apps/api/src/**/*.ts", "packages/**/src/**/*.ts"],
    ignores: ["packages/kernel/src/harness/local/**", "**/src/testing/**", "packages/ui/**"],
    rules: { "polvo/no-spawn": ["error", NO_SPAWN] },
  },
];

// ---------- health policy (docs/plans/health.design.md, 1.7 and 4.3) ----------
//
// The repository's own rules (eslint-rules/). Errors: every health step cleared its paths, and
// the `gate` step made them errors.
const POLICY_LEVEL = "error";
const healthPolicy = [
  // Registered for every file, so a block below may set a polvo/* rule on any glob.
  { plugins: { polvo } },
  {
    files: ["apps/api/src/**/*.ts", "packages/**/src/**/*.ts"],
    ignores: ["packages/ui/**", "**/src/testing/**"],
    rules: {
      "polvo/catch-policy": POLICY_LEVEL,
      "polvo/log-shape": POLICY_LEVEL,
      "polvo/no-helper-copies": POLICY_LEVEL,
      "polvo/no-process-env": POLICY_LEVEL,
    },
  },
  // The helpers' home.
  { files: ["packages/base/src/**/*.ts"], rules: { "polvo/no-helper-copies": "off" } },
  // The process entry and the ops CLI read the environment by design (design 1.7).
  { files: ["apps/api/src/main.ts", "apps/api/src/ops/cli.ts"], rules: { "polvo/no-process-env": "off" } },
  ...noSpawn,
];

// ---------- database boundary ----------
//
// No SQL and no database handle outside packages/db: other packages call its repositories and
// usecases. Inside it, each driver stays in its adapter folder. The dependency half is
// scripts/db-boundary.mjs.
const DB_LEVEL = "error";
// A string that starts like a statement: its keywords in one case (`SELECT` or `select`, the way
// SQL is written; UI copy says "Select") and in a statement's shape, not just its first word.
// "Select one, or both", "Delete from your library?", "Insert into the doc", "Begin;",
// `git commit` and `git update-ref` are not SQL; "SELECT id FROM agents", "UPDATE runs SET x =", "DELETE FROM t
// WHERE" and "WITH t AS (" are. (esquery regexes cannot hold a slash.)
const kw = (words) =>
  words
    .split(" ")
    .map((w) => `(${w.toUpperCase()}|${w})`)
    .join(String.raw`\s+`);
const IDENT = String.raw`[\w."]+`;
const SQL_SHAPES = [
  // A select list: `*`, a call, or a column then a comma, `as` or `from table`. Lower-case copy
  // ("select the folder from the list") has a word then another word.
  String.raw`${kw("select")}\s+(${kw("distinct")}\s+)?(\*|\w+\(|${IDENT}\s*(,|\s${kw("as")}\s|\s${kw("from")}\s+${IDENT}))`,
  String.raw`${kw("insert into")}\s+(${IDENT}\s*(\(|${kw("values")}|${kw("select")}|${kw("default")})|$)`,
  String.raw`${kw("update")}\s+${IDENT}\s+${kw("set")}\s+(${IDENT}\s*=|$)`,
  String.raw`${kw("delete from")}\s+(${IDENT}\s*(${kw("where")}|${kw("returning")}|;|$)|$)`,
  String.raw`${kw("with")}\s+(${kw("recursive")}\s+)?\w+\s+${kw("as")}\s*\(`,
  String.raw`(${kw("create")}|${kw("drop")}|${kw("alter")})\s+((${kw("unique")}|${kw("temp")})\s+)?(${kw("table")}|${kw("index")}|${kw("view")}|${kw("trigger")}|${kw("schema")})\s`,
  // Alone, these are words too (`git commit`): only the upper-case statement counts.
  String.raw`(BEGIN(\s+(IMMEDIATE|TRANSACTION))?|COMMIT|ROLLBACK)\s*;?\s*$`,
];
const SQL_START = `/^\\s*(${SQL_SHAPES.join("|")})/`;
const DRIVER = {
  drizzle: { patterns: [{ group: ["drizzle-orm", "drizzle-orm/*"], message: "Only @polvo/db uses Drizzle." }] },
  pg: { paths: [{ name: "pg", message: "Only @polvo/db's Postgres adapter (src/pg) uses pg." }] },
  sqlite: {
    paths: ["node:sqlite", "sqlite-vec", "better-sqlite3"].map((name) => ({
      name,
      message: "Only @polvo/db's SQLite adapter (src/sqlite) uses SQLite.",
    })),
  },
  kysely: {
    paths: [{ name: "kysely", message: "Only @polvo/db's SQLite adapter (src/sqlite/auth.ts) uses Kysely, for BetterAuth." }],
  },
};
const ALL_DRIVERS = ["drizzle", "pg", "sqlite", "kysely"];
// The same modules as a specifier pattern, for the forms no-restricted-imports does not see:
// `import("pg")`, `require("pg")`, `createRequire(url)("node:sqlite")`. (esquery regexes cannot
// hold a slash: `[^\w-]` stands for the one before a subpath.)
const DRIVER_SPECIFIER = String.raw`/^(pg|node:sqlite|sqlite-vec|better-sqlite3|kysely|drizzle-orm)([^\w-].*)?$/`;
// Specifiers that name nothing but a driver: banned as any string, so `const m = "node:sqlite";
// await import(m)` is caught too. ("pg" alone is too short to ban as any string.)
const DRIVER_NAME = String.raw`/^(node:sqlite|sqlite-vec|better-sqlite3|kysely|drizzle-orm)([^\w-].*)?$/`;
// Test-only entries production sources never import.
const TESTING = [
  {
    name: "@polvo/db/testing",
    message: "@polvo/db/testing is for tests: production code goes through repositories and usecases.",
  },
  {
    name: "@polvo/kernel/testing",
    message:
      "@polvo/kernel/testing is for tests: its fakes and the launcher's internals (dropPrivileges, spawnHarness, withRunUser) never run in production. Start a process through the Launcher.",
  },
];
// Every other package's testing entry (`@polvo/pages/testing`, `@polvo/plugin-slack/testing`):
// the two above keep their own message.
const TESTING_PATTERNS = [
  {
    group: ["@polvo/*/testing", ...TESTING.map((t) => `!${t.name}`)],
    message: "A package's testing entry is for tests: its fakes never run in production.",
  },
];
const banDrivers = (keys, extraPaths = [], extraPatterns = []) => [
  DB_LEVEL,
  {
    paths: [...keys.flatMap((k) => DRIVER[k].paths ?? []), ...extraPaths],
    patterns: [...keys.flatMap((k) => DRIVER[k].patterns ?? []), ...extraPatterns],
  },
];
const NO_SQL_OUTSIDE_DB = [
  DB_LEVEL,
  {
    selector: "TaggedTemplateExpression[tag.name='sql']",
    message: "No SQL outside @polvo/db: add a repository or usecase function there.",
  },
  {
    selector: `CallExpression > Literal.arguments[value=${SQL_START}]`,
    message: "No SQL outside @polvo/db: add a repository or usecase function there.",
  },
  {
    selector: `CallExpression > TemplateLiteral.arguments > TemplateElement:first-child[value.raw=${SQL_START}]`,
    message: "No SQL outside @polvo/db: add a repository or usecase function there.",
  },
  // SQL kept in a variable first: `const q = "SELECT id FROM agents"; db.prepare(q)`.
  {
    selector: `VariableDeclarator > Literal.init[value=${SQL_START}]`,
    message: "No SQL outside @polvo/db: add a repository or usecase function there.",
  },
  {
    selector: `VariableDeclarator > TemplateLiteral.init > TemplateElement:first-child[value.raw=${SQL_START}]`,
    message: "No SQL outside @polvo/db: add a repository or usecase function there.",
  },
  {
    selector: `ImportExpression[source.value=${DRIVER_SPECIFIER}]`,
    message: "Only @polvo/db loads a database driver: go through its repositories and usecases.",
  },
  {
    selector: `CallExpression > Literal.arguments:first-child[value=${DRIVER_SPECIFIER}]`,
    message: "Only @polvo/db loads a database driver (require, createRequire): go through its repositories and usecases.",
  },
  {
    selector: `Literal[value=${DRIVER_NAME}]`,
    message: "Only @polvo/db names a database driver: go through its repositories and usecases.",
  },
];
const NO_DRIVER_CALLS = [
  DB_LEVEL,
  {
    selector: "CallExpression[callee.property.name=/^(query|prepare)$/]",
    message: "Only the adapters (src/pg, src/sqlite) talk to a driver: go through the Db port and sql``.",
  },
];

// Exported for test/boundary.test.ts in packages/db, which lints probe files with it.
export const dbBoundary = [
  {
    files: ["apps/**/*.{ts,tsx}", "packages/**/*.{ts,tsx}"],
    ignores: ["packages/db/**"],
    rules: {
      "no-restricted-imports": banDrivers(ALL_DRIVERS),
      "no-restricted-syntax": NO_SQL_OUTSIDE_DB,
    },
  },
  // Production sources: no `@polvo/db/testing` (its generic row helpers bypass the repositories),
  // no `@polvo/kernel/testing` (fakes, and the launcher's internals exported for tests), and no
  // other package's testing entry. A package's own testing entry (`src/testing.ts`, `src/testing/`)
  // is test code: `@polvo/acp/testing` builds on the kernel's.
  {
    files: ["apps/*/src/**/*.{ts,tsx}", "packages/**/src/**/*.{ts,tsx}"],
    ignores: [
      "packages/db/**",
      "**/*.test.{ts,tsx}",
      "**/test/**",
      "packages/acp/src/testing.ts",
      "**/src/testing.ts",
      "**/src/testing/**",
    ],
    rules: { "no-restricted-imports": banDrivers(ALL_DRIVERS, TESTING, TESTING_PATTERNS) },
  },
  {
    files: ["packages/db/src/**/*.ts"],
    ignores: ["packages/db/src/testing.ts"],
    rules: {
      "no-restricted-imports": banDrivers(ALL_DRIVERS, TESTING, TESTING_PATTERNS),
      "no-restricted-syntax": NO_DRIVER_CALLS,
    },
  },
  {
    files: ["packages/db/src/testing.ts"],
    rules: { "no-restricted-imports": banDrivers(ALL_DRIVERS), "no-restricted-syntax": NO_DRIVER_CALLS },
  },
  {
    files: ["packages/db/src/pg/**/*.ts", "packages/db/src/testdb/**/*.ts"],
    rules: { "no-restricted-imports": banDrivers(["drizzle", "sqlite", "kysely"]), "no-restricted-syntax": "off" },
  },
  {
    files: ["packages/db/src/pg/migrate.ts"],
    rules: { "no-restricted-imports": banDrivers(["sqlite", "kysely"]) },
  },
  {
    files: ["packages/db/src/sqlite/**/*.ts"],
    rules: { "no-restricted-imports": banDrivers(["drizzle", "pg"]), "no-restricted-syntax": "off" },
  },
];

// ---------- engine areas (docs/plans/project-structure/02-engine-boundaries.spec.md) ----------
//
// The folders of packages/engine/src are areas, each in one group, and a group imports only the
// groups in its `may` (and its own, unless it is in `alone`). The core never imports a product
// area, so the product layer can leave the package. A local rule, not no-restricted-imports: it
// resolves the file an import names, fails on a folder in no group, and replaces no other rule's
// options. eslint-rules/engine-areas.test.mjs holds this list to the disk and to the real imports.
export const ENGINE_AREAS = {
  root: "packages/engine/src",
  package: "@polvo/engine",
  groups: {
    safety: ["secrets", "redact", "budget", "egress"],
    environment: ["sandbox", "isolation", "computer", "testdb"],
    core: [
      "core", "events", "routing", "approvals", "audit", "extension", "tools", "runs",
      "threads", "sessions", "intake", "recovery", "work", "compose",
      "publish.ts", "workspaces-service.ts",
    ],
    product: ["delegation", "orchestration", "proposals", "checks", "queue"],
    "harness-ops": ["harness-install", "harness-login"],
    entry: ["index.ts"],
  },
  may: {
    safety: [],
    environment: ["safety"],
    core: ["safety", "environment"],
    product: ["safety", "environment", "core"],
    "harness-ops": ["safety"],
    entry: ["safety", "environment", "core", "product", "harness-ops"],
  },
  /** Groups whose areas do not import each other either. */
  alone: ["safety"],
  /**
   * One line per accepted import (file to file, under root), with the reason. A new line is a
   * reviewed change; the test fails on a line no import needs, and on a line from the core or
   * safety (those never get one). `until`: the change that removes a temporary line; a line
   * without one stays until Sandcrab.
   */
  except: [
    // The run environment and harness operations into the core: accepted, not inverted.
    { from: "sandbox/index.ts", to: "core/context.ts", why: "EngineConfig and SpaceRuntime types; a local slice would be a second type to keep in step" },
    { from: "sandbox/index.ts", to: "core/errors.ts", why: "the engine's error type; core/errors.ts imports @polvo/base only" },
    { from: "isolation/ports.ts", to: "core/context.ts", why: "the EngineConfig type; most of isolation/ goes with Sandcrab" },
    { from: "isolation/self-test.ts", to: "core/context.ts", why: "the EngineConfig type; most of isolation/ goes with Sandcrab" },
    { from: "isolation/ports.ts", to: "runs/slots.ts", why: "the run slots' port numbers; most of isolation/ goes with Sandcrab" },
    { from: "computer/broker.ts", to: "audit/index.ts", why: "the EngineAudit type; audit/ imports one type of redact/ and nothing else" },
    { from: "testdb/index.ts", to: "runs/index.ts", why: "the EnvProvider type: testdb is an env provider for runs" },
    { from: "harness-login/file.ts", to: "runs/harness-state.ts", why: "ensureHarnessState; the ownership work in this file goes with Sandcrab" },
    { from: "harness-login/file.ts", to: "runs/untrusted-home.ts", why: "defaultHomeOps; runs/untrusted-home.ts is on Sandcrab's deleted list" },
  ],
};
export const engineAreas = [
  { files: ["packages/engine/src/**/*.ts"], rules: { "polvo/engine-areas": ["error", ENGINE_AREAS] } },
];

// ---------- package internals and the Sandcrab SDK ----------
//
// Another package is imported through its public entries, never its src/ or dist/. Only
// @polvo/launcher-sandcrab imports the Sandcrab SDK, so the kernel and everything else stay
// transport-neutral (docs/plans/sandcrab-adoption.design.md, Q12). One rule,
// @typescript-eslint/no-restricted-imports: a later block that sets it replaces these patterns, so
// such a block restates them (the web views' block below).
const INTERNALS = {
  group: ["@polvo/*/src", "@polvo/*/src/*", "@polvo/*/dist/*"],
  message: "Import from the package's public index (@polvo/<pkg>), not its internals.",
};
const SANDCRAB_SDK = {
  group: ["@sandcrab/*", "@sandcrab/*/**"],
  message: "Only @polvo/launcher-sandcrab imports the Sandcrab SDK: start a process through a Launcher.",
};
const restrictImports = (...patterns) => ["error", { patterns }];
// Exported for eslint-rules/index.test.mjs, which lints probe files with it.
export const sandcrabBoundary = [
  { rules: { "@typescript-eslint/no-restricted-imports": restrictImports(INTERNALS, SANDCRAB_SDK) } },
  {
    files: ["packages/launcher-sandcrab/**/*.ts"],
    rules: { "@typescript-eslint/no-restricted-imports": restrictImports(INTERNALS) },
  },
];

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "**/build/**",
      "**/*.d.ts",
      "**/coverage/**",
      "docs/design/**",
      "**/.turbo/**",
      "**/.polvo/**",
      "**/playwright-report/**",
      "**/test-results/**",
      "**/.playwright/**",
      "**/.claude/worktrees/**",
      // vendored polvera character engine: a verbatim copy, not ours to lint
      "packages/ui/src/components/Polvera/vendor/**",
      "apps/web/public/**",
    ],
  },

  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,

  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/no-misused-promises": ["error", { checksVoidReturn: false }],
      "@typescript-eslint/only-throw-error": [
        "error",
        { allowThrowingUnknown: true, allowThrowingAny: true },
      ],
      "@typescript-eslint/require-await": "error",
      "@typescript-eslint/no-non-null-assertion": "off",
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none" },
      ],
      "@typescript-eslint/restrict-template-expressions": [
        "warn",
        { allowNumber: true, allowBoolean: true },
      ],
      "@typescript-eslint/no-unsafe-assignment": "warn",
      "@typescript-eslint/no-unsafe-member-access": "warn",
      "@typescript-eslint/no-unsafe-call": "warn",
      "@typescript-eslint/no-unsafe-return": "warn",
      "@typescript-eslint/no-unsafe-argument": "warn",
      "no-console": "off",
      "no-debugger": "error",
    },
  },

  // Cross-package imports go through the package's public index only; the Sandcrab SDK only in
  // its adapter package.
  ...sandcrabBoundary,

  // Browser apps, the UI lib and the character engine: browser globals + hooks rules.
  {
    files: [
      "apps/web/**/*.{ts,tsx}",
      "apps/www/**/*.{ts,tsx}",
      "packages/ui/**/*.{ts,tsx}",
      "packages/character/**/*.{ts,tsx}",
    ],
    languageOptions: {
      globals: { ...globals.browser },
    },
    plugins: {
      "react-hooks": reactHooks,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
    },
  },

  // The mock server is a transport detail: only src/api/transport.ts (and src/mock itself, tests)
  // may load it. Views never import it, so the build drops it when VITE_MOCK is off.
  // Restates the package-internals and Sandcrab patterns: overriding a rule replaces its options.
  {
    files: [
      "apps/web/src/routes/**/*.{ts,tsx}",
      "apps/web/src/components/**/*.{ts,tsx}",
      "apps/web/src/layout/**/*.{ts,tsx}",
    ],
    rules: {
      "@typescript-eslint/no-restricted-imports": restrictImports(INTERNALS, SANDCRAB_SDK, {
        group: ["**/mock", "**/mock/*", "**/mock/**"],
        message: "Views never import the mock. Go through src/api; the transport switch picks mock or real.",
      }),
    },
  },

  // Node packages/apps.
  {
    files: ["apps/api/**/*.ts", "packages/**/*.ts"],
    ignores: ["packages/ui/**", "packages/character/**"],
    languageOptions: {
      globals: { ...globals.node },
    },
  },

  // Config files, tests and tooling sit outside the build tsconfigs: skip type-aware rules.
  {
    files: ["**/*.config.{ts,js,mjs}", "**/*.mjs", "vitest.shared.ts", "eslint-rules/**/*.js"],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: {
      globals: { ...globals.node },
    },
  },

  ...healthRatchet,
  ...healthPolicy,
  ...dbBoundary,
  ...engineAreas,
);
