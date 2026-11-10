import { randomBytes, randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  CredentialDecryptError,
  MASTER_KEY_ENV,
  bagOf,
  gitAuthOf,
  hintFor,
  hintsOf,
  masterKeyFromEnv,
  openSecrets,
  parseMasterKey,
  sealSecrets,
  secretOf,
  secretStrings,
} from "../../src/index.js";

// Generated per run; nothing here is a stored or realistic secret.
const master = () => randomBytes(32);
const binding = () => ({ spaceId: randomUUID(), credentialId: randomUUID() });

describe("envelope encryption", () => {
  it("round-trips and never stores plaintext", () => {
    const key = master();
    const b = binding();
    const sealed = sealSecrets(key, b, { value: "fake-value-for-crypto" });
    expect(sealed.ciphertext.toString("utf8")).not.toContain("fake-value-for-crypto");
    expect(sealed.iv).toHaveLength(12);
    expect(sealed.authTag).toHaveLength(16);
    expect(openSecrets(key, b, sealed)).toEqual({ value: "fake-value-for-crypto" });
  });

  it("uses a fresh IV per write", () => {
    const key = master();
    const b = binding();
    const one = sealSecrets(key, b, { value: "same" });
    const two = sealSecrets(key, b, { value: "same" });
    expect(one.iv.equals(two.iv)).toBe(false);
    expect(one.ciphertext.equals(two.ciphertext)).toBe(false);
  });

  it("is bound to its space, its row and its key", () => {
    const key = master();
    const b = binding();
    const sealed = sealSecrets(key, b, { value: "bound" });
    expect(() => openSecrets(key, { ...b, spaceId: randomUUID() }, sealed)).toThrow(
      CredentialDecryptError,
    );
    expect(() => openSecrets(key, { ...b, credentialId: randomUUID() }, sealed)).toThrow(
      CredentialDecryptError,
    );
    expect(() => openSecrets(master(), b, sealed)).toThrow(CredentialDecryptError);
    const tampered = { ...sealed, ciphertext: Buffer.from(sealed.ciphertext) };
    tampered.ciphertext[0] = tampered.ciphertext[0]! ^ 1;
    expect(() => openSecrets(key, b, tampered)).toThrow(CredentialDecryptError);
    expect(() => openSecrets(key, b, { ...sealed, keyVersion: 2 })).toThrow(CredentialDecryptError);
  });

  it("drops unknown fields from the bag", () => {
    const key = master();
    const b = binding();
    const sealed = sealSecrets(key, b, { value: "v", extra: "x" } as never);
    expect(openSecrets(key, b, sealed)).toEqual({ value: "v" });
  });

  it("parses the master key without echoing a bad one", () => {
    expect(parseMasterKey("ab".repeat(32))).toHaveLength(32);
    const bad = "not-a-key-but-should-not-be-echoed";
    try {
      parseMasterKey(bad);
      expect.unreachable();
    } catch (e) {
      expect(String(e)).not.toContain(bad);
    }
    expect(masterKeyFromEnv({})).toBeNull();
    expect(masterKeyFromEnv({ [MASTER_KEY_ENV]: "cd".repeat(32) })).toHaveLength(32);
  });
});

describe("secret values", () => {
  it("converts between SecretValue and the stored bag", () => {
    expect(secretOf("token", bagOf({ type: "token", value: "t" }))).toEqual({
      type: "token",
      value: "t",
    });
    expect(secretOf("basic", bagOf({ type: "basic", username: "u", password: "p" }))).toEqual({
      type: "basic",
      username: "u",
      password: "p",
    });
    expect(() => secretOf("custom", { value: "x" })).toThrow(/cannot be used/);
    expect(() => secretOf("ssh_key", {})).toThrow(/no secret/);
  });

  it("gives git auth for host actions", () => {
    expect(gitAuthOf({ type: "token", value: "t" }, {})).toEqual({
      kind: "token",
      username: "x-access-token",
      token: "t",
    });
    expect(gitAuthOf({ type: "api_key", value: "t" }, { username: "bot" })).toEqual({
      kind: "token",
      username: "bot",
      token: "t",
    });
    expect(gitAuthOf({ type: "basic", username: "u", password: "p" }, {})).toEqual({
      kind: "token",
      username: "u",
      token: "p",
    });
    expect(gitAuthOf({ type: "ssh_key", privateKey: "k" }, { knownHosts: "h" })).toEqual({
      kind: "ssh_key",
      privateKey: "k",
      knownHosts: "h",
    });
  });

  it("lists the strings the redactor must know, never the user name", () => {
    const key = `-----BEGIN OPENSSH PRIVATE KEY-----\n${"FAKELINE".repeat(3)}\nshort\n-----END OPENSSH PRIVATE KEY-----`;
    expect(secretStrings({ username: "someuser", password: "fake-pw-1" })).toEqual(["fake-pw-1"]);
    expect(secretStrings({ privateKey: key })).toEqual([key, "FAKELINE".repeat(3)]);
  });

  it("hints only long values, with a known vendor prefix when enough stays hidden", () => {
    expect(hintFor("short")).toBeUndefined();
    expect(hintFor(`sk-or-v1-${"0".repeat(20)}9f2c`)).toBe("sk-or-v1-…9f2c");
    expect(hintFor(`${"z".repeat(24)}ab12`)).toBe("…ab12");
    expect(hintsOf({ password: "a".repeat(40) })).toEqual({});
  });
});
