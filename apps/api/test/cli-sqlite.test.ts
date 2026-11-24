// The `polvo` CLI on a SQLite directory the server holds: one line saying what to do, not a stack.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { openDatabase } from "@polvo/db";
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
});
