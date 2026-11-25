import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { arr, bool, json, nullable, ts } from "../src/codec.js";
import { DbError, dbConfigFrom, describeDb, implicitSqliteWarning } from "../src/index.js";
import { render, sql } from "../src/sql.js";

describe("sql tag", () => {
  it("binds values as parameters, never in the text", () => {
    const evil = "x'; DROP TABLE runs; --";
    const q = sql`SELECT * FROM runs WHERE id = ${evil} AND n > ${3}`;
    expect(render(q, "pg")).toEqual({
      text: "SELECT * FROM runs WHERE id = $1 AND n > $2",
      params: [evil, 3],
    });
    expect(render(q, "sqlite").text).toBe("SELECT * FROM runs WHERE id = ? AND n > ?");
  });

  it("inlines nested fragments and numbers parameters across them", () => {
    const where = sql`status = ${"done"}`;
    const q = sql`SELECT 1 FROM runs WHERE id = ${"a"} AND ${where} LIMIT ${10}`;
    expect(render(q, "pg")).toEqual({
      text: "SELECT 1 FROM runs WHERE id = $1 AND status = $2 LIMIT $3",
      params: ["a", "done", 10],
    });
  });

  it("join and in", () => {
    const sets = sql.join([sql`a = ${1}`, sql`b = ${2}`]);
    expect(render(sql`UPDATE t SET ${sets}`, "pg").text).toBe("UPDATE t SET a = $1, b = $2");
    expect(render(sql.join([sql`x`, sql`y`], sql` AND `), "pg").text).toBe("x AND y");
    expect(render(sql.join([]), "pg").text).toBe("");
    expect(render(sql`id IN ${sql.in(["a", "b"])}`, "sqlite")).toEqual({
      text: "id IN (?, ?)",
      params: ["a", "b"],
    });
    expect(render(sql`id IN ${sql.in([])}`, "pg")).toEqual({ text: "id IN (NULL)", params: [] });
  });

  it("quotes valid identifiers and rejects the rest", () => {
    expect(render(sql`SELECT * FROM ${sql.id("space_ab12")}.runs`, "pg").text).toBe(
      'SELECT * FROM "space_ab12".runs',
    );
    expect(() => sql.id('a"; DROP')).toThrow(/invalid identifier/);
    expect(() => sql.id("Runs")).toThrow(/invalid identifier/);
    expect(() => sql.id("Runs")).toThrow(DbError);
  });

  it("refuses undefined (a missing field is a bug, not NULL)", () => {
    expect(() => render(sql`x = ${undefined}`, "pg")).toThrow(/undefined value for parameter 1/);
  });
});

describe("codecs", () => {
  const at = new Date("2026-01-02T03:04:05.006Z");

  it("timestamps: Date on pg, fixed-width ISO text on sqlite", () => {
    expect(ts.enc(at, "pg")).toBe(at);
    expect(ts.enc(at, "sqlite")).toBe("2026-01-02T03:04:05.006Z");
    expect(ts.dec("2026-01-02T03:04:05.006Z", "sqlite").getTime()).toBe(at.getTime());
    expect(ts.dec(at, "pg")).toBe(at);
    const later = new Date("2026-01-02T03:04:05.100Z");
    expect(String(ts.enc(at, "sqlite")) < String(ts.enc(later, "sqlite"))).toBe(true);
  });

  it("booleans, json, arrays, null", () => {
    expect(bool.enc(true, "sqlite")).toBe(1);
    expect(bool.enc(false, "pg")).toBe(false);
    expect(bool.dec(1, "sqlite")).toBe(true);
    expect(bool.dec(0, "sqlite")).toBe(false);
    const j = json<{ a: number[] }>();
    expect(j.enc({ a: [1] }, "pg")).toBe('{"a":[1]}');
    expect(j.dec('{"a":[1]}', "sqlite")).toEqual({ a: [1] });
    expect(j.dec({ a: [1] }, "pg")).toEqual({ a: [1] });
    // A jsonb string scalar arrives already parsed on pg: never parse it again.
    expect(json<string>().dec("not json", "pg")).toBe("not json");
    expect(arr.enc(["x"], "pg")).toEqual(["x"]);
    expect(arr.enc(["x"], "sqlite")).toBe('["x"]');
    expect(arr.dec('["x"]', "sqlite")).toEqual(["x"]);
    expect(nullable(ts).enc(null, "sqlite")).toBeNull();
    expect(nullable(ts).dec(null, "pg")).toBeNull();
  });
});

describe("dbConfigFrom", () => {
  it("POLVO_DB postgres or sqlite", () => {
    expect(dbConfigFrom({ POLVO_DB: "postgres://u@h/db" })).toEqual({
      kind: "postgres",
      url: "postgres://u@h/db",
    });
    expect(dbConfigFrom({ POLVO_DB: "sqlite:/var/lib/polvo/db" })).toEqual({
      kind: "sqlite",
      dir: "/var/lib/polvo/db",
    });
  });

  it("DATABASE_URL alone keeps Postgres; neither defaults to SQLite in the data dir", () => {
    expect(dbConfigFrom({ DATABASE_URL: "postgresql://h/db" })).toEqual({
      kind: "postgres",
      url: "postgresql://h/db",
    });
    expect(dbConfigFrom({ POLVO_DATA_DIR: "/data" })).toEqual({ kind: "sqlite", dir: "/data/db" });
  });

  it("refuses both, neither without a data dir, relative and unknown values", () => {
    expect(() => dbConfigFrom({ POLVO_DB: "sqlite:/a", DATABASE_URL: "postgres://h/d" })).toThrow(
      /not both/,
    );
    expect(() => dbConfigFrom({})).toThrow(/POLVO_DATA_DIR/);
    expect(() => dbConfigFrom({ POLVO_DB: "sqlite:rel/dir" })).toThrow(/absolute/);
    expect(() => dbConfigFrom({ POLVO_DB: "mysql://h/d" })).toThrow(/postgres:\/\/ or sqlite:/);
    let thrown: unknown;
    try {
      dbConfigFrom({});
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toMatchObject({ name: "DbError", code: "config" });
  });
});

describe("the boot log's database line and warning", () => {
  it("names the backend and where, never the credentials", () => {
    expect(describeDb({ kind: "sqlite", dir: "/data/db" })).toBe("sqlite /data/db");
    const line = describeDb({ kind: "postgres", url: "postgres://polvo:s3cret@db:5432/polvo" });
    expect(line).toBe("postgres db:5432/polvo");
    expect(describeDb({ kind: "postgres", url: "not a url s3cret" })).toBe("postgres");
  });

  it("warns when SQLite is only the default and the host looks like it meant Postgres", () => {
    const data = mkdtempSync(join(tmpdir(), "polvo-data-"));
    try {
      const env = { POLVO_DATA_DIR: data };
      const cfg = dbConfigFrom(env);
      expect(implicitSqliteWarning(env, cfg)).toBeUndefined(); // a fresh install
      expect(implicitSqliteWarning({ ...env, PGHOST: "db" }, cfg)).toMatch(
        /POLVO_DB and DATABASE_URL are unset.*PGHOST is set/,
      );
      // The folders a new container's entrypoint makes: still a fresh install.
      mkdirSync(join(data, "repos"));
      mkdirSync(join(data, "untrusted", "bin"), { recursive: true });
      expect(implicitSqliteWarning(env, cfg)).toBeUndefined();
      // A file an install that ran left behind.
      writeFileSync(join(data, "repos", "HEAD"), "ref");
      expect(implicitSqliteWarning(env, cfg)).toMatch(/already holds data but no SQLite database/);
      // Explicit SQLite, or a database already there: nothing to say.
      expect(implicitSqliteWarning({ ...env, POLVO_DB: `sqlite:${join(data, "db")}` }, cfg)).toBeUndefined();
      mkdirSync(join(data, "db"));
      writeFileSync(join(data, "db", "polvo.db"), "");
      expect(implicitSqliteWarning(env, cfg)).toBeUndefined();
    } finally {
      rmSync(data, { recursive: true, force: true });
    }
  });
});
