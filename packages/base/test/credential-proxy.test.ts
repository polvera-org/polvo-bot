import { describe, expect, it } from "vitest";

import {
  CREDENTIAL_PROXY_DEFAULTS,
  CREDENTIAL_PROXY_PROVIDERS,
  CREDENTIAL_PROXY_SPECS,
  CREDENTIAL_PROXY_TOKEN_PREFIX,
  PROXYABLE_CREDENTIAL_TYPES,
  isBlockedManagementPath,
  isCredentialProxyToken,
  isProxyRouteAllowed,
  matchCredentialProxyProvider,
  primaryConcreteHost,
} from "../src/index.js";

const key = (
  allowedHosts: string[] | null,
  over: { pluginId?: string | null; type?: string } = {},
) => ({
  pluginId: null,
  type: "api_key",
  allowedHosts,
  ...over,
});

describe("credential proxy registry", () => {
  it("names OpenRouter and OpenAI with the agreed defaults", () => {
    expect(CREDENTIAL_PROXY_PROVIDERS).toEqual(["openrouter", "openai"]);
    expect(CREDENTIAL_PROXY_DEFAULTS).toEqual({
      maxRequestsPerRun: 200,
      maxRequestsPerRunCeiling: 2000,
      maxRequestsPerMinute: 60,
      maxRequestsPerMinuteCeiling: 600,
      maxConcurrentPerRun: 8,
      maxRunSpendMicrousdCeiling: 1_000_000_000,
    });
    expect(PROXYABLE_CREDENTIAL_TYPES).toEqual(["api_key", "bearer", "token"]);
  });

  it("gives each provider its upstream prefix, env names and default routes", () => {
    const or = CREDENTIAL_PROXY_SPECS.openrouter;
    expect(or.upstreamPrefix).toBe("/api");
    expect(or.authHeader).toBe("bearer");
    expect(or.baseUrlVars).toEqual(["OPENROUTER_BASE_URL", "OPENROUTER_API_BASE"]);
    expect(or.apiKeyVar).toBe("OPENROUTER_API_KEY");
    expect(or.parseUsage).toBe(true);
    expect(or.defaultRoutes).toContain("POST /v1/chat/completions");
    const oa = CREDENTIAL_PROXY_SPECS.openai;
    expect(oa.upstreamPrefix).toBe("");
    expect(oa.baseUrlVars).toEqual(["OPENAI_BASE_URL", "OPENAI_API_BASE"]);
    expect(oa.apiKeyVar).toBe("OPENAI_API_KEY");
    expect(oa.parseUsage).toBe(false);
    expect(oa.defaultRoutes).toContain("POST /v1/audio/transcriptions");
    // Frozen: a later change cannot widen the table at run time.
    expect(Object.isFrozen(oa)).toBe(true);
    expect(Object.isFrozen(oa.defaultRoutes)).toBe(true);
    expect(Object.isFrozen(CREDENTIAL_PROXY_SPECS)).toBe(true);
  });
});

describe("primaryConcreteHost", () => {
  it("is the first name without a wildcard, lower-cased", () => {
    expect(primaryConcreteHost(["*.openrouter.ai", "OpenRouter.AI", "eu.openrouter.ai"])).toBe(
      "openrouter.ai",
    );
    expect(primaryConcreteHost([" Api.OpenAI.com. "])).toBe("api.openai.com");
  });

  it("is null when the list has only wildcards or nothing", () => {
    expect(primaryConcreteHost(["*.openrouter.ai"])).toBeNull();
    expect(primaryConcreteHost([])).toBeNull();
    expect(primaryConcreteHost(["", "  "])).toBeNull();
  });
});

describe("matchCredentialProxyProvider", () => {
  it("matches a free key whose hosts all belong to one provider", () => {
    expect(matchCredentialProxyProvider(key(["openrouter.ai"]))).toBe("openrouter");
    expect(
      matchCredentialProxyProvider(key(["eu.openrouter.ai", "*.openrouter.ai", "OPENROUTER.ai"])),
    ).toBe("openrouter");
    expect(matchCredentialProxyProvider(key(["api.openai.com"]))).toBe("openai");
    expect(matchCredentialProxyProvider(key(["API.openai.com"], { type: "bearer" }))).toBe(
      "openai",
    );
    expect(matchCredentialProxyProvider(key(["api.openai.com"], { type: "token" }))).toBe("openai");
  });

  it("takes the wire name of a token key (oauth) as a token", () => {
    expect(matchCredentialProxyProvider(key(["api.openai.com"], { type: "oauth" }))).toBe("openai");
  });

  it("refuses a plugin's key, a type that is not one header value, and missing hosts", () => {
    expect(
      matchCredentialProxyProvider(key(["openrouter.ai"], { pluginId: "research" })),
    ).toBeNull();
    for (const type of ["basic", "ssh_key", "key_pair", "custom"])
      expect(matchCredentialProxyProvider(key(["openrouter.ai"], { type }))).toBeNull();
    expect(matchCredentialProxyProvider(key(null))).toBeNull();
    expect(matchCredentialProxyProvider(key([]))).toBeNull();
    expect(matchCredentialProxyProvider(key(["*.openrouter.ai"]))).toBeNull();
  });

  it("refuses hosts that are not the provider's, or that mix providers", () => {
    expect(matchCredentialProxyProvider(key(["example.com"]))).toBeNull();
    expect(matchCredentialProxyProvider(key(["openrouter.ai.evil.example"]))).toBeNull();
    expect(matchCredentialProxyProvider(key(["evilopenrouter.ai"]))).toBeNull();
    expect(matchCredentialProxyProvider(key(["openai.com"]))).toBeNull();
    // OpenAI's API host only: its dashboard, chat and sign-in hosts are not the API.
    expect(CREDENTIAL_PROXY_SPECS.openai.hosts).toEqual(["api.openai.com"]);
    for (const hosts of [
      ["platform.openai.com"],
      ["chat.openai.com"],
      ["auth.openai.com"],
      ["*.openai.com"],
      ["api.openai.com", "*.openai.com"],
      ["platform.openai.com", "api.openai.com"],
    ])
      expect(matchCredentialProxyProvider(key(hosts)), hosts.join()).toBeNull();
    expect(matchCredentialProxyProvider(key(["openrouter.ai", "api.openai.com"]))).toBeNull();
    expect(matchCredentialProxyProvider(key(["openrouter.ai", "example.com"]))).toBeNull();
    expect(matchCredentialProxyProvider(key(["openrouter.ai", "*.example.com"]))).toBeNull();
    expect(matchCredentialProxyProvider(key(["api.openai.com", "*.com"]))).toBeNull();
  });
});

describe("isBlockedManagementPath", () => {
  it("blocks key, credit, auth and organization paths, with and without OpenRouter's /api", () => {
    for (const p of [
      "/v1/keys",
      "/api/v1/keys",
      "/v1/credits",
      "/v1/auth/key",
      "/v1/key",
      "/api/v1/organization",
    ])
      expect(isBlockedManagementPath("openrouter", p), p).toBe(true);
    for (const p of [
      "/v1/organization/costs",
      "/v1/projects",
      "/v1/projects/p1/api_keys",
      "/v1/admin",
      "/v1/users",
    ])
      expect(isBlockedManagementPath("openai", p), p).toBe(true);
  });

  it("blocks account activity, guardrails, workspaces, files, fine-tuning and the dashboard", () => {
    for (const p of [
      "/v1/activity",
      "/api/v1/activity",
      "/v1/guardrails/g1",
      "/api/v1/guardrails",
      "/v1/workspaces",
      "/api/v1/workspaces/w1/members",
    ])
      expect(isBlockedManagementPath("openrouter", p), p).toBe(true);
    for (const p of [
      "/v1/files",
      "/v1/files/f1/content",
      "/v1/fine_tuning/jobs",
      "/dashboard/billing/usage",
    ])
      expect(isBlockedManagementPath("openai", p), p).toBe(true);
  });

  it("ignores case, a trailing slash and doubled slashes", () => {
    expect(isBlockedManagementPath("openrouter", "/V1/Keys")).toBe(true);
    expect(isBlockedManagementPath("openrouter", "/v1/keys/")).toBe(true);
    expect(isBlockedManagementPath("openrouter", "//v1//keys")).toBe(true);
    expect(isBlockedManagementPath("openai", "/v1/ORGANIZATION/costs")).toBe(true);
  });

  it("matches whole segments only", () => {
    expect(isBlockedManagementPath("openrouter", "/v1/keystore")).toBe(false);
    expect(isBlockedManagementPath("openrouter", "/v1/chat/completions")).toBe(false);
    expect(isBlockedManagementPath("openai", "/v1/projectsx")).toBe(false);
  });
});

describe("isProxyRouteAllowed", () => {
  it("allows the provider's default routes, exact method and path", () => {
    expect(isProxyRouteAllowed("openrouter", "POST", "/v1/chat/completions")).toBe(true);
    expect(isProxyRouteAllowed("openrouter", "post", "/v1/chat/completions")).toBe(true);
    expect(isProxyRouteAllowed("openrouter", "GET", "/v1/models")).toBe(true);
    expect(isProxyRouteAllowed("openrouter", "GET", "/v1/chat/completions")).toBe(false);
    expect(isProxyRouteAllowed("openrouter", "POST", "/v1/images/generations")).toBe(false);
    expect(isProxyRouteAllowed("openai", "POST", "/v1/images/generations")).toBe(true);
    expect(isProxyRouteAllowed("openai", "POST", "/v1/chat/completions/")).toBe(false);
  });

  it("takes the key's own list instead of the defaults, with /* as a prefix", () => {
    const routes = ["GET /v1/models/*", "POST /v1/chat/completions"];
    expect(isProxyRouteAllowed("openai", "GET", "/v1/models/gpt-x", routes)).toBe(true);
    expect(isProxyRouteAllowed("openai", "GET", "/v1/models/a/b", routes)).toBe(true);
    expect(isProxyRouteAllowed("openai", "GET", "/v1/models", routes)).toBe(false);
    expect(isProxyRouteAllowed("openai", "POST", "/v1/responses", routes)).toBe(false);
    expect(isProxyRouteAllowed("openai", "get", "/v1/models/x", ["get /v1/models/*"])).toBe(true);
  });

  it("takes a /* prefix only below two segments or more", () => {
    // `/v1/*` would cover every account path the block list does not name.
    for (const route of ["GET /v1/*", "GET /*", "POST /api/*"])
      for (const p of ["/v1/models", "/v1/chat/completions", "/v1/models/x", "/api/v1/x"])
        expect(
          isProxyRouteAllowed("openai", route.split(" ")[0]!, p, [route]),
          `${route} ${p}`,
        ).toBe(false);
    expect(isProxyRouteAllowed("openai", "GET", "/v1/models/x", ["GET /v1/models/*"])).toBe(true);
    expect(isProxyRouteAllowed("openrouter", "GET", "/api/v1/x", ["GET /api/v1/*"])).toBe(true);
  });

  it("never allows a blocked path, even when the key's list names it", () => {
    expect(isProxyRouteAllowed("openrouter", "GET", "/v1/keys", ["GET /v1/keys"])).toBe(false);
    expect(isProxyRouteAllowed("openrouter", "GET", "/v1/keys/abc", ["GET /v1/*"])).toBe(false);
    expect(isProxyRouteAllowed("openrouter", "GET", "/api/v1/keys", ["GET /api/v1/*"])).toBe(false);
    expect(isProxyRouteAllowed("openai", "GET", "/v1/organization/costs", ["GET /v1/*"])).toBe(
      false,
    );
    expect(isProxyRouteAllowed("openai", "POST", "/v1/projects", ["POST /v1/*"])).toBe(false);
    expect(isProxyRouteAllowed("openai", "GET", "/V1/Organization/costs", ["GET /V1/*"])).toBe(
      false,
    );
  });

  it("refuses a path that is not plainly written", () => {
    const all = ["GET /v1/models/*"];
    for (const p of [
      "/v1/models//keys",
      "/v1/models/./keys",
      "/v1/models/x/../keys",
      "/v1/models/%6Beys",
      "/v1/models\\keys",
      "v1/models/x",
      "/v1/models/a?b",
      "",
    ])
      expect(isProxyRouteAllowed("openai", "GET", p, all), p).toBe(false);
  });
});

describe("isCredentialProxyToken (#417)", () => {
  const hex = "0123456789abcdef".repeat(4);
  it("takes exactly the prefix and 64 lower-case hex characters", () => {
    expect(CREDENTIAL_PROXY_TOKEN_PREFIX).toBe("polvo-cred-");
    expect(isCredentialProxyToken(`polvo-cred-${hex}`)).toBe(true);
  });

  it("refuses anything else: a key, the model proxy's token, a token with more or less to it", () => {
    for (const v of [
      "sk-or-v1-" + hex,
      `polvo-run-${hex}`,
      `polvo-cred-${hex.slice(1)}`,
      `polvo-cred-${hex}0`,
      `polvo-cred-${hex.toUpperCase()}`,
      `polvo-cred-${hex}\n`,
      ` polvo-cred-${hex}`,
      `sk-real-key polvo-cred-${hex}`,
      `polvo-cred-${hex.slice(0, 63)}g`,
      "polvo-cred-",
      "",
      undefined,
      null,
      42,
    ])
      expect(isCredentialProxyToken(v), String(v)).toBe(false);
  });
});
