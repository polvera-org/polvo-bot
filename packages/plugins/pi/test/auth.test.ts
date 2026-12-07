import { describe, expect, it } from "vitest";

import {
  authCheckArgv,
  fixedAuth,
  parseAuthCheckOutput,
  upstreamOf,
  type PiAuth,
} from "../src/auth.js";
import { PI_PROVIDER_IDS } from "../src/providers.js";

describe("parseAuthCheckOutput", () => {
  // Recorded from `pi auth check --provider <p> --json` on 1.8.0 (2026-12-07), no real key.
  it("ready: an API key from the env or from models.json", () => {
    expect(
      parseAuthCheckOutput('{"status":"ready","provider":"anthropic","authType":"api_key"}\n'),
    ).toEqual({
      status: "ready",
      provider: "anthropic",
      authType: "api_key",
    });
  });

  it("not_ready, with pi's reason", () => {
    expect(
      parseAuthCheckOutput(
        '{"status":"not_ready","provider":"anthropic","reason":"credentials_not_configured"}\n',
      ),
    ).toEqual({
      status: "not_ready",
      provider: "anthropic",
      reason: "credentials_not_configured",
    });
    expect(
      parseAuthCheckOutput('{"status":"not_ready","provider":"nope","reason":"provider_not_found"}')
        ?.reason,
    ).toBe("provider_not_found");
  });

  it("invalid: a broken models.json or auth.json", () => {
    expect(
      parseAuthCheckOutput(
        '{"status":"invalid","provider":"anthropic","reason":"invalid_state"}\n',
      ),
    ).toEqual({
      status: "invalid",
      provider: "anthropic",
      reason: "invalid_state",
    });
  });

  it("reads the last JSON line, past a warning printed before it", () => {
    const out =
      'Warning: No models available.\n{"status":"ready","provider":"openai","authType":"oauth"}\n\n';
    expect(parseAuthCheckOutput(out)).toEqual({
      status: "ready",
      provider: "openai",
      authType: "oauth",
    });
  });

  it("never passes a credential on, even if pi printed one", () => {
    const parsed = parseAuthCheckOutput(
      '{"status":"ready","provider":"openai","authType":"api_key","credential":"sk-proj-secret"}',
    );
    expect(parsed).toEqual({ status: "ready", provider: "openai", authType: "api_key" });
    expect(JSON.stringify(parsed)).not.toContain("sk-proj-secret");
  });

  it("drops a reason or auth type it does not know as a string, keeps the status", () => {
    expect(
      parseAuthCheckOutput('{"status":"not_ready","provider":"x","reason":7,"authType":"magic"}'),
    ).toEqual({
      status: "not_ready",
      provider: "x",
    });
  });

  it("null for anything else: empty, not JSON, an unknown status, no provider", () => {
    for (const out of [
      "",
      "\n",
      "ready",
      "{",
      "[]",
      '"ready"',
      '{"status":"maybe","provider":"x"}',
      '{"status":"ready"}',
      "null",
    ])
      expect(parseAuthCheckOutput(out), JSON.stringify(out)).toBeNull();
  });
});

describe("authCheckArgv", () => {
  it("asks for the status as JSON and never for the credential", () => {
    for (const p of PI_PROVIDER_IDS) {
      const argv = authCheckArgv(p);
      expect(argv).toEqual(["auth", "check", "--provider", p, "--json"]);
      for (const bad of ["--credentials", "print-api-key", "print-bearer-token"])
        expect(argv).not.toContain(bad);
    }
  });
});

describe("the auth lender", () => {
  it("lends the sign-in to the callback and returns only what the callback returns", async () => {
    const auth: PiAuth = { kind: "key", provider: "openai", value: "sk-proj-k" };
    const lend = fixedAuth(auth);
    await expect(
      lend((a) => Promise.resolve(a.kind === "key" ? a.provider : "none")),
    ).resolves.toBe("openai");
  });

  it("upstreamOf: a key is proxied with its provider's headers and routes; none is not", () => {
    expect(upstreamOf({ kind: "key", provider: "anthropic", value: "sk-ant-api03-k" })).toEqual({
      baseUrl: "https://api.anthropic.com",
      headers: { "x-api-key": "sk-ant-api03-k" },
      routes: ["POST /v1/messages", "POST /v1/messages/count_tokens"],
    });
    expect(upstreamOf({ kind: "none" })).toBeNull();
    expect(upstreamOf({ kind: "key", provider: "openrouter", value: "" })).toBeNull();
  });
});
