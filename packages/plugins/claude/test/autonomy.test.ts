// Work without asking (workspace container design 9.3, W11), as the Claude adapter builds it. The
// rules come from spike S8 on CLI 2.1.322 (docs/research/workspace-container-spike-s7-s8.md).
import { describe, expect, it } from "vitest";

import { summaryRequest, type RunRequest } from "@polvo/kernel";
import { FAKE_CLI_PATH, removeRunDirs, tempRunRequest } from "@polvo/kernel/testing";

import {
  autonomousRun,
  buildClaudeArgs,
  SKIP_PERMISSIONS_FLAG,
  writeDeniesWithoutEdit,
} from "../src/args.js";
import { CLAUDE_CAPABILITIES, createClaudeHarness, withoutForbidden } from "../src/harness.js";
import { claudeSettings } from "../src/settings.js";

const POOL = { uid: 61000, gid: 61000 };
/** The run's per-run model proxy grant. Not a real token shape. */
const GRANT = { url: "http://127.0.0.1:4422", token: "polvo-run-not-a-real-token" };
/** The per-run process limits (W12), as the engine sets them. */
const LIMITS = { processes: 1024, dataBytes: 8 * 1024 ** 3, fileBytes: 1024 ** 3, openFiles: 8192 };
/** What the engine's gate hands over for an autonomous run. */
const AUTO = { autonomy: true, runAs: POOL, modelProxy: GRANT, processLimits: LIMITS } as const;

const req = (over: Partial<RunRequest> = {}): RunRequest => {
  const r = tempRunRequest(over);
  removeRunDirs(r);
  return r;
};

/** The values after a variadic flag, up to the next flag. */
function values(args: string[], flag: string): string[] {
  const at = args.indexOf(flag);
  if (at === -1) return [];
  const out: string[] = [];
  for (const a of args.slice(at + 1)) {
    if (a.startsWith("--")) break;
    out.push(a);
  }
  return out;
}

const base = {
  mode: "start" as const,
  conversationId: "0c0e5f7e-0000-4000-8000-000000000001",
  settingsFile: "/run/claude-settings.json",
  mcpConfigFile: "/run/claude-mcp.json",
  instructionsFile: "/run/claude-instructions.md",
  pluginDir: null,
  permissionTool: true,
};
const mcp = { name: "polvo" as const, url: "http://127.0.0.1:1/mcp", token: "tok", tools: ["wait"] };
const args = (over: Partial<RunRequest>) => buildClaudeArgs({ ...base, req: req(over) });

const PERMISSION_FLAGS = [
  "--permission-mode",
  "--permission-prompts",
  "--permission-prompt-tool",
  "--allowedTools",
];

describe("claude: work without asking", () => {
  it("the capability is declared, so the engine's gate may ask", () => {
    expect(CLAUDE_CAPABILITIES.autonomy).toBe(true);
  });

  it("autonomous: the skip flag replaces the permission mode, the prompts and the allow list", () => {
    const a = args({ ...AUTO, mcp, network: true });
    expect(a).toContain(SKIP_PERMISSIONS_FLAG);
    expect(SKIP_PERMISSIONS_FLAG).toBe("--dangerously-skip-permissions");
    for (const f of PERMISSION_FLAGS) expect(a).not.toContain(f);
    // Kept: no settings layers, strict MCP, the tool list, the deny list and the limits.
    expect(a[a.indexOf("--setting-sources") + 1]).toBe("");
    expect(a).toContain("--strict-mcp-config");
    expect(values(a, "--tools")).toEqual(["Read", "Write", "Edit", "Glob", "Grep", "Bash", "WebFetch", "WebSearch"]);
    expect(values(a, "--disallowedTools")).toEqual(
      expect.arrayContaining(["Bash(curl:*)", "Bash(git push:*)", "Edit(.claude/**)", "Edit(**/.claude/**)"]),
    );
    expect(a).toContain("--max-turns");
    expect(a).toContain("--max-budget-usd");
  });

  it("never combined with --restricted", () => {
    for (const r of [
      { ...AUTO },
      { ...AUTO, mcp },
      { autonomy: false, runAs: POOL },
    ])
      expect(args(r)).not.toContain("--restricted");
  });

  it("off unless asked: a run without `autonomy` is built as before", () => {
    const a = args({ runAs: POOL, mcp });
    expect(a).not.toContain(SKIP_PERMISSIONS_FLAG);
    expect(a[a.indexOf("--permission-mode") + 1]).toBe("acceptEdits");
    expect(values(a, "--allowedTools").length).toBeGreaterThan(0);
  });

  it("never as root, and never without a run user", () => {
    for (const runAs of [null, { uid: 0, gid: 0 }, { uid: 0, gid: 61000 }, { uid: 61000, gid: 0 }]) {
      const a = args({ ...AUTO, runAs });
      expect(a).not.toContain(SKIP_PERMISSIONS_FLAG);
      expect(a).toContain("--permission-mode");
    }
  });

  it("untrusted runs never skip permissions, whatever the request says", () => {
    for (const permission of ["read", "edit"] as const) {
      const a = args({ ...AUTO, profile: "untrusted", permission });
      expect(a).not.toContain(SKIP_PERMISSIONS_FLAG);
      expect(a).toContain("--permission-mode");
    }
    expect(autonomousRun({ ...AUTO, profile: "untrusted", permission: "edit" })).toBe(false);
  });

  it("never without the model proxy: the owner's sign-in would be in the run's env (M1)", () => {
    for (const modelProxy of [undefined, null]) {
      const r = { ...AUTO, mcp, modelProxy };
      expect(autonomousRun({ ...r, permission: "edit" })).toBe(false);
      const a = args(r);
      expect(a).not.toContain(SKIP_PERMISSIONS_FLAG);
      expect(a[a.indexOf("--permission-mode") + 1]).toBe("acceptEdits");
      const settings = claudeSettings(req(r), null) as { permissions?: { disableBypassPermissionsMode?: string } };
      expect(settings.permissions?.disableBypassPermissionsMode).toBe("disable");
    }
  });

  it("turns off the CLI's commit and PR attribution", () => {
    for (const sandbox of [null, { home: "/home/o", buildPath: [] }]) {
      const settings = claudeSettings(req(), sandbox) as Record<string, unknown>;
      expect(settings.attribution).toEqual({ commit: "", pr: "" });
      expect(settings.includeCoAuthoredBy).toBe(false);
    }
  });

  it("never without the per-run process limits (m2)", () => {
    for (const processLimits of [undefined, null]) {
      const r = { ...AUTO, mcp, processLimits };
      expect(autonomousRun({ ...r, permission: "edit" })).toBe(false);
      const a = args(r);
      expect(a).not.toContain(SKIP_PERMISSIONS_FLAG);
      expect(a[a.indexOf("--permission-mode") + 1]).toBe("acceptEdits");
      const settings = claudeSettings(req(r), null) as { permissions?: { disableBypassPermissionsMode?: string } };
      expect(settings.permissions?.disableBypassPermissionsMode).toBe("disable");
    }
    expect(autonomousRun({ ...AUTO, permission: "edit" })).toBe(true);
  });

  it("a read run or a summary never skips permissions", () => {
    expect(args({ ...AUTO, permission: "read" })).not.toContain(SKIP_PERMISSIONS_FLAG);
    const summary = summaryRequest(req({ ...AUTO, conversationId: "c1" }));
    expect(summary.autonomy).toBe(false);
    const a = buildClaudeArgs({ ...base, mode: "resume", req: { ...summary, autonomy: true } });
    expect(a).not.toContain(SKIP_PERMISSIONS_FLAG);
  });
});

describe("claude: every Write deny has its Edit twin (Write rules match nothing on 2.1.322)", () => {
  const shapes: [string, Partial<RunRequest>][] = [
    ["edit", {}],
    ["read", { permission: "read" }],
    ["autonomous", { ...AUTO, mcp }],
    ["untrusted", { profile: "untrusted" }],
    ["memory outside", { memoryDir: "/srv/polvo/memory/abc/agent" }],
    ["extra folders", { extraDirs: ["/var/lib/polvo/checkouts/abc/s1-api", "/var/lib/polvo/checkouts/abc/s1-web"] }],
    ["checkout in /home", { workdir: "/home/dev/work" }],
  ];
  it.each(shapes)("%s", (_name, over) => {
    const deny = values(args(over), "--disallowedTools");
    expect(deny.some((r) => r.startsWith("Write("))).toBe(true);
    expect(writeDeniesWithoutEdit(deny)).toEqual([]);
  });

  it("the check itself catches a Write rule shipped alone", () => {
    expect(writeDeniesWithoutEdit(["Write(.claude/**)", "Edit(x/**)", "Write(x/**)"])).toEqual([
      "Write(.claude/**)",
    ]);
  });
});

describe("claude: the run's environment and settings", () => {
  it("IS_SANDBOX never reaches a run, autonomous or not", async () => {
    // No run user here: this test cannot hand files to another uid. The variable goes from every run.
    for (const autonomy of [true, false]) {
      const r = tempRunRequest({ autonomy });
      r.env.IS_SANDBOX = "1";
      const p = await createClaudeHarness({ bin: FAKE_CLI_PATH }).prepare(r);
      await p.cleanup();
      removeRunDirs(r);
      expect(p.env).not.toHaveProperty("IS_SANDBOX");
    }
    expect(withoutForbidden({ IS_SANDBOX: "1", HOME: "/h" })).toEqual({ HOME: "/h" });
  });

  it("bypass stays disabled in the settings file, except on an autonomous run", () => {
    const of = (over: Partial<RunRequest>) =>
      claudeSettings(req(over), null) as { permissions?: { disableBypassPermissionsMode?: string } };
    expect(of({ runAs: POOL }).permissions?.disableBypassPermissionsMode).toBe("disable");
    expect(of({ ...AUTO, runAs: { uid: 0, gid: 0 } }).permissions?.disableBypassPermissionsMode).toBe("disable");
    expect(of({ ...AUTO, profile: "untrusted" }).permissions?.disableBypassPermissionsMode).toBe(
      "disable",
    );
    expect(of({ ...AUTO }).permissions).toBeUndefined();
  });
});
