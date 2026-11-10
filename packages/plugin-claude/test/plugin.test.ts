// The plugin as the kernel hosts it: which sign-in a run gets, from what the host passes.
import { readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";

import {
  createTestHost,
  FAKE_CLI_PATH,
  removeRunDirs,
  tempRunRequest,
} from "@polvo/kernel/testing";

import { createClaudePlugin } from "../src/plugin.js";
import { FIXTURES } from "./support.js";

async function prepared(o: {
  env?: Record<string, string>;
  secrets?: Record<string, string>;
  config?: Record<string, unknown>;
}) {
  const host = await createTestHost({
    plugins: [createClaudePlugin()],
    env: o.env ?? {},
    secrets: { claude: o.secrets ?? {} },
    config: { claude: { binaryPath: FAKE_CLI_PATH, ...o.config } },
  });
  const harness = host.registry.harness("claude")!;
  const req = tempRunRequest();
  const p = await harness.prepare(req);
  await p.cleanup();
  removeRunDirs(req);
  await host.dispose();
  return { p, req };
}

describe("claude plugin", () => {
  it("development (POLVO_ISOLATION=none): the user's own login, nothing else of the host", async () => {
    const { p, req } = await prepared({
      env: { POLVO_ISOLATION: "none", HOME: "/Users/dev", USER: "dev", SECRET_OF_HOST: "x" },
    });
    expect(p.env.HOME).toBe("/Users/dev");
    expect(p.env.USER).toBe("dev");
    expect(p.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(Object.keys(p.env).sort()).toEqual(
      [
        ...new Set([
          ...Object.keys(req.env),
          "HOME",
          "USER",
          "LOGNAME",
          "MCP_TOOL_TIMEOUT",
          "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
          "DISABLE_AUTOUPDATER",
        ]),
      ].sort(),
    );
  });

  it("a token in the settings wins, and HOME stays the space's", async () => {
    const { p, req } = await prepared({
      env: { POLVO_ISOLATION: "none", HOME: "/Users/dev", USER: "dev" },
      secrets: { token: "sk-ant-oat01-from-settings" },
    });
    expect(p.env.CLAUDE_CODE_OAUTH_TOKEN).toBe("sk-ant-oat01-from-settings");
    expect(p.env.HOME).toBe(req.env.HOME);
    expect(p.argv.join(" ")).not.toContain("sk-ant-oat01-from-settings");
  });

  it("isolated (homelab) without a token: no login is borrowed", async () => {
    const { p, req } = await prepared({ env: { HOME: "/Users/dev", USER: "dev" } });
    expect(p.env.HOME).toBe(req.env.HOME);
    expect(p.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
  });

  it("settings: extra allowed rules and the permission tool", async () => {
    const host = await createTestHost({
      plugins: [createClaudePlugin()],
      config: {
        claude: {
          binaryPath: FAKE_CLI_PATH,
          extraAllowedTools: "Bash(make:*), Bash(cargo:*)",
          permissionTool: true,
        },
      },
    });
    const req = tempRunRequest({
      mcp: { name: "polvo", url: "http://127.0.0.1:9/mcp", token: "t", tools: [] },
    });
    const p = await host.registry.harness("claude")!.prepare(req);
    expect(p.argv).toEqual(
      expect.arrayContaining([
        "Bash(make:*)",
        "Bash(cargo:*)",
        "--permission-prompt-tool",
        "mcp__polvo__permission",
      ]),
    );
    await p.cleanup();
    removeRunDirs(req);
    await host.dispose();
  });

  it("health reports a missing binary, and the probe never leaves its HOME behind", async () => {
    const before = readdirSync(tmpdir()).filter((n: string) =>
      n.startsWith("polvo-claude-probe-"),
    ).length;
    const host = await createTestHost({
      plugins: [createClaudePlugin()],
      config: { claude: { binaryPath: "/nonexistent/claude" } },
    });
    const health = await host.kernel.health(host.space.id, "claude");
    expect(health.status).toBe("unavailable");
    await host.dispose();
    const after = readdirSync(tmpdir()).filter((n: string) =>
      n.startsWith("polvo-claude-probe-"),
    ).length;
    expect(after).toBe(before);
  });

  it("test prompt without any sign-in says what to do", async () => {
    const host = await createTestHost({
      plugins: [createClaudePlugin()],
      config: { claude: { binaryPath: FAKE_CLI_PATH } },
    });
    const r = await host.kernel.action(host.space.id, "claude", "testPrompt");
    expect(r.ok).toBe(false);
    expect(r.message).toContain("claude setup-token");
    await host.dispose();
  });
});

describe("fixtures", () => {
  it("hold no personal data", () => {
    for (const name of readdirSync(FIXTURES)) {
      const text = readFileSync(`${FIXTURES}/${name}`, "utf8");
      expect(text, name).not.toMatch(/\/Users\/|nicolas|polvera|company-in-a-box|claude-501/i);
      expect(text, name).not.toMatch(/[\w.+-]+@[\w-]+\.[a-z]{2,}/);
    }
  });
});
