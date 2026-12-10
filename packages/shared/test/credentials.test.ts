import { describe, expect, it } from "vitest";

import {
  CREDENTIAL_PROXY_PROVIDERS,
  CREDENTIAL_PROXY_SPECS,
  credentialCreateInput,
  credentialProxyConfigSchema,
  credentialSchema,
  credentialUpdateInput,
  matchCredentialProxyProvider,
  proxyRoutePattern,
} from "../src/index.js";

const base = { name: "OpenRouter", type: "api_key", allowedHosts: ["openrouter.ai"], secret: "s" };
const dto = {
  id: "7f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
  name: "OpenRouter",
  type: "api_key",
  allowedHosts: ["openrouter.ai"],
  pluginId: null,
  lastUsedAt: null,
  createdAt: "2026-12-08T10:00:00.000Z",
  updatedAt: "2026-12-08T10:00:00.000Z",
};

describe("proxyRoutePattern", () => {
  it("takes METHOD /path with a known method and a trailing /* below two segments at most", () => {
    for (const r of [
      "POST /v1/chat/completions",
      "GET /v1/models",
      "GET /v1/models/*",
      "DELETE /v1/files/a-b_c.d",
    ])
      expect(proxyRoutePattern.parse(r), r).toBe(r);
  });

  it("refuses other methods, odd paths, dot segments and a * anywhere else", () => {
    for (const r of [
      "HEAD /v1/models",
      "post /v1/chat/completions",
      "POST v1/chat",
      "POST  /v1/chat",
      "POST /v1/../keys",
      "POST /v1/./keys",
      "POST /v1//keys",
      "POST /v1/%6Beys",
      "POST /v1/*/keys",
      "POST /v1*",
      "POST /v1/*",
      "GET /*",
      "POST /",
      "POST /v1/chat?x=1",
    ])
      expect(proxyRoutePattern.safeParse(r).success, r).toBe(false);
  });
});

describe("credentialProxyConfigSchema", () => {
  it("takes routes and caps within their ceilings, all optional", () => {
    expect(credentialProxyConfigSchema.parse({})).toEqual({});
    const full = {
      allowedRoutes: ["POST /v1/chat/completions"],
      maxRequestsPerRun: 2000,
      maxRequestsPerMinute: 600,
      maxRunSpendMicrousd: 1_000_000_000,
    };
    expect(credentialProxyConfigSchema.parse(full)).toEqual(full);
    expect(credentialProxyConfigSchema.parse({ maxRunSpendMicrousd: null })).toEqual({
      maxRunSpendMicrousd: null,
    });
  });

  it("refuses caps past their ceilings, empty or long route lists, and unknown keys", () => {
    for (const bad of [
      { maxRequestsPerRun: 2001 },
      { maxRequestsPerRun: 0 },
      { maxRequestsPerRun: 1.5 },
      { maxRequestsPerMinute: 601 },
      { maxRunSpendMicrousd: 1_000_000_001 },
      { maxRunSpendMicrousd: 0 },
      { allowedRoutes: [] },
      { allowedRoutes: Array.from({ length: 31 }, (_, i) => `GET /v1/r${i}`) },
      { maxConcurrentPerRun: 4 },
    ])
      expect(credentialProxyConfigSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });
});

describe("credential inputs and DTO carry proxy settings", () => {
  it("create and update take proxy, or null, or nothing", () => {
    expect(credentialCreateInput.parse(base)).not.toHaveProperty("proxy");
    expect(credentialCreateInput.parse({ ...base, proxy: null }).proxy).toBeNull();
    expect(
      credentialCreateInput.parse({ ...base, proxy: { maxRequestsPerRun: 10 } }).proxy,
    ).toEqual({
      maxRequestsPerRun: 10,
    });
    expect(credentialUpdateInput.parse({ proxy: null }).proxy).toBeNull();
    expect(
      credentialUpdateInput.parse({ proxy: { allowedRoutes: ["GET /v1/models"] } }).proxy,
    ).toEqual({
      allowedRoutes: ["GET /v1/models"],
    });
    expect(credentialUpdateInput.safeParse({ proxy: { maxRequestsPerRun: 5000 } }).success).toBe(
      false,
    );
  });

  it("the DTO reads proxy as null when unset", () => {
    expect(credentialSchema.parse(dto).proxy).toBeNull();
    expect(credentialSchema.parse({ ...dto, proxy: { maxRequestsPerMinute: 5 } }).proxy).toEqual({
      maxRequestsPerMinute: 5,
    });
  });

  it("re-exports the provider table for the web screen", () => {
    expect(CREDENTIAL_PROXY_PROVIDERS).toEqual(["openrouter", "openai"]);
    expect(CREDENTIAL_PROXY_SPECS.openai.apiKeyVar).toBe("OPENAI_API_KEY");
    expect(
      matchCredentialProxyProvider({ ...dto, type: "oauth", allowedHosts: ["api.openai.com"] }),
    ).toBe("openai");
  });
});
