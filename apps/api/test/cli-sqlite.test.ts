// The `polvo` CLI on a SQLite directory the server holds: one line saying what to do, not a stack.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { hasAnyUser, openDatabase } from "@polvo/db";
import { describe, expect, it } from "vitest";

import { main } from "../src/ops/cli.js";

describe("polvo CLI on SQLite", () => {
  it("says the server holds the database and how to go on", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "polvo-cli-"));
    // The running server: this process holds the directory's lock.
    const server = openDatabase({ kind: "sqlite", dir });
    try {
      const lines: string[] = [];
      const out = { log: (m: string) => lines.push(m), error: (m: string) => lines.push(m) };
      const code = await main(["migrate"], { POLVO_DB: `sqlite:${dir}` }, { out });
      expect(code).toBe(1);
      expect(lines.join("\n")).toMatch(
        new RegExp(`polvo server \\(pid ${process.pid}\\) has this SQLite database open.*Stop the server, run "polvo migrate" again`),
      );
    } finally {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("db-backup copies while the server runs; db-restore needs it stopped and moves the old one aside", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "polvo-cli-"));
    const dir = path.join(root, "db");
    const env = { POLVO_DB: `sqlite:${dir}` };
    const lines: string[] = [];
    const out = { log: (m: string) => lines.push(m), error: (m: string) => lines.push(m) };
    try {
      const server = openDatabase({ kind: "sqlite", dir });
      try {
        const code = await main(["db-backup", path.join(root, "b")], env, { out });
        expect(code, lines.join("\n")).toBe(0);
        expect(lines.pop()).toMatch(/^Copied 1 database file to /);
        // The same folder twice: refused, with the reason.
        expect(await main(["db-backup", path.join(root, "b")], env, { out })).toBe(1);
        expect(lines.pop()).toMatch(/already exists/);
        expect(await main(["db-restore", path.join(root, "b")], env, { out })).toBe(1);
        expect(lines.pop()).toMatch(/Stop the server, run "polvo db-restore" again/);
      } finally {
        await server.close();
      }
      const restored = await main(["db-restore", path.join(root, "b")], env, { out });
      expect(restored, lines.join("\n")).toBe(0);
      expect(lines.join("\n")).toMatch(/The database as it was is in .*db\.before-restore-/);
      const back = openDatabase({ kind: "sqlite", dir });
      try {
        expect(await hasAnyUser()).toBe(false);
      } finally {
        await back.close();
      }
      expect(existsSync(path.join(root, "b", "manifest.json"))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("db-backup and db-restore refuse Postgres and a missing folder argument", async () => {
    const lines: string[] = [];
    const out = { log: (m: string) => lines.push(m), error: (m: string) => lines.push(m) };
    expect(await main(["db-backup", "/x"], { POLVO_DB: "postgres://u@h/d" }, { out })).toBe(2);
    expect(lines.pop()).toMatch(/is for a SQLite database; this one is Postgres/);
    expect(await main(["db-restore"], { POLVO_DB: "sqlite:/x" }, { out })).toBe(2);
    expect(lines.pop()).toMatch(/Say which folder/);
  });
});
