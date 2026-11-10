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
  req?: Parameters<typeof tempRunRequest>[0];
}) {
  const host = await createTestHost({
    plugins: [createClaudePlugin()],
    env: o.env ?? {},
    secrets: { claude: o.secrets ?? {} },
    config: { claude: { binaryPath: FAKE_CLI_PATH, ...o.config } },
  });
  const harness = host.registry.harness("claude")!;
  const req = tempRunRequest(o.req);
  const p = await harness.prepare(req);
  const at = p.argv.indexOf("--settings");
  const settings = JSON.parse(readFileSync(p.argv[at + 1]!, "utf8")) as {
    autoMemoryEnabled?: boolean;
    permissions?: { disableBypassPermissionsMode?: string };
    sandbox?: {
      enabled: boolean;
      failIfUnavailable: boolean;
      allowUnsandboxedCommands: boolean;
      filesystem: Record<string, string[]>;
      network: { allowedDomains: string[] };
    };
  };
  await p.cleanup();
  removeRunDirs(req);
  await host.dispose();
  return { p, req, settings };
}

const flag = (argv: string[], f: string) => argv[argv.indexOf(f) + 1];
const withMcp: Parameters<typeof tempRunRequest>[0] = {
  mcp: { name: "polvo", url: "http://127.0.0.1:9/mcp", token: "t", tools: [] },
};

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
          "CLAUDE_CODE_DISABLE_AUTO_MEMORY",
        ]),
      ].sort(),
    );
  });

  it("development: shell commands sandboxed, HOME unreadable but the checkout and build tools", async () => {
    const { p, req, settings } = await prepared({
      env: {
        POLVO_ISOLATION: "none",
        HOME: "/Users/dev",
        USER: "dev",
        POLVO_BUILD_PATH: "/Users/dev/.nvm/versions/node/v22/bin:/opt/pnpm:/usr/bin:/opt/pnpm",
      },
      req: { network: true },
    });
    expect(settings.autoMemoryEnabled).toBe(false);
    expect(settings.permissions?.disableBypassPermissionsMode).toBe("disable");
    const sb = settings.sandbox!;
    expect(sb).toMatchObject({
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
    });
    expect(sb.filesystem.denyRead).toEqual(["/Users/dev", req.runDir]);
    expect(sb.filesystem.allowRead).toEqual(
      expect.arrayContaining([
        req.workdir,
        "/Users/dev/.nvm/versions/node/v22",
        "/opt/pnpm",
        "/usr",
      ]),
    );
    expect(sb.filesystem.allowWrite).toContain(req.workdir);
    expect(sb.filesystem.allowWrite).not.toContain("/Users/dev");
    expect(sb.filesystem.denyWrite).toContain(req.runDir);
    expect(sb.network.allowedDomains).toContain("registry.npmjs.org");
    // build tools first on PATH, once each, then the run's own PATH
    const path = p.env.PATH!.split(":");
    expect(path.slice(0, 3)).toEqual([
      "/Users/dev/.nvm/versions/node/v22/bin",
      "/opt/pnpm",
      "/usr/bin",
    ]);
    expect(new Set(path).size).toBe(path.length);
    expect(path).toEqual(expect.arrayContaining(req.env.PATH!.split(":")));
  });

  it("development: network off gives shell commands no hosts", async () => {
    const { settings } = await prepared({
      env: { POLVO_ISOLATION: "none", HOME: "/Users/dev", USER: "dev" },
      req: { network: false },
    });
    expect(settings.sandbox!.network.allowedDomains).toEqual([]);
  });

  it("development: prompts go to the permission tool unless the host says it is unavailable", async () => {
    const dev = { POLVO_ISOLATION: "none", HOME: "/Users/dev", USER: "dev" };
    const on = await prepared({ env: dev, req: withMcp });
    expect(flag(on.p.argv, "--permission-prompts")).toBe("host");
    expect(flag(on.p.argv, "--permission-prompt-tool")).toBe("mcp__polvo__permission");
    const off = await prepared({
      env: { ...dev, POLVO_PERMISSION_TOOL: "unavailable" },
      req: withMcp,
    });
    expect(flag(off.p.argv, "--permission-prompts")).toBe("none");
  });

  it("homelab: no sandbox settings, prompts refused, PATH untouched without a build path", async () => {
    const { p, req, settings } = await prepared({ env: { HOME: "/Users/dev" }, req: withMcp });
    expect(settings.sandbox).toBeUndefined();
    expect(settings.autoMemoryEnabled).toBe(false);
    expect(flag(p.argv, "--permission-prompts")).toBe("none");
    expect(p.env.PATH).toBe(req.env.PATH);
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
