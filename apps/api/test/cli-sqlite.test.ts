// The `polvo` CLI on a SQLite directory the server holds: one line saying what to do, not a stack.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { main } from "../src/ops/cli.js";

describe("polvo CLI on SQLite", () => {
  it("says the server holds the database and how to go on", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "polvo-cli-"));
    try {
      // The lock as a running server leaves it: its live pid (this process stands in for it).
      writeFileSync(path.join(dir, "polvo.db.lock"), String(process.pid));
      const lines: string[] = [];
      const out = { log: (m: string) => lines.push(m), error: (m: string) => lines.push(m) };
      const code = await main(["migrate"], { POLVO_DB: `sqlite:${dir}` }, { out });
      expect(code).toBe(1);
      expect(lines.join("\n")).toMatch(
        new RegExp(`polvo server \\(pid ${process.pid}\\) has this SQLite database open.*Stop the server, run "polvo migrate" again`),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
