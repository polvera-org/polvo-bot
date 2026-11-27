// Design §6.1.5: the untrusted profile is enforced in the argv, whatever else the request carries
// (MCP, skills, network, extra allow rules, the permission tool).
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { removeRunDirs, tempRunRequest } from "@polvo/kernel/testing";

import { buildClaudeArgs, UNTRUSTED_DENIED } from "../src/args.js";
import { CLAUDE_CAPABILITIES } from "../src/harness.js";

const req = (over: Parameters<typeof tempRunRequest>[0] = {}) => {
  const r = tempRunRequest(over);
  removeRunDirs(r);
  return r;
};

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
const value = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

// Everything a standard run could be given, so the test proves the profile drops it.
const loaded = {
  mode: "start" as const,
  conversationId: "0c0e5f7e-0000-4000-8000-000000000001",
  settingsFile: "/run/claude-settings.json",
  mcpConfigFile: "/run/claude-mcp.json",
  instructionsFile: "/run/claude-instructions.md",
  pluginDir: "/run/skills-plugin",
  permissionTool: true,
  extraAllowedTools: ["Bash(make:*)"],
};
const untrusted = (permission: "read" | "edit") =>
  req({
    permission,
    profile: "untrusted",
    network: true,
    memoryDir: "/data/memory/agent",
    knowledgeDir: "/data/memory/_shared",
    mcp: { name: "polvo", url: "http://127.0.0.1:1/mcp", token: "t", tools: ["research_read"] },
  });

describe("untrusted argv (golden)", () => {
  it("read: Read, Glob, Grep only; dontAsk; no prompts, MCP, skills, shell or web", () => {
    const r = untrusted("read");
    const args = buildClaudeArgs({ req: r, ...loaded });
    expect(values(args, "--tools")).toEqual(["Read", "Glob", "Grep"]);
    expect(value(args, "--permission-mode")).toBe("dontAsk");
    expect(values(args, "--permission-prompts")).toEqual(["none"]);
    expect(args).not.toContain("--permission-prompt-tool");
    expect(args).not.toContain("--mcp-config");
    expect(args).not.toContain("--plugin-dir");
    expect(args).toContain("--strict-mcp-config");
    expect(values(args, "--setting-sources")).toEqual([""]);
    const allow = values(args, "--allowedTools");
    expect(allow).toEqual([`Read(/${resolve(r.workdir)}/**)`]);
    const deny = values(args, "--disallowedTools");
    for (const t of UNTRUSTED_DENIED) expect(deny).toContain(t);
    for (const t of ["Bash", "Skill", "WebFetch", "WebSearch"]) expect(deny).toContain(t);
    expect(deny.some((d) => d.startsWith("Read(//etc"))).toBe(true);
    expect(deny.some((d) => d.includes(resolve(r.runDir)))).toBe(true);
  });

  it("edit: adds Edit and Write in the folder, acceptEdits, still no shell or extra allows", () => {
    const r = untrusted("edit");
    const args = buildClaudeArgs({ req: r, ...loaded });
    expect(values(args, "--tools")).toEqual(["Read", "Glob", "Grep", "Edit", "Write"]);
    expect(value(args, "--permission-mode")).toBe("acceptEdits");
    expect(values(args, "--permission-prompts")).toEqual(["none"]);
    const allow = values(args, "--allowedTools");
    const wd = resolve(r.workdir);
    expect(allow).toEqual([`Read(/${wd}/**)`, `Edit(/${wd}/**)`]);
    expect(allow.join(" ")).not.toMatch(/Bash|make|mcp__|memory/);
  });

  it("never resumes", () => {
    const r = untrusted("read");
    expect(() => buildClaudeArgs({ req: r, ...loaded, mode: "resume" })).toThrow(/never resumes/);
  });

  it("Claude claims the profile", () => {
    expect(CLAUDE_CAPABILITIES.untrusted).toBe(true);
  });
});
