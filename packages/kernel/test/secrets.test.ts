import { describe, expect, it } from "vitest";

import { carriesSecret, secretStringsOf } from "../src/index.js";
import { createFakeSecrets } from "../src/testing/index.js";

const TOKEN = "sk-ant-oat01-REGRESSION";

describe("fake secrets keep the store's leak guard", () => {
  it("refuses a callback that returns the secret, as the engine store does", async () => {
    const s = createFakeSecrets({ token: { type: "token", value: TOKEN } });
    await expect(s.use("token", (v) => Promise.resolve("value" in v ? v.value : ""))).rejects.toMatchObject({
      code: "secret_leak",
      message: "a secret was returned from the callback that was given it; refused",
    });
    await expect(
      s.use("token", (v) => Promise.resolve({ headers: { authorization: `Bearer ${"value" in v ? v.value : ""}` } })),
    ).rejects.toMatchObject({ code: "secret_leak" });
  });

  it("allows work done inside the callback", async () => {
    const s = createFakeSecrets({ token: { type: "token", value: TOKEN } });
    expect(await s.use("token", (v) => Promise.resolve("value" in v ? v.value.length : 0))).toBe(TOKEN.length);
    expect(s.used).toEqual(["token"]);
  });

  it("guards a password and an ssh key's lines", () => {
    expect(secretStringsOf({ type: "basic", username: "u", password: "hunter22" })).toEqual(["hunter22"]);
    const key = "-----BEGIN KEY-----\nAAAAB3NzaC1yc2EAAAADAQAB\n-----END KEY-----";
    expect(carriesSecret({ x: "AAAAB3NzaC1yc2EAAAADAQAB" }, secretStringsOf({ type: "ssh_key", privateKey: key }))).toBe(
      true,
    );
    expect(carriesSecret("short", ["abc"])).toBe(false);
  });
});
