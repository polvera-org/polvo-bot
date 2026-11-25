/**
 * The one query builder of this package: a tagged template that keeps values out of the text.
 * `sql\`… ${v} …\`` binds `v` as a parameter; a nested `Sql` is inlined; `sql.id(name)` is the only
 * way to put an identifier in, and it is validated and quoted. There is no raw escape hatch.
 * `render` turns a query into text and parameters for one dialect: `$1, $2, …` for Postgres,
 * `?` for SQLite. Internal to `@polvo/db`: never exported from the package index.
 */

import { DbError } from "./db-error.js";

export type Dialect = "pg" | "sqlite";

const IDENT_RE = /^[a-z_][a-z0-9_]*$/;

class Ident {
  constructor(readonly name: string) {}
}

export class Sql {
  constructor(
    readonly strings: readonly string[],
    readonly values: readonly unknown[],
  ) {
    if (strings.length !== values.length + 1) throw new DbError("invalid", "sql: malformed template");
  }
}

function tag(strings: TemplateStringsArray, ...values: unknown[]): Sql {
  return new Sql([...strings], values);
}

const COMMA = new Sql([", "], []);
const NULL_LIST = new Sql(["(NULL)"], []);

/** `parts` separated by `sep` (default `, `). No parts: an empty fragment. */
function join(parts: readonly Sql[], sep: Sql = COMMA): Sql {
  const values: unknown[] = [];
  parts.forEach((p, i) => {
    if (i > 0) values.push(sep);
    values.push(p);
  });
  return new Sql(new Array<string>(values.length + 1).fill(""), values);
}

/** `(v1, v2, …)` with every item bound. Empty: `(NULL)`, so `x IN (NULL)` matches nothing. */
function list(items: readonly unknown[]): Sql {
  if (items.length === 0) return NULL_LIST;
  const strings = ["(", ...new Array<string>(items.length - 1).fill(", "), ")"];
  return new Sql(strings, items);
}

/** A quoted identifier. Throws unless `name` is lower-case letters, digits and `_`. */
function id(name: string): Ident {
  if (!IDENT_RE.test(name)) throw new DbError("invalid", `sql: invalid identifier: ${name}`);
  return new Ident(name);
}

export const sql = Object.assign(tag, { join, in: list, id });

/** Text and parameters of `q` for `dialect`. An `undefined` value is a bug and throws. */
export function render(q: Sql, dialect: Dialect): { text: string; params: unknown[] } {
  let text = "";
  const params: unknown[] = [];
  const walk = (s: Sql): void => {
    s.strings.forEach((str, i) => {
      text += str;
      if (i === s.values.length) return;
      const v = s.values[i];
      if (v instanceof Sql) walk(v);
      else if (v instanceof Ident) text += `"${v.name}"`;
      else if (v === undefined) throw new DbError("invalid", `sql: undefined value for parameter ${params.length + 1}`);
      else {
        params.push(v);
        text += dialect === "pg" ? `$${params.length}` : "?";
      }
    });
  };
  walk(q);
  return { text, params };
}
