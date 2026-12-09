// The profile's pure parts on tool-call shapes Codex sent in the spikes, the per-run layout, the
// sign-in env, the launch script and the pin.
import { describe, expect, it } from "vitest";

import type { ToolCallView } from "@polvo/acp";
import { tempRunRequest } from "@polvo/kernel/testing";

import {
  API_KEY_AUTH_REQUEST,
  CODEX_BASE_CONFIG,
  CODEX_FORBIDDEN_MODES,
  CODEX_MODES,
  LAUNCH_SCRIPT,
  codexAppTool,
  codexDescribe,
  codexHomes,
  signInFile,
} from "../src/profile.js";
import { CODEX_CLI_VERSION, CODEX_PIN } from "../src/pin.js";
import { API_KEY, BINS, PROFILE } from "./support.js";

const view = (over: Partial<ToolCallView>): ToolCallView => ({ toolCallId: "c1", title: "", kind: "other", ...over });

/** The view the base merges from Codex's MCP `tool_call` and its id-only approval. */
const MCP_VIEW = view({
  title: "mcp.polvo.page_publish",
  kind: "execute",
  rawInput: { server: "polvo", tool: "page_publish", arguments: { slug: "home" } },
  meta: { is_mcp_tool_call: true },
});

describe("codexAppTool", () => {
  it("names the polvo tool of a marked MCP call, from rawInput or the title", () => {
    expect(codexAppTool(MCP_VIEW)).toBe("page_publish");
    expect(codexAppTool(view({ title: "mcp.polvo.agent_handoff", kind: "execute", meta: { is_mcp_tool_approval: true } }))).toBe(
      "agent_handoff",
    );
  });

  it("is null for another server, and for anything Codex did not mark as an MCP call", () => {
    expect(codexAppTool({ ...MCP_VIEW, rawInput: { server: "other", tool: "page_publish" } })).toBeNull();
    // A shell command titled like a polvo tool is still a shell command.
    expect(codexAppTool(view({ title: "mcp.polvo.page_publish", kind: "execute", rawInput: { command: "mcp.polvo.page_publish" } }))).toBeNull();
    expect(codexAppTool(view({ kind: "execute" }))).toBeNull();
  });
});

describe("codexDescribe", () => {
  it("gives stable names and canonical input keys", () => {
    expect(codexDescribe(view({ kind: "execute", title: "touch asked.txt", rawInput: { command: "touch asked.txt", cwd: "/w" } }))).toEqual({
      toolName: "shell",
      input: { command: "touch asked.txt" },
    });
    expect(codexDescribe(view({ kind: "execute", title: "ls", rawInput: { command: ["bash", "-lc", "ls"] } })).input).toEqual({
      command: "bash -lc ls",
    });
    expect(codexDescribe(view({ kind: "edit", title: "Editing files", locations: [{ path: "/w/a.ts" }] }))).toEqual({
      toolName: "edit",
      input: { file_path: "/w/a.ts" },
    });
    expect(codexDescribe(view({ kind: "read", title: "Read file 'a.ts'", locations: [{ path: "a.ts" }] }))).toEqual({
      toolName: "read",
      input: { file_path: "a.ts" },
    });
    expect(codexDescribe(view({ kind: "search", rawInput: { query: "todo" } }))).toEqual({ toolName: "search", input: { query: "todo" } });
    expect(codexDescribe(view({ kind: "fetch", rawInput: { url: "https://x.test" } }))).toEqual({
      toolName: "fetch",
      input: { url: "https://x.test" },
    });
    expect(codexDescribe(MCP_VIEW)).toEqual({ toolName: "mcp.polvo.page_publish", input: { slug: "home" } });
  });
});

describe("the profile's step kind", () => {
  it("an MCP call is other, though Codex sends it as kind execute; anything else is the ACP kind's", () => {
    // A polvo tool is `app` before this is asked (the base checks `appTool` first).
    expect(PROFILE.stepKind!({ ...MCP_VIEW, rawInput: { server: "github", tool: "search", arguments: {} } })).toBe("other");
    expect(PROFILE.stepKind!(view({ title: "mcp.github.search", kind: "execute", meta: { is_mcp_tool_approval: true } }))).toBe("other");
    expect(PROFILE.stepKind!(view({ kind: "execute", rawInput: { command: "ls" } }))).toBeNull();
  });
});

describe("the codex profile", () => {
  it("never allows a mode that lets the model approve or needs the sandbox", () => {
    expect(CODEX_MODES).toEqual({ read: "read-only", edit: "read-only" });
    expect(CODEX_FORBIDDEN_MODES).toEqual(["agent", "agent-full-access", "workspace-write"]);
  });

  it("keeps CODEX_HOME in the state folder and everything else in the run's folder", () => {
    const req = tempRunRequest({ stateDir: "/data/harness-state/abc" });
    const homes = codexHomes(req);
    expect(homes.env.CODEX_HOME).toBe("/data/harness-state/abc/codex/home");
    expect(homes.make).toEqual(["/data/harness-state/abc/codex/home"]);
    for (const p of homes.perRun) expect(p.startsWith(`${req.runDir}/`)).toBe(true);
    expect(homes.env.HOME!.startsWith(`${req.runDir}/`)).toBe(true);
  });

  it("carries an API key in env with the adapter's auth request, and nothing for a login", () => {
    expect(PROFILE.auth.env({ kind: "secret", value: API_KEY })).toEqual({
      CODEX_API_KEY: API_KEY,
      DEFAULT_AUTH_REQUEST: API_KEY_AUTH_REQUEST,
    });
    expect(PROFILE.auth.env({ kind: "login", home: "/h", user: "u" })).toEqual({});
    expect(PROFILE.auth.metered({ kind: "secret", value: API_KEY })).toBe(true);
    expect(PROFILE.auth.metered({ kind: "login", home: "/h", user: "u" })).toBe(false);
  });

  it("launches through a constant script; paths travel as arguments", () => {
    const req = tempRunRequest();
    const auth = { kind: "login" as const, home: "/home/dev", user: "dev" };
    const { argv, env } = PROFILE.launch({ req, bins: BINS, homes: codexHomes(req), auth });
    expect(argv.slice(0, 4)).toEqual(["/bin/sh", "-c", LAUNCH_SCRIPT, "codex-launch"]);
    expect(argv.slice(4)).toEqual([signInFile(req, auth), process.execPath, BINS.codex]);
    expect(signInFile(req, auth)).toBe("/home/dev/.codex/auth.json");
    expect(LAUNCH_SCRIPT).toContain('h="${CODEX_HOME:?}"');
    expect(env).toEqual({ INITIAL_AGENT_MODE: "read-only", CODEX_CONFIG: JSON.stringify(CODEX_BASE_CONFIG) });
  });
});

describe("CODEX_PIN", () => {
  it("pins the adapter and the Codex CLI exactly, every tarball on the npm registry with its integrity", () => {
    const manifest = JSON.parse(CODEX_PIN.manifest) as { dependencies: Record<string, string>; overrides: Record<string, string> };
    expect(manifest.dependencies).toEqual({ [CODEX_PIN.package]: CODEX_PIN.version });
    expect(manifest.overrides).toEqual({ "@openai/codex": CODEX_CLI_VERSION });
    const lock = JSON.parse(CODEX_PIN.lockfile) as { packages: Record<string, { version?: string; resolved?: string; integrity?: string }> };
    expect(lock.packages[`node_modules/${CODEX_PIN.package}`]?.version).toBe(CODEX_PIN.version);
    expect(lock.packages["node_modules/@openai/codex"]?.version).toBe(CODEX_CLI_VERSION);
    for (const [key, p] of Object.entries(lock.packages)) {
      if (!key) continue;
      expect(p.resolved).toMatch(/^https:\/\/registry\.npmjs\.org\//);
      expect(p.integrity).toMatch(/^sha512-/);
    }
    // The platform builds of Codex are optional packages: never installed with --omit=optional.
    expect("omitOptional" in CODEX_PIN).toBe(false);
  });
});

describe("reservedEnv (#394)", () => {
  it("keeps the OpenAI variables to Codex: its adapter reads OPENAI_API_KEY and its commands lose it", () => {
    expect(PROFILE.reservedEnv).toEqual(["OPENAI_API_KEY", "OPENAI_BASE_URL", "OPENAI_API_BASE"]);
  });
});
