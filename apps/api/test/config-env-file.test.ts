// The ops CLI's `.env` merge (`bin/polvo.mjs` → `src/ops/env-file.ts`): the shell always wins, and
// the database pair comes from one source as a whole.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { envFileEntries, loadEnvFile } from "../src/ops/env-file.js";

const FILE = {
  POLVO_DB: "postgres://file@db/polvo",
  DATABASE_URL: "postgres://file-legacy@db/polvo",
  POLVO_DATA_DIR: "/srv/polvo",
  CREDENTIALS_MASTER_KEY: "ab".repeat(32),
};

describe("envFileEntries", () => {
  it("an empty shell takes everything from the file", () => {
    expect(envFileEntries({}, FILE)).toEqual(FILE);
  });

  it("never overwrites a variable the shell set, even to nothing", () => {
    expect(envFileEntries({ POLVO_DATA_DIR: "/mine", CREDENTIALS_MASTER_KEY: "" }, FILE)).toEqual({
      POLVO_DB: FILE.POLVO_DB,
      DATABASE_URL: FILE.DATABASE_URL,
    });
  });

  it.each(["POLVO_DB", "DATABASE_URL"])("the shell's %s keeps the whole database pair from the file, and the rest still comes", (name) => {
    const shell = { [name]: "postgres://shell@db/polvo" };
    const got = envFileEntries(shell, FILE);
    expect(got).not.toHaveProperty("POLVO_DB");
    expect(got).not.toHaveProperty("DATABASE_URL");
    // Before, the CLI lost these whenever the shell named a database.
    expect(got).toEqual({ POLVO_DATA_DIR: FILE.POLVO_DATA_DIR, CREDENTIALS_MASTER_KEY: FILE.CREDENTIALS_MASTER_KEY });
  });

  it("a blank database variable in the shell does not count as a database", () => {
    const got = envFileEntries({ DATABASE_URL: " " }, { POLVO_DB: FILE.POLVO_DB });
    expect(got).toEqual({ POLVO_DB: FILE.POLVO_DB });
  });
});

describe("loadEnvFile", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "polvo-env-file-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("reads the file when it exists and sets only what the merge allows", () => {
    const file = path.join(dir, ".env");
    writeFileSync(file, `# a comment\nPOLVO_DB=${FILE.POLVO_DB}\nPOLVO_DATA_DIR="/srv/polvo"\nPOLVO_LOG_LEVEL=debug\n`);
    const env: Record<string, string | undefined> = { DATABASE_URL: "postgres://shell@db/polvo", POLVO_LOG_LEVEL: "warn" };
    expect(loadEnvFile(env, file)).toEqual(["POLVO_DATA_DIR"]);
    expect(env).toEqual({ DATABASE_URL: "postgres://shell@db/polvo", POLVO_LOG_LEVEL: "warn", POLVO_DATA_DIR: "/srv/polvo" });
  });

  it("no file: nothing changes", () => {
    const env = { A: "1" };
    expect(loadEnvFile(env, path.join(dir, "missing.env"))).toEqual([]);
    expect(env).toEqual({ A: "1" });
  });
});
