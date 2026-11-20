// The plugin as the kernel hosts it: which sign-in a run gets, from what the host passes; health
// and the test-prompt action.
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  collectRun,
  createTestHost,
  FAKE_CLI_PATH,
  removeRunDirs,
  tempRunRequest,
} from "@polvo/kernel/testing";

import { NOT_SIGNED_IN } from "../src/auth.js";
import { CURSOR_DEV_LIMITS, CURSOR_LIMITS, cursorLimits } from "../src/harness.js";
import { createCursorPlugin, hostSettings, splitCommands } from "../src/plugin.js";
import { fixture } from "./support.js";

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

const KEY = "key_space_0123456789";

/** A run started through the plugin's harness, with the fake CLI echoing what it was given. */
async function echoRun(o: Parameters<typeof hosted>[0]) {
  const host = await hosted(o);
  const req = tempRunRequest();
  const dir = mkdtempSync(join(tmpdir(), "polvo-cursor-echo-"));
  const file = join(dir, "echo.json");
  req.env.FAKE_CLI_SCENARIO = "echo";
  req.env.FAKE_CLI_ECHO_FILE = file;
  try {
    const { events } = await collectRun(await host.registry.harness("cursor")!.start(req));
    if (!existsSync(file)) throw new Error(`the run did not start: ${JSON.stringify(events)}`);
    const echo = JSON.parse(readFileSync(file, "utf8")) as { env: Record<string, string> };
    return { echo, req, events };
  } finally {
    rmSync(dir, { recursive: true, force: true });
    removeRunDirs(req);
    await host.dispose();
  }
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
    // The test host's secrets keep the real store's leak guard: the key reaches the child through
    // `start` (spawned inside the loan), as the engine runs it; `prepare` would hand it back out.
    const { echo, req } = await echoRun({
      env: { POLVO_ISOLATION: "none", HOME: "/Users/dev", USER: "dev" },
      secrets: { apiKey: KEY },
    });
    expect(echo.env.CURSOR_API_KEY).toBe(KEY);
    expect(echo.env.HOME).toBe(req.env.HOME);
  });

  it("regression: with a stored key, a run is signed in, not refused by the store's leak guard", async () => {
    const { echo, events } = await echoRun({ env: { HOME: "/Users/dev" }, secrets: { apiKey: KEY } });
    expect(echo.env.CURSOR_API_KEY).toBe(KEY);
    expect(JSON.stringify(events)).not.toContain("secret was returned");
    expect(JSON.stringify(events)).not.toContain(KEY);
  });

  it("regression: with a stored key, health says ok and the test prompt answers", async () => {
    const dir = mkdtempSync(join(tmpdir(), "polvo-cursor-keycli-"));
    const bin = join(dir, "cursor-agent");
    // A stand-in CLI: a version, and a test prompt answered only when the key is in its env.
    writeFileSync(
      bin,
      [
        "#!/bin/sh",
        'case "$1" in',
        '  --version) echo "2025.09.12-abc"; exit 0 ;;',
        '  status) echo "Not logged in"; exit 0 ;;',
        "esac",
        `[ "$CURSOR_API_KEY" = "${KEY}" ] || { echo "not signed in" >&2; exit 1; }`,
        `cat "${fixture("reply.jsonl")}"`,
        "",
      ].join("\n"),
    );
    chmodSync(bin, 0o755);
    const host = await hosted({ secrets: { apiKey: KEY }, config: { binaryPath: bin } });
    try {
      const health = await host.kernel.health(host.space.id, "cursor");
      expect(health.status).toBe("ok");
      expect(health.message).toContain("with an API key");
      const r = await host.kernel.action(host.space.id, "cursor", "testPrompt");
      expect(r).toMatchObject({ ok: true });
      expect(r.message).not.toContain("secret was returned");
      expect(JSON.stringify(r)).not.toContain(KEY);
    } finally {
      await host.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("outside development and without a key, nothing signs the run in", async () => {
    const { p, req } = await prepared({ env: { HOME: "/Users/dev", USER: "dev" } });
    expect(p.env.HOME).toBe(req.env.HOME);
    expect(p.env.USER).toBe(req.env.USER);
    expect(p.env.CURSOR_API_KEY).toBeUndefined();
  });

  it("settings: extra commands and the default model reach the run", async () => {
    const { p, config } = await prepared({
      config: { extraAllowedCommands: "make, cargo:build*, bad(rule)", defaultModel: "gpt-5.6-sol-high" },
    });
    expect(config.permissions.allow).toEqual(
      expect.arrayContaining(["Shell(make)", "Shell(cargo:build*)"]),
    );
    expect(config.permissions.allow.join(" ")).not.toContain("bad");
    expect(p.argv.slice(-2)).toEqual(["--model", "gpt-5.6-sol-high"]);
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

  it("billing: metered by default, the estimate factor carried to the engine", async () => {
    // The field's default (1) is filled in by the kernel.
    expect((await prepared({})).harness.billing).toEqual({ mode: "metered", estimateFactor: 1 });
    expect((await prepared({ config: { estimateFactor: 0.4 } })).harness.billing).toEqual({
      mode: "metered",
      estimateFactor: 0.4,
    });
  });

  it("billing: a subscription with its turn and time limits", async () => {
    const { harness } = await prepared({
      config: { billing: "subscription", subscriptionMaxTurns: 40, subscriptionTimeoutMin: 10 },
    });
    expect(harness.billing).toEqual({
      mode: "subscription",
      estimateFactor: 1,
      maxTurns: 40,
      timeoutMs: 600_000,
    });
    const fields = createCursorPlugin().manifest.settings!.fields.map((f) => f.key);
    expect(fields).toEqual(
      expect.arrayContaining(["billing", "subscriptionMaxTurns", "subscriptionTimeoutMin"]),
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

describe("the agent's other folders", () => {
  /** A stand-in CLI that prints only a version: enough for the version read and the probe. */
  function cliPrinting(version: string): { bin: string; dir: string } {
    const dir = mkdtempSync(join(tmpdir(), "polvo-cursor-version-"));
    const bin = join(dir, "cursor-agent");
    writeFileSync(bin, `#!/bin/sh\necho "${version}"\n`);
    chmodSync(bin, 0o755);
    return { bin, dir };
  }

  it("a 2026 CLI: the registered harness takes several folders, read when the plugin starts", async () => {
    const { bin, dir } = cliPrinting("2026.11.10-1a2b3c4");
    const host = await hosted({ config: { binaryPath: bin } });
    try {
      const harness = host.registry.harness("cursor")!;
      await vi.waitFor(() => expect(harness.capabilities.extraDirs).toBe(true));
    } finally {
      await host.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an older CLI: the default folder only, also after a health check", async () => {
    const { bin, dir } = cliPrinting("2025.09.12-4852336");
    const host = await hosted({ config: { binaryPath: bin } });
    try {
      await host.kernel.health(host.space.id, "cursor");
      expect(host.registry.harness("cursor")!.capabilities.extraDirs).toBe(false);
    } finally {
      await host.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a health check after a CLI update turns it on without re-enabling the plugin", async () => {
    const { bin, dir } = cliPrinting("2025.09.12-4852336");
    const host = await hosted({ config: { binaryPath: bin } });
    try {
      const harness = host.registry.harness("cursor")!;
      await host.kernel.health(host.space.id, "cursor");
      expect(harness.capabilities.extraDirs).toBe(false);
      writeFileSync(bin, `#!/bin/sh\necho "2026.11.10-1a2b3c4"\n`);
      await host.kernel.health(host.space.id, "cursor");
      expect(harness.capabilities.extraDirs).toBe(true);
    } finally {
      await host.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
