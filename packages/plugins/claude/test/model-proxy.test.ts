// S-01 (design §6.3): the Claude adapter's side of the model proxy. Fake credentials only.
import { describe, expect, it } from "vitest";

import { FAKE_CLI_PATH, removeRunDirs, tempRunRequest } from "@polvo/kernel/testing";

import { fixedAuth, OAUTH_BETA, upstreamAuthOf } from "../src/auth.js";
import { createClaudeHarness } from "../src/harness.js";

const FAKE_OAUTH = "sk-ant-oat01-FAKEFAKEFAKE";
const FAKE_KEY = "sk-ant-api03-FAKEFAKEFAKE";

describe("withUpstreamAuth", () => {
  it("an OAuth token from `claude setup-token` goes as a bearer with the OAuth beta", async () => {
    const h = createClaudeHarness({ auth: fixedAuth({ kind: "token", value: FAKE_OAUTH }) });
    let lent: unknown = null;
    expect(
      await h.withUpstreamAuth!((u) => {
        lent = u;
        return "polvo-run-x";
      }),
    ).toBe("polvo-run-x");
    expect(lent).toEqual({
      baseUrl: "https://api.anthropic.com",
      headers: { authorization: `Bearer ${FAKE_OAUTH}`, "anthropic-beta": OAUTH_BETA },
      routes: ["POST /v1/messages", "POST /v1/messages/count_tokens"],
    });
  });

  it("an API key goes as x-api-key", () => {
    expect(upstreamAuthOf({ kind: "token", value: FAKE_KEY })?.headers).toEqual({ "x-api-key": FAKE_KEY });
  });

  it("a keychain login, or nothing, cannot be proxied", async () => {
    expect(upstreamAuthOf({ kind: "login", home: "/Users/x", user: "x" })).toBeNull();
    expect(upstreamAuthOf({ kind: "none" })).toBeNull();
    const never = () => {
      throw new Error("nothing to lend");
    };
    expect(await createClaudeHarness({}).withUpstreamAuth!(never)).toBeNull();
    expect(
      await createClaudeHarness({
        auth: fixedAuth({ kind: "login", home: "/Users/x", user: "x" }),
      }).withUpstreamAuth!(never),
    ).toBeNull();
  });
});

describe("a proxied run's env", () => {
  it("has the proxy URL and run token, and no Claude credential at all", async () => {
    const h = createClaudeHarness({
      bin: FAKE_CLI_PATH,
      auth: fixedAuth({ kind: "token", value: FAKE_OAUTH }),
    });
    const r = tempRunRequest({
      modelProxy: { url: "http://127.0.0.1:4423", token: "polvo-run-abc" },
      env: { PATH: "/usr/bin:/bin", HOME: "/tmp/h", CLAUDE_CODE_OAUTH_TOKEN: "leaked", ANTHROPIC_API_KEY: "leaked" },
    });
    try {
      const p = await h.prepare(r);
      expect(p.env).toMatchObject({
        ANTHROPIC_BASE_URL: "http://127.0.0.1:4423",
        ANTHROPIC_AUTH_TOKEN: "polvo-run-abc",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      });
      expect(p.env.NO_PROXY).toContain("127.0.0.1");
      expect(p.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
      expect(p.env.ANTHROPIC_API_KEY).toBeUndefined();
      expect(JSON.stringify(p)).not.toContain(FAKE_OAUTH);
      expect(JSON.stringify(p)).not.toContain("leaked");
      await p.cleanup?.();
    } finally {
      removeRunDirs(r);
    }
  });

  it("without the proxy, the token goes in the env as before", async () => {
    const h = createClaudeHarness({
      bin: FAKE_CLI_PATH,
      auth: fixedAuth({ kind: "token", value: FAKE_OAUTH }),
    });
    const r = tempRunRequest();
    try {
      const p = await h.prepare(r);
      expect(p.env.CLAUDE_CODE_OAUTH_TOKEN).toBe(FAKE_OAUTH);
      expect(p.env.ANTHROPIC_BASE_URL).toBeUndefined();
      await p.cleanup?.();
    } finally {
      removeRunDirs(r);
    }
  });
});
