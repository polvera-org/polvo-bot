// `polvo export-settings` / `polvo import-settings` on SQLite: the file is new and 0600, an
// existing file is never overwritten, the import opens a credential with this instance's key
// first (a different key writes nothing), and an import into an instance with users is refused.
// The round trips across backends are packages/db's (test/settings.test.ts).
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  createCredential,
  getCredentialSecret,
  hasAnyUser,
  listSpaces,
  openDatabase,
  provisionSpace,
  updateCredential,
} from "@polvo/db";
import { createTestUser } from "@polvo/db/testing";
import { openSecrets, sealSecrets } from "@polvo/engine";
import { afterAll, describe, expect, it } from "vitest";

import { main } from "../src/ops/cli.js";

const KEY = randomBytes(32).toString("hex");
const OTHER_KEY = randomBytes(32).toString("hex");
const root = mkdtempSync(path.join(tmpdir(), "polvo-cli-settings-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const dirOf = (name: string) => path.join(root, name);
const envOf = (name: string, key = KEY) => ({ POLVO_DB: `sqlite:${dirOf(name)}`, CREDENTIALS_MASTER_KEY: key });

async function run(argv: string[], env: Record<string, string>) {
  const lines: string[] = [];
  const out = { log: (m: string) => lines.push(m), error: (m: string) => lines.push(m) };
  const code = await main(argv, env, { out });
  return { code, text: lines.join("\n") };
}

describe("polvo export-settings / import-settings", () => {
  const file = path.join(root, "settings.json");
  let spaceId = "";
  let credentialId = "";

  it("exports to a new file only its owner can read", async () => {
    const db = openDatabase({ kind: "sqlite", dir: dirOf("source") });
    try {
      const ownerUserId = await createTestUser({ email: "owner@test.invalid" });
      const space = await provisionSpace({ name: "Home", slug: "home", ownerUserId });
      spaceId = space.id;
      // The ciphertext is bound to the row's id, which the repository picks: seal once it exists.
      const blank = { ciphertext: Buffer.alloc(1), iv: Buffer.alloc(12), authTag: Buffer.alloc(16) };
      const cred = await createCredential(space, { label: "GitHub", type: "token", secretFields: ["value"], ...blank });
      credentialId = cred.id;
      const sealed = sealSecrets(Buffer.from(KEY, "hex"), { spaceId, credentialId }, { value: "ghp_secret" });
      await updateCredential(space, credentialId, sealed);
    } finally {
      await db.close();
    }

    const res = await run(["export-settings", file], envOf("source"));
    expect(res.code, res.text).toBe(0);
    expect(res.text).toContain("1 user, 1 space");
    expect(res.text).toContain("password hashes and encrypted credentials");
    expect(statSync(file).mode & 0o777).toBe(0o600);

    const again = await run(["export-settings", file], envOf("source"));
    expect(again.code).toBe(1);
    expect(again.text).toContain("already exists");
  });

  it("refuses a key that cannot open the credentials, and writes nothing", async () => {
    const res = await run(["import-settings", file], envOf("wrong-key", OTHER_KEY));
    expect(res.code).toBe(1);
    expect(res.text).toContain("CREDENTIALS_MASTER_KEY cannot open");
    const db = openDatabase({ kind: "sqlite", dir: dirOf("wrong-key") });
    try {
      expect(await hasAnyUser()).toBe(false);
    } finally {
      await db.close();
    }
  });

  it("imports into a new instance with the same key; the secret opens there", async () => {
    const res = await run(["import-settings", file], envOf("target"));
    expect(res.code, res.text).toBe(0);
    expect(res.text).toMatch(/Imported 1 user and 1 space \(.*credentials 1/);
    const db = openDatabase({ kind: "sqlite", dir: dirOf("target") });
    try {
      const space = (await listSpaces())[0]!;
      expect(space.id).toBe(spaceId);
      const secret = await getCredentialSecret(space, credentialId);
      expect(secret).not.toBeNull();
      const bag = openSecrets(Buffer.from(KEY, "hex"), { spaceId, credentialId }, secret!);
      expect(bag.value).toBe("ghp_secret");
    } finally {
      await db.close();
    }
  });

  it("refuses an instance that already has users", async () => {
    const res = await run(["import-settings", file], envOf("target"));
    expect(res.code).toBe(1);
    expect(res.text).toContain("new, empty instance");
  });

  it("says what is wrong with a file that is not a bundle", async () => {
    const bad = path.join(root, "bad.json");
    writeFileSync(bad, "not json");
    const res = await run(["import-settings", bad], envOf("bad"));
    expect(res.code).toBe(1);
    expect(res.text).toContain("is not JSON");
    const usage = await run(["import-settings"], envOf("bad"));
    expect(usage.code).toBe(2);
  });
});
