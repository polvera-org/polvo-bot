// The package's public surface hands out no database: no export of `@polvo/db`, `/github` or
// `/research` is, takes or returns a connection, a query or a driver object. Read from the
// TypeScript program, the way a consumer's compiler sees it.
import { fileURLToPath } from "node:url";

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
  it("exports no handle, query or driver type, and no function that takes or returns one", () => {
    const exports = surface();
    expect(exports.length).toBeGreaterThan(100);
    const leaks = exports.filter((e) => HANDLES.test(e.name) || HANDLES.test(e.type));
    expect(leaks).toEqual([]);
  }, 60_000);
});
