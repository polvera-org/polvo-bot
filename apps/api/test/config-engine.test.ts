// The engine's slice of the configuration: the host switches it used to parse itself
// (`POLVO_COMPUTER`, `POLVO_AUTONOMY`, `POLVO_MIN_FREE_GB`, moved from the engine's tests with the
// same accepted values), and `engineConfigOf`, the whole `EngineConfig` compose hands the engine.
import { DEFAULT_ENGINE_CONFIG, DEFAULT_MIN_FREE_GB } from "@polvo/engine";
import { describe, expect, it } from "vitest";

import { ConfigError, TOOL_TIMEOUT_MS, engineConfigOf, loadConfig } from "../src/config.js";

const BASE = {
  POLVO_DATA_DIR: "/srv/polvo",
  POLVO_PUBLIC_URL: "https://polvo.example.com",
  BETTER_AUTH_SECRET: "s".repeat(32),
  POLVO_AGENT_POOL: "61000-61009",
};

const engineOf = (env: Record<string, string | undefined>) => loadConfig({ ...BASE, ...env }).engine;

describe("POLVO_COMPUTER", () => {
  it.each([
    [undefined, false],
    ["", false],
    ["off", false],
    ["1", false],
    ["true", false],
    ["onn", false],
    ["on", true],
    [" ON ", true],
  ])("%j → on %s (anything but on is off)", (raw, on) => {
    expect(engineOf({ POLVO_COMPUTER: raw }).computerOn).toBe(on);
  });
});

describe("POLVO_AUTONOMY", () => {
  it.each([
    [undefined, false],
    ["", false],
    ["on", false],
    [" ON ", false],
    ["off", true],
    ["Off", true],
    ["of", true],
    ["1", true],
    ["true", true],
  ])("%j → off %s (anything nobody meant fails closed)", (raw, off) => {
    expect(engineOf({ POLVO_AUTONOMY: raw }).autonomyOff).toBe(off);
  });
});

describe("POLVO_MIN_FREE_GB", () => {
  it.each([
    [undefined, DEFAULT_MIN_FREE_GB],
    ["", DEFAULT_MIN_FREE_GB],
    ["5", 5],
    [" 12 ", 12],
    ["2.5", 2.5],
    ["0", 0],
  ])("%j → %s", (raw, gb) => {
    expect(engineOf({ POLVO_MIN_FREE_GB: raw }).minFreeGb).toBe(gb);
  });

  it.each(["-1", "five", "5GB", "1e3", "NaN"])("%j is a configuration problem, with the variable's name", (raw) => {
    expect(() => engineOf({ POLVO_MIN_FREE_GB: raw })).toThrow(ConfigError);
    expect(() => engineOf({ POLVO_MIN_FREE_GB: raw })).toThrow(/POLVO_MIN_FREE_GB must be a number of GB/);
  });
});

describe("engineConfigOf", () => {
  it("the engine's defaults, then the API's settings, then the overrides", () => {
    const c = loadConfig({
      ...BASE,
      POLVO_MAX_RUNS: "6",
      POLVO_MCP_PORT: "0",
      POLVO_EGRESS_ALLOW: "a.com",
      POLVO_EGRESS_TRUSTED_HOSTS: "10.0.0.5:22",
      POLVO_UNTRUSTED_POOL: "62000-62003",
      POLVO_GITHUB_GIT_BASE: "http://127.0.0.1:5480/git/",
      POLVO_GITHUB_API_BASE: "http://127.0.0.1:5480/api",
      POLVO_TEST_PG_URL: "postgres://t@test.lan/x",
      POLVO_WORKSPACE: "container",
      POLVO_TRUSTED_PROXY: "172.30.44.1",
      POLVO_COMPUTER: "on",
      POLVO_CHECK_TIMEOUT_MS: "1500",
      POLVO_SANDBOX_CONCURRENCY: "2",
      USER: "polvo",
    });
    const e = engineConfigOf(c, "/real/data", { shutdownWaitMs: 1 });
    expect(e).toMatchObject({
      dataDir: "/real/data",
      isolation: "users",
      workspaceContainer: true,
      maxRuns: 6,
      mcpPort: 0,
      egressAllow: ["a.com"],
      egressTrusted: [{ host: "10.0.0.5", port: 22 }],
      toolTimeoutMs: TOOL_TIMEOUT_MS,
      harnessUser: null,
      githubGitBase: "http://127.0.0.1:5480/git",
      githubApiBase: "http://127.0.0.1:5480/api",
      untrustedPool: { first: 62000, last: 62003 },
      agentPool: { first: 61000, last: 61009 },
      testPgUrl: "postgres://t@test.lan/x",
      computerOn: true,
      autonomyOff: false,
      minFreeGb: DEFAULT_MIN_FREE_GB,
      modelProxyOff: false,
      sandboxRegistry: ["registry.npmjs.org"],
      checkTimeoutMs: 1500,
      sandboxConcurrency: 2,
      shutdownWaitMs: 1,
      mcpHost: DEFAULT_ENGINE_CONFIG.mcpHost,
    });
    expect(e).not.toHaveProperty("modelProxyPort");
  });

  it("harnessUser is this OS user only with isolation none", () => {
    const none = loadConfig({ ...BASE, POLVO_ISOLATION: "none", POLVO_UNSAFE_NO_ISOLATION: "1", USER: "dev" });
    expect(engineConfigOf(none, "/d").harnessUser).toBe("dev");
    expect(engineConfigOf(loadConfig({ ...BASE, USER: "dev" }), "/d").harnessUser).toBeNull();
  });
});
