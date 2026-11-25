// `HostContext.env`, the plugins' string map, built from the parsed configuration: exactly the
// keys compose used to copy from the raw env, with canonical values, and the installed harness
// CLIs as the fallback where this process manages them.
import path from "node:path";

import { describe, expect, it } from "vitest";

import { harnessBins, loadConfig, pluginHostEnv } from "../src/config.js";

const BASE = {
  POLVO_DATA_DIR: "/srv/polvo",
  POLVO_PUBLIC_URL: "https://polvo.example.com",
  BETTER_AUTH_SECRET: "s".repeat(32),
  POLVO_AGENT_POOL: "61000-61009",
};
const installer = { binPath: (id: string) => `/opt/polvo-harness/${id}/current/bin` };

describe("pluginHostEnv", () => {
  it("emits the kernel's keys, and only those set", () => {
    const c = loadConfig({ ...BASE, HOME: "/home/p", USER: "p", PATH: "/usr/bin" });
    expect(pluginHostEnv(c, { buildPath: ["/a", "/b"], installer: null })).toEqual({
      POLVO_ISOLATION: "users",
      HOME: "/home/p",
      USER: "p",
      PATH: "/usr/bin",
      POLVO_BUILD_PATH: ["/a", "/b"].join(path.delimiter),
    });
  });

  it("passes the canonical values on, and the GitHub mark key instead of the master key", () => {
    const masterKey = "ab".repeat(32);
    const c = loadConfig({
      ...BASE,
      POLVO_ISOLATION: " none ",
      POLVO_UNSAFE_NO_ISOLATION: "1",
      POLVO_CLAUDE_BIN: " /x/claude ",
      POLVO_CURSOR_BIN: "/x/cursor",
      POLVO_SANDBOX_DOMAINS: "a.com b.com",
      POLVO_SLACK_API_BASE: "http://127.0.0.1:9/api",
      POLVO_GITHUB_API_BASE: "http://127.0.0.1:5480/api/",
      POLVO_GITHUB_GIT_BASE: "http://127.0.0.1:5480/git/",
      CREDENTIALS_MASTER_KEY: masterKey,
    });
    const env = pluginHostEnv(c, { buildPath: [], installer });
    expect(env).toMatchObject({
      POLVO_ISOLATION: "none",
      POLVO_CLAUDE_BIN: "/x/claude",
      POLVO_CURSOR_BIN: "/x/cursor",
      POLVO_SANDBOX_DOMAINS: "a.com b.com",
      POLVO_SLACK_API_BASE: "http://127.0.0.1:9/api",
      POLVO_GITHUB_API_BASE: "http://127.0.0.1:5480/api",
      POLVO_GITHUB_GIT_BASE: "http://127.0.0.1:5480/git",
    });
    expect(env.POLVO_GITHUB_MARK_KEY).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.values(env)).not.toContain(masterKey);
  });

  it("the installed CLIs stand in for unset POLVO_*_BIN where this process manages them", () => {
    const c = loadConfig({ ...BASE, POLVO_CURSOR_BIN: "/x/cursor" });
    expect(harnessBins(c, installer)).toEqual({ claude: "/opt/polvo-harness/claude/current/bin", cursor: "/x/cursor" });
    expect(harnessBins(c, null)).toEqual({ claude: null, cursor: "/x/cursor" });
    const env = pluginHostEnv(c, { buildPath: [], installer });
    expect(env.POLVO_CLAUDE_BIN).toBe("/opt/polvo-harness/claude/current/bin");
    expect(pluginHostEnv(c, { buildPath: [], installer: null })).not.toHaveProperty("POLVO_CLAUDE_BIN");
  });
});
