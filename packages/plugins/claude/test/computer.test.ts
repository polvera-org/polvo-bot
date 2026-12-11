// A computer run (agent's computer design 3, 7, G4), as the Claude adapter builds it: the shell
// denies dropped, the web tools on, the engine's env passed through, the CLI by absolute path.
// Standard and untrusted runs are pinned unchanged beside it.
import { afterAll, describe, expect, it } from "vitest";

import type { RunRequest } from "@polvo/kernel";
import { AGENT_BIN_DIR, buildHarnessEnv } from "@polvo/kernel/harness";
import { removeRunDirs, tempRunRequest } from "@polvo/kernel/testing";

import { buildClaudeArgs, computerRun, DENIED_SHELL } from "../src/args.js";
import { computerBin, createClaudeHarness, HARNESS_DIR } from "../src/harness.js";

const made: RunRequest[] = [];
afterAll(() => made.forEach(removeRunDirs));
const req = (over: Partial<RunRequest> = {}): RunRequest => {
  const r = tempRunRequest(over);
  made.push(r);
  return r;
};

const BOX = { computer: { box: true, credential: false } } as const;
const BIN = `${HARNESS_DIR}/claude/current/claude`;
const base = {
  mode: "start" as const,
  conversationId: "0c0e5f7e-0000-4000-8000-000000000001",
  settingsFile: "/run/claude-settings.json",
  mcpConfigFile: null,
  instructionsFile: null,
  pluginDir: null,
  permissionTool: false,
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
const args = (over: Partial<RunRequest>) => buildClaudeArgs({ ...base, req: req(over) });
const WEB = ["WebFetch", "WebSearch"];

describe("args by run type", () => {
  it("standard: git, curl and wget denied, no web tools without network", () => {
    const a = args({});
    for (const rule of DENIED_SHELL) expect(values(a, "--disallowedTools")).toContain(rule);
    expect(values(a, "--disallowedTools")).toEqual(expect.arrayContaining(WEB));
    expect(values(a, "--tools")).not.toEqual(expect.arrayContaining(["WebFetch"]));
  });

  it("computer: no shell denies, web tools offered and allowed, the other denies kept", () => {
    const a = args({ ...BOX });
    const deny = values(a, "--disallowedTools");
    for (const rule of DENIED_SHELL) expect(deny).not.toContain(rule);
    for (const t of WEB) expect(deny).not.toContain(t);
    expect(values(a, "--tools")).toEqual(expect.arrayContaining([...WEB, "Bash"]));
    expect(values(a, "--allowedTools")).toEqual(expect.arrayContaining(WEB));
    expect(deny).toContain("Read(**/.env*)");
    expect(deny).toContain("Edit(**/.claude/**)");
  });

  it("untrusted: a computer grant changes nothing", () => {
    // One request, so both carry the same run folder paths; only the grant differs.
    const r = req({ profile: "untrusted" });
    const plain = buildClaudeArgs({ ...base, req: r });
    const boxed = buildClaudeArgs({ ...base, req: { ...r, ...BOX } });
    expect(boxed.slice(boxed.indexOf("--disallowedTools"))).toEqual(
      plain.slice(plain.indexOf("--disallowedTools")),
    );
    expect(values(boxed, "--tools")).toEqual(values(plain, "--tools"));
    for (const rule of DENIED_SHELL) expect(values(boxed, "--disallowedTools")).toContain(rule);
    expect(computerRun({ profile: "untrusted", ...BOX })).toBe(false);
  });

  it("box false or null is a standard run", () => {
    expect(computerRun({ computer: { box: false, credential: true } })).toBe(false);
    expect(computerRun({ computer: null })).toBe(false);
    expect(computerRun({ ...BOX, purpose: "summary" })).toBe(false);
    expect(computerRun({ ...BOX, purpose: "compact" })).toBe(false);
  });
});

describe("the binary of a computer run", () => {
  it("an absolute path under the harness folder", () => {
    expect(computerBin(BIN, undefined)).toBe(BIN);
  });

  it("anything else is refused, never looked up on the run's PATH", () => {
    expect(() => computerBin("/home/polvo/.local/bin/claude", undefined)).toThrow(HARNESS_DIR);
    expect(() => computerBin(`${HARNESS_DIR}/../home/x/claude`, undefined)).toThrow(HARNESS_DIR);
    expect(() => computerBin("claude-not-on-any-path", "/nonexistent")).toThrow(HARNESS_DIR);
  });

  it("prepare: refused from elsewhere, and the engine's env passed through unchanged", async () => {
    const r = req({ ...BOX, network: true });
    r.env = buildHarnessEnv({
      home: r.home,
      proxyUrl: "http://127.0.0.1:3128",
      computer: { gitUser: null, broker: null },
    });
    const h = createClaudeHarness({ bin: BIN, buildPath: ["/build/bin"] });
    const p = await h.prepare(r);
    expect(p.argv[0]).toBe(BIN);
    // No buildPath in front: the agent's shims stay first.
    expect(p.env.PATH).toBe(r.env.PATH);
    expect((p.env.PATH ?? "").split(":")[0]).toBe(AGENT_BIN_DIR);
    for (const [k, v] of Object.entries(r.env)) expect(p.env[k]).toBe(v);
    await p.cleanup();

    await expect(
      createClaudeHarness({ bin: "/usr/local/bin/claude" }).prepare(req({ ...BOX })),
    ).rejects.toThrow(HARNESS_DIR);
  });

  it("a standard run still gets buildPath first", async () => {
    const r = req();
    const p = await createClaudeHarness({ bin: BIN, buildPath: ["/build/bin"] }).prepare(r);
    expect((p.env.PATH ?? "").split(":")[0]).toBe("/build/bin");
    await p.cleanup();
  });
});
