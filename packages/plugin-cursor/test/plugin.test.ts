// The plugin as the kernel hosts it: which sign-in a run gets, from what the host passes; health
// and the test-prompt action.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  createTestHost,
  FAKE_CLI_PATH,
  removeRunDirs,
  tempRunRequest,
} from "@polvo/kernel/testing";

import { NOT_SIGNED_IN } from "../src/auth.js";
import { CURSOR_DEV_LIMITS, CURSOR_LIMITS, cursorLimits } from "../src/harness.js";
import { createCursorPlugin, hostSettings, splitCommands } from "../src/plugin.js";

async function hosted(o: {
  env?: Record<string, string>;
  secrets?: Record<string, string>;
  config?: Record<string, unknown>;
}) {
  return createTestHost({
    plugins: [createCursorPlugin()],
    env: o.env ?? {},
    secrets: { cursor: o.secrets ?? {} },
    config: { cursor: { binaryPath: FAKE_CLI_PATH, ...o.config } },
  });
}

async function prepared(
  o: Parameters<typeof hosted>[0] & { req?: Parameters<typeof tempRunRequest>[0] },
) {
  const host = await hosted(o);
  const harness = host.registry.harness("cursor")!;
  const req = tempRunRequest(o.req);
  const p = await harness.prepare(req);
  const config = JSON.parse(readFileSync(`${p.env.CURSOR_CONFIG_DIR}/cli-config.json`, "utf8")) as {
    permissions: { allow: string[]; deny: string[] };
  };
  await p.cleanup();
  removeRunDirs(req);
  await host.dispose();
  return { p, req, config, harness };
}

describe("cursor plugin", () => {
  it("development (POLVO_ISOLATION=none): the user's own login, nothing else of the host", async () => {
    const { p, req } = await prepared({
      env: { POLVO_ISOLATION: "none", HOME: "/Users/dev", USER: "dev", SECRET_OF_HOST: "x" },
    });
    expect(p.env.HOME).toBe("/Users/dev");
    expect(p.env.CURSOR_API_KEY).toBeUndefined();
    expect(Object.keys(p.env).sort()).toEqual(
      [
        ...new Set([
          ...Object.keys(req.env),
          "HOME",
          "USER",
          "LOGNAME",
          "CURSOR_CONFIG_DIR",
          "CURSOR_DATA_DIR",
        ]),
      ].sort(),
    );
  });

  it("development: the developer's Cursor sign-in and credentials are unreadable to the run", async () => {
    const { config } = await prepared({
      env: { POLVO_ISOLATION: "none", HOME: "/Users/dev", USER: "dev" },
    });
    expect(config.permissions.deny).toEqual(
      expect.arrayContaining([
        "Read(/Users/dev/.cursor/*)",
        "Read(/Users/dev/.ssh/*)",
        "Read(/Users/dev/Library/Keychains/*)",
      ]),
    );
  });

  it("an API key wins over the developer's login and keeps the space's HOME", async () => {
    const { p, req } = await prepared({
      env: { POLVO_ISOLATION: "none", HOME: "/Users/dev", USER: "dev" },
      secrets: { apiKey: "key_space" },
    });
    expect(p.env.CURSOR_API_KEY).toBe("key_space");
    expect(p.env.HOME).toBe(req.env.HOME);
  });

  it("outside development and without a key, nothing signs the run in", async () => {
    const { p, req } = await prepared({ env: { HOME: "/Users/dev", USER: "dev" } });
    expect(p.env.HOME).toBe(req.env.HOME);
    expect(p.env.USER).toBe(req.env.USER);
    expect(p.env.CURSOR_API_KEY).toBeUndefined();
  });

  it("settings: extra commands and the default model reach the run", async () => {
    const { p, config } = await prepared({
      config: { extraAllowedCommands: "make, cargo:build*, bad(rule)", defaultModel: "gpt-5" },
    });
    expect(config.permissions.allow).toEqual(
      expect.arrayContaining(["Shell(make)", "Shell(cargo:build*)"]),
    );
    expect(config.permissions.allow.join(" ")).not.toContain("bad");
    expect(p.argv.slice(-2)).toEqual(["--model", "gpt-5"]);
  });

  it("the harness says what it cannot do", async () => {
    const { harness } = await prepared({});
    expect(harness.capabilities).toEqual(
      expect.objectContaining({
        resume: false,
        tools: false,
        cost: "none",
        usage: false,
        textDeltas: false,
        images: false,
        contextUsage: false,
        compaction: "engine",
      }),
    );
  });

  it("health: not installed, with what to do", async () => {
    const host = await hosted({ config: { binaryPath: "/nonexistent/cursor-agent" } });
    const health = await host.kernel.health(host.space.id, "cursor");
    expect(health?.status).toBe("unavailable");
    expect(health?.message).toMatch(/was not found/);
    await host.dispose();
  });

  it("health not ok: the test prompt sends nothing and repeats what health said", async () => {
    // The probe env is built from nothing, so the fake CLI gets no fixture and fails to start:
    // a stand-in for any unhealthy CLI (signed-out probes are in harness.test.ts).
    const host = await hosted({ env: { PATH: "/usr/bin:/bin" } });
    const health = await host.kernel.health(host.space.id, "cursor");
    expect(health?.status).toBe("unavailable");
    expect(health?.detail?.limits).toBe(CURSOR_LIMITS);
    const action = await host.kernel.action(host.space.id, "cursor", "testPrompt");
    expect(action).toEqual({ ok: false, message: health?.message });
    expect(NOT_SIGNED_IN).toMatch(/cursor-agent login/);
    await host.dispose();
  });

  it("host settings", () => {
    expect(hostSettings({ POLVO_ISOLATION: "none", HOME: "/h", USER: "u" }).devLogin).toEqual({
      home: "/h",
      user: "u",
    });
    expect(hostSettings({ HOME: "/h", USER: "u" }).devLogin).toBeNull();
    expect(hostSettings({ POLVO_CURSOR_BIN: "/opt/cursor-agent" }).defaultBin).toBe(
      "/opt/cursor-agent",
    );
    expect(hostSettings({}).defaultBin).toBe("cursor-agent");
    expect(splitCommands("a, b\nc")).toEqual(["a", "b", "c"]);
    expect(splitCommands(3)).toEqual([]);
    expect(hostSettings({ POLVO_ISOLATION: "none" }).development).toBe(true);
    expect(hostSettings({ POLVO_ISOLATION: "users" }).development).toBe(false);
  });

  it("the limits sentence says plainly what development cannot guarantee", () => {
    expect(cursorLimits(false)).toBe(CURSOR_LIMITS);
    expect(cursorLimits(true)).toBe(CURSOR_DEV_LIMITS);
    expect(CURSOR_DEV_LIMITS).toMatch(/no sandbox/);
    expect(CURSOR_DEV_LIMITS).toMatch(/node, npm, npx or pnpm/);
  });
});
