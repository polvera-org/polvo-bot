// The database boundary. The package's public surface hands out no database: no export of
// `@polvo/db`, `/github` or `/research` is, takes or returns a connection, a query or a driver
// object (read from the TypeScript program, the way a consumer's compiler sees it). And the lint
// half (eslint.config.js `dbBoundary`, scripts/db-boundary.mjs) catches the ways around it.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { ESLint } from "eslint";
import type { Linter } from "eslint";
import tseslint from "typescript-eslint";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ENTRIES = ["index", "github", "research"].map((e) =>
  fileURLToPath(new URL(`../src/${e}.ts`, import.meta.url)),
);
const FLAGS = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.InTypeAlias;
/** Internal types that must not appear in a public signature. */
const HANDLES = /\b(Db|Sql|Adapter|PoolClient|Pool|ClientBase|DatabaseSync|NodePgDatabase)\b/;

function surface(): { name: string; type: string }[] {
  const program = ts.createProgram(ENTRIES, {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    target: ts.ScriptTarget.ES2022,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
  });
  const checker = program.getTypeChecker();
  const out: { name: string; type: string }[] = [];
  for (const file of ENTRIES) {
    const mod = checker.getSymbolAtLocation(program.getSourceFile(file)!)!;
    for (const sym of checker.getExportsOfModule(mod)) {
      const target = sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
      const decl = target.valueDeclaration ?? target.declarations?.[0];
      if (!decl) continue;
      const type = checker.getTypeOfSymbolAtLocation(target, decl);
      // A function's resolved signatures (the public forms are mapped types over `(db, …)`
      // functions: their own text still names `Db`, the signature a caller sees must not).
      const sigs = type.getCallSignatures();
      const text = sigs.length
        ? sigs.map((sig) => checker.signatureToString(sig, undefined, FLAGS)).join(" | ")
        : checker.typeToString(type, undefined, FLAGS);
      out.push({ name: sym.name, type: text });
    }
  }
  return out;
}

describe("the public surface", () => {
  /*
   * The surface check builds a TypeScript program over everything the package imports (about 900
   * files, most of them drizzle and kysely types): CPU only, nothing to wait on but the compiler.
   * Measured 2026-12-07: 2.2 s idle, 12 s on 4 cores with 6 busy loops beside it, 24 s on a ninth
   * of one core. The check host runs it in a CPU quota shared by overcommitted jobs, where it went
   * past 60 s. Three minutes holds that load, and hides no hang: the check is synchronous.
   */
  it("exports no handle, query or driver type, and no function that takes or returns one", () => {
    const exports = surface();
    expect(exports.length).toBeGreaterThan(100);
    const leaks = exports.filter((e) => HANDLES.test(e.name) || HANDLES.test(e.type));
    expect(leaks).toEqual([]);
  }, 180_000);
});

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** The rule messages for `code` as if it were `file` (relative to the repo root). */
async function lint(code: string, file: string): Promise<string[]> {
  const { dbBoundary } = (await import(pathToFileURL(join(ROOT, "eslint.config.js")).href)) as {
    dbBoundary: Linter.Config[];
  };
  const eslint = new ESLint({
    cwd: ROOT,
    overrideConfigFile: true,
    overrideConfig: [
      { files: ["**/*.ts"], languageOptions: { parser: tseslint.parser } },
      ...dbBoundary,
    ],
  });
  const [res] = await eslint.lintText(code, { filePath: join(ROOT, file) });
  return res!.messages.map((m) => `${m.ruleId}: ${m.message}`);
}

const ENGINE_SRC = "packages/engine/src/boundary-probe.ts";
const ENGINE_TEST = "packages/engine/test/boundary-probe.test.ts";

describe("the boundary lint", () => {
  it.each([
    ["a dynamic import", `export const load = () => import("pg");`],
    ["a dynamic import of a subpath", `export const load = () => import("drizzle-orm/pg-core");`],
    ["require", `export const sqlite: unknown = require("node:sqlite");`],
    [
      "createRequire",
      `import { createRequire } from "node:module";\nexport const db: unknown = createRequire(import.meta.url)("pg");`,
    ],
    [
      "a driver name in a variable",
      `const m = "node:sqlite";\nexport const load = () => import(m);`,
    ],
    [
      "SQL in a variable",
      `const q = "SELECT id FROM agents";\nexport const f = (db: { prepare(s: string): unknown }) => db.prepare(q);`,
    ],
    ["SQL in a template variable", "const q = `UPDATE agents SET name = ${1}`;\nexport { q };"],
    ...[
      "select id, name from agents where id = ?",
      "select * from agents",
      "SELECT id FROM agents",
      "select id as agent_id from agents",
      "SELECT count(*) AS n FROM spaces",
      "INSERT INTO agents (id) VALUES (?)",
      "DELETE FROM agents WHERE id = ?",
      "DELETE FROM agents",
      "WITH t AS (SELECT 1) SELECT * FROM t",
      "CREATE TABLE probe (id TEXT)",
      "BEGIN IMMEDIATE",
      "BEGIN;",
    ].map((q): [string, string] => [
      `SQL "${q}" in a variable`,
      `const q = ${JSON.stringify(q)};\nexport { q };`,
    ]),
    ["SQL in a call", `export const f = (db: { exec(s: string): void }) => db.exec("COMMIT");`],
    [
      "an INSERT template in a call",
      "declare function run(q: string): void;\nexport const f = (t: string) => run(`INSERT INTO ${t} (id) VALUES (1)`);",
    ],
    ["Kysely", `import { Kysely } from "kysely";\nexport { Kysely };`],
    ["@polvo/db/testing in production code", `export { selectRows } from "@polvo/db/testing";`],
    [
      "@polvo/kernel/testing in production code",
      `export { dropPrivileges, spawnHarness } from "@polvo/kernel/testing";`,
    ],
    ["@polvo/pages/testing in production code", `export { memoryPages } from "@polvo/pages/testing";`],
    ["a plugin's testing entry in production code", `export { fakeSlack } from "@polvo/plugin-slack/testing";`],
  ])("flags %s outside @polvo/db", async (_what, code) => {
    expect(await lint(code, ENGINE_SRC)).toEqual(
      expect.arrayContaining([expect.stringMatching(/^no-restricted-(syntax|imports): /)]),
    );
  });

  it("flags a testing entry once, with its own message where it has one", async () => {
    expect(await lint(`export { selectRows } from "@polvo/db/testing";`, ENGINE_SRC)).toEqual([
      expect.stringMatching(/^no-restricted-imports: '@polvo\/db\/testing' import is restricted .*repositories and usecases/),
    ]);
    expect(await lint(`export { fakeSlack } from "@polvo/plugin-slack/testing";`, "apps/api/src/probe.ts")).toEqual([
      expect.stringMatching(/^no-restricted-imports: .*testing entry is for tests/),
    ]);
    expect(await lint(`export { memoryPages } from "@polvo/pages/testing";`, "packages/db/src/probe.ts")).toEqual([
      expect.stringMatching(/^no-restricted-imports: .*testing entry is for tests/),
    ]);
  });

  it.each([
    ["@polvo/db/testing in a test", `export { selectRows } from "@polvo/db/testing";`, ENGINE_TEST],
    ["@polvo/pages/testing in a test", `export { memoryPages } from "@polvo/pages/testing";`, ENGINE_TEST],
    [
      "@polvo/kernel/testing in a testing folder",
      `export { createFakeLauncher } from "@polvo/kernel/testing";`,
      "packages/plugins/slack/src/testing/index.ts",
    ],
    [
      "@polvo/db/testing in a package's testing entry",
      `export { selectRows } from "@polvo/db/testing";`,
      "packages/pages/src/testing.ts",
    ],
    ["@polvo/kernel/testing in a test", `export { createFakeHarness } from "@polvo/kernel/testing";`, ENGINE_TEST],
    [
      "@polvo/kernel/testing in a package's own testing entry",
      `export { FAKE_ACP_PATH } from "@polvo/kernel/testing";`,
      "packages/acp/src/testing.ts",
    ],
    ...[
      "Select the folder from the list",
      "select the folder from the list",
      "select a file from your computer",
      "Select one, or both",
      "Select name, then press enter",
      "Delete from your library?",
      "Insert into the doc",
      "Update profile set up",
      "Begin;",
      "Begin when ready",
      "with conflicts",
      "Create table of contents",
      "git update-ref refs/heads/main",
      "commit",
      "rollback",
      "begin",
    ].map((t): [string, string, string] => [
      `UI copy "${t}"`,
      `const s = ${JSON.stringify(t)};\nexport const f = (say: (s: string) => void) => say(${JSON.stringify(t)});\nexport { s };`,
      ENGINE_SRC,
    ]),
    [
      "a package that only starts like a driver",
      `export const load = () => import("pg-boss");`,
      ENGINE_SRC,
    ],
  ])("lets %s through", async (_what, code, file) => {
    expect(await lint(code, file)).toEqual([]);
  });
});

describe("scripts/db-boundary.mjs", () => {
  it("finds a driver loaded in any form, in any package but @polvo/db", async () => {
    const { scanSources } = (await import(
      pathToFileURL(join(ROOT, "scripts/db-boundary.mjs")).href
    )) as { scanSources: (root: string) => { file: string; line: number }[] };
    const root = mkdtempSync(join(tmpdir(), "polvo-boundary-"));
    try {
      const put = (rel: string, text: string) => {
        mkdirSync(join(root, rel, ".."), { recursive: true });
        writeFileSync(join(root, rel), text);
      };
      put("packages/db/package.json", JSON.stringify({ name: "@polvo/db" }));
      put("packages/db/src/ok.ts", `import { DatabaseSync } from "node:sqlite";`);
      put("packages/x/package.json", JSON.stringify({ name: "@polvo/x" }));
      put(
        "packages/x/src/a.ts",
        [
          `const a = await import("pg");`,
          `const b = createRequire(import.meta.url)("node:sqlite");`,
          `const c = require('drizzle-orm/pg-core');`,
          `const d = "sqlite-vec";`,
          `const e = "pg-boss";`,
          `const f = "a pg string";`,
        ].join("\n"),
      );
      put("packages/x/node_modules/pg/index.js", `require("pg")`);
      expect(scanSources(root).map((h) => `${h.file}:${h.line}`)).toEqual([
        "packages/x/src/a.ts:1",
        "packages/x/src/a.ts:2",
        "packages/x/src/a.ts:3",
        "packages/x/src/a.ts:4",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
