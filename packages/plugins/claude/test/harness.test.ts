// What the adapter hands the CLI (via the fake CLI's echo), the files it writes, auth, probe.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { RunRequest } from "@polvo/kernel";
import { buildHarnessEnv } from "@polvo/kernel/harness";
import { collectRun, FAKE_CLI_PATH, removeRunDirs, tempRunRequest } from "@polvo/kernel/testing";

import {
  CLAUDE_ADAPTER_ENV,
  CLAUDE_CAPABILITIES,
  CLAUDE_MCP_IDLE_TIMEOUT_MS,
  createClaudeHarness,
  deepCheck,
  parseLoggedIn,
  resolveBin,
} from "../src/harness.js";
import { skillMarkdown } from "../src/files.js";
import { fixedAuth, type ClaudeAuth } from "../src/auth.js";
import { fixture, lines, sessionOf } from "./support.js";

const made: RunRequest[] = [];
const temps: string[] = [];
afterAll(() => {
  made.forEach(removeRunDirs);
  temps.forEach((t) => rmSync(t, { recursive: true, force: true }));
});
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), "polvo-claude-test-"));
  temps.push(d);
  return d;
};
function req(over: Partial<RunRequest> = {}): RunRequest {
  const r = tempRunRequest(over);
  made.push(r);
  return r;
}
const harness = (auth: ClaudeAuth = { kind: "token", value: "sk-ant-oat01-test" }, extra = {}) =>
  createClaudeHarness({ bin: FAKE_CLI_PATH, auth: fixedAuth(auth), ...extra });

interface Echo {
  argv: string[];
  stdin: string;
  env: Record<string, string>;
  cwd: string;
}
async function echoRun(h: ReturnType<typeof createClaudeHarness>, r: RunRequest): Promise<Echo> {
  const file = join(temp(), "echo.json");
  r.env.FAKE_CLI_SCENARIO = "echo";
  r.env.FAKE_CLI_ECHO_FILE = file;
  await collectRun(await h.start(r));
  return JSON.parse(readFileSync(file, "utf8")) as Echo;
}
const nodeOwned = (env: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(env).filter(
      ([k]) => !["__CF_USER_TEXT_ENCODING", "PWD", "SHLVL", "_"].includes(k),
    ),
  );

describe("what a run gets", () => {
  it("prompt and attachments on stdin, exactly req.env plus adapter variables and the token", async () => {
    const r = req({ attachments: [{ path: "uploads/shot.png", mime: "image/png" }] });
    const echo = await echoRun(harness(), r);
    expect(echo.stdin).toContain(r.prompt);
    expect(echo.stdin).toContain("- uploads/shot.png (image/png)");
    expect(echo.argv.join(" ")).not.toContain(r.prompt);
    expect(echo.cwd).toBe(realpathSync(r.workdir));
    expect(nodeOwned(echo.env)).toEqual({
      ...CLAUDE_ADAPTER_ENV,
      ...r.env,
      CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-test",
    });
    expect(echo.env.MCP_TOOL_TIMEOUT).toBe("300000");
    expect(echo.env.CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT).toBe("300000");
  });

  // Issue 244: the CLI aborts an HTTP MCP call that sends no response and no progress for its idle
  // timeout (5 minutes by default), whatever MCP_TOOL_TIMEOUT says. A hold past it lost the
  // pending handle of a long `delegate`, so the hold ends a minute before either limit.
  it("answers a held call with a handle a minute before the CLI would give up on it", () => {
    expect(CLAUDE_MCP_IDLE_TIMEOUT_MS).toBe(300_000);
    expect(CLAUDE_CAPABILITIES.toolCallHoldMs).toBe(240_000);
    expect(CLAUDE_ADAPTER_ENV.CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT).toBe(
      String(CLAUDE_MCP_IDLE_TIMEOUT_MS),
    );
    expect(Number(CLAUDE_ADAPTER_ENV.MCP_TOOL_TIMEOUT)).toBe(CLAUDE_MCP_IDLE_TIMEOUT_MS);
  });

  it("the run's context opens stdin in a nonce frame; the system prompt file is the instructions alone", async () => {
    const r = req({ instructions: "Be brief.", context: "Now: 2026-11-25T00:00:00.000Z", prompt: "fix it" });
    const p = await harness().prepare(r);
    const file = p.argv[p.argv.indexOf("--append-system-prompt-file") + 1]!;
    expect(readFileSync(file, "utf8")).toBe("Be brief.");
    const echo = await echoRun(harness(), r);
    const m = /^<polvo-context-([0-9a-f]{16})>\n/.exec(echo.stdin);
    expect(m).not.toBeNull();
    const n = m![1]!;
    expect(echo.stdin).toContain("\nNow: 2026-11-25T00:00:00.000Z\n</polvo-context-" + n + ">");
    expect(echo.stdin.endsWith(`<owner-message-${n}>\nfix it\n</owner-message-${n}>`)).toBe(true);
    // No context: stdin is the prompt as before.
    expect((await echoRun(harness(), req({ prompt: "plain" }))).stdin).toBe("plain");
  });

  it("an API key goes in ANTHROPIC_API_KEY", async () => {
    const echo = await echoRun(harness({ kind: "token", value: "sk-ant-api03-x" }), req());
    expect(echo.env.ANTHROPIC_API_KEY).toBe("sk-ant-api03-x");
    expect(echo.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
  });

  it("development login: the user's HOME and USER, and nothing else from the host", async () => {
    process.env.POLVO_LEAK_CHECK = "leak";
    try {
      const r = req();
      const echo = await echoRun(harness({ kind: "login", home: "/Users/dev", user: "dev" }), r);
      expect(nodeOwned(echo.env)).toEqual({
        ...CLAUDE_ADAPTER_ENV,
        ...r.env,
        HOME: "/Users/dev",
        USER: "dev",
        LOGNAME: "dev",
      });
      expect(Object.values(echo.env)).not.toContain("leak");
    } finally {
      delete process.env.POLVO_LEAK_CHECK;
    }
  });

  it("a credential the host already put in req.env wins; auth is not asked", async () => {
    let asked = 0;
    const h = createClaudeHarness({
      bin: FAKE_CLI_PATH,
      auth: (fn) => {
        asked += 1;
        return fn({ kind: "token", value: "other" });
      },
    });
    const r = req();
    r.env.CLAUDE_CODE_OAUTH_TOKEN = "from-host";
    const echo = await echoRun(h, r);
    expect(echo.env.CLAUDE_CODE_OAUTH_TOKEN).toBe("from-host");
    expect(asked).toBe(0);
  });

  it("the run's conversation id is on argv and reported first", async () => {
    const h = createClaudeHarness({ bin: FAKE_CLI_PATH, uuid: () => sessionOf("tool") });
    const r = req();
    r.env.FAKE_CLI_FIXTURE = fixture("tool.jsonl");
    const { events } = await collectRun(await h.start(r));
    expect(events[0]).toEqual({ kind: "conversation", id: sessionOf("tool") });
    expect(events.filter((e) => e.kind === "error")).toEqual([]);
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true, text: "done" });
  });

  it("a crash after a tool started still ends that tool", async () => {
    const all = lines("tool");
    const afterStart =
      all.findIndex(
        (l) => JSON.stringify(l).includes('"type":"tool_use"') && l.type === "assistant",
      ) + 1;
    const r = req();
    Object.assign(r.env, {
      FAKE_CLI_FIXTURE: fixture("tool.jsonl"),
      FAKE_CLI_SCENARIO: "crash",
      FAKE_CLI_LINES: String(afterStart),
    });
    const { events } = await collectRun(await harness().start(r));
    const tools = events.filter((e) => e.kind === "tool");
    expect(tools.map((t) => t.kind === "tool" && [t.phase, t.ok])).toEqual([
      ["start", undefined],
      ["end", false],
    ]);
    expect(events.at(-1)).toMatchObject({ kind: "error", fatal: true });
  });
});

describe("per-run files", () => {
  it("MCP config, instructions and skills in the run directory, private, and removed by cleanup", async () => {
    const r = req({
      instructions: "Be brief.",
      mcp: {
        name: "polvo",
        url: "http://127.0.0.1:4421/mcp",
        token: "run-token",
        tools: ["page_publish"],
      },
      skills: [
        {
          name: "Site builder",
          description: "Use when\nasked to build a site.",
          body: "Run it.",
          files: [{ path: "refs/a.md", content: "A" }],
        },
        { name: "site builder", description: "Second one.", body: "Two." },
      ],
    });
    const p = await harness().prepare(r);
    const at = (flag: string) => p.argv[p.argv.indexOf(flag) + 1]!;
    const mcp = at("--mcp-config");
    expect(mcp.startsWith(r.runDir)).toBe(true);
    // S-03: the run user's alone.
    expect(statSync(mcp).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(mcp, "utf8"))).toEqual({
      mcpServers: {
        polvo: {
          type: "http",
          url: "http://127.0.0.1:4421/mcp",
          headers: { Authorization: "Bearer run-token" },
        },
      },
    });
    expect(readFileSync(at("--append-system-prompt-file"), "utf8")).toBe("Be brief.");
    const plugin = at("--plugin-dir");
    expect(
      JSON.parse(readFileSync(join(plugin, ".claude-plugin", "plugin.json"), "utf8")),
    ).toMatchObject({ name: "polvo" });
    expect(readFileSync(join(plugin, "skills", "site-builder", "SKILL.md"), "utf8")).toBe(
      '---\nname: site-builder\ndescription: "Use when asked to build a site."\n---\n\nRun it.\n',
    );
    expect(readFileSync(join(plugin, "skills", "site-builder", "refs", "a.md"), "utf8")).toBe("A");
    expect(readFileSync(join(plugin, "skills", "site-builder-2", "SKILL.md"), "utf8")).toContain(
      "Two.",
    );
    await p.cleanup();
    expect(readdirSync(r.runDir)).toEqual([]);
  });

  /** A run with skills and the space's state folder, as the engine gives one. */
  const withState = (over: Partial<RunRequest> = {}): RunRequest => {
    const r = req({
      skills: [
        { name: "Work loop", description: "d", body: "b", files: [{ path: "references/board.md", content: "B" }] },
      ],
      ...over,
    });
    r.stateDir = join(r.workdir, "..", "state");
    mkdirSync(r.stateDir);
    return r;
  };
  const listAfter = (argv: string[], flag: string) => {
    const out: string[] = [];
    for (const a of argv.slice(argv.indexOf(flag) + 1)) {
      if (a.startsWith("--")) break;
      out.push(a);
    }
    return out;
  };

  it("the skills plugin lives in the state folder, readable, never writable; the run folder stays shut", async () => {
    const r = withState({
      instructions: "Be brief.",
      mcp: { name: "polvo", url: "http://127.0.0.1:4421/mcp", token: "run-token", tools: [] },
    });
    const p = await harness().prepare(r);
    const plugin = p.argv[p.argv.indexOf("--plugin-dir") + 1]!;
    try {
      expect(plugin).toMatch(new RegExp(`^${join(resolve(r.stateDir!), "claude", "skills")}/[0-9a-f]{32}$`));
      expect(readFileSync(join(plugin, "skills", "work-loop", "references", "board.md"), "utf8")).toBe("B");
      // Nothing of the plugin in the run folder, which stays denied whole.
      expect(readdirSync(r.runDir)).not.toContain("claude-plugin");
      const runDir = resolve(r.runDir);
      const deny = listAfter(p.argv, "--disallowedTools");
      expect(deny).toEqual(expect.arrayContaining(["Read", "Edit", "Write"].map((t) => `${t}(/${runDir}/**)`)));
      expect(listAfter(p.argv, "--allowedTools")).toContain(`Read(/${plugin}/**)`);
      expect(deny).toEqual(expect.arrayContaining([`Edit(/${plugin}/**)`, `Write(/${plugin}/**)`]));
    } finally {
      await p.cleanup();
    }
    // Kept for the next run with the same skills; the run's own files are gone.
    expect(existsSync(join(plugin, "skills", "work-loop", "SKILL.md"))).toBe(true);
    expect(readdirSync(r.runDir)).toEqual([]);
  });

  it("a run refused after its files were written leaves none of them behind", async () => {
    // An untrusted run never resumes: buildClaudeArgs refuses it after writeRunFiles ran.
    const r = req({ profile: "untrusted", conversationId: "c-1", instructions: "Be brief." });
    await expect(harness().prepare(r)).rejects.toThrow(/never resumes/);
    expect(readdirSync(r.runDir)).toEqual([]);
  });

  it("the skills folder outlives the run, however it ends, and is shared by the next run", async () => {
    /** What is under `<stateDir>/claude/`: `skills/<hash>` only, nothing named for a run. */
    const tree = (r: RunRequest) => {
      const claude = join(r.stateDir!, "claude");
      expect(readdirSync(claude)).toEqual(["skills"]);
      const hashes = readdirSync(join(claude, "skills"));
      for (const h of hashes) expect(h).toMatch(/^[0-9a-f]{32}$/);
      expect(hashes.join(" ")).not.toContain(r.runId);
      return hashes;
    };
    const ok = withState();
    await echoRun(harness(), ok);
    const [hash] = tree(ok);
    expect(existsSync(join(ok.stateDir!, "claude", "skills", hash!, "skills", "work-loop", "SKILL.md"))).toBe(true);
    // A second run of the space with the same skills finds the same folder.
    const again = { ...withState(), stateDir: ok.stateDir! };
    const p = await harness().prepare(again);
    expect(p.argv[p.argv.indexOf("--plugin-dir") + 1]).toBe(join(resolve(ok.stateDir!), "claude", "skills", hash!));
    await p.cleanup();
    expect(tree(ok)).toEqual([hash]);
    const crashed = withState();
    Object.assign(crashed.env, { FAKE_CLI_FIXTURE: fixture("reply.jsonl"), FAKE_CLI_SCENARIO: "crash" });
    const { events } = await collectRun(await harness().start(crashed));
    expect(events.at(-1)).toMatchObject({ kind: "error", fatal: true });
    expect(tree(crashed)).toHaveLength(1);
    // A bad skill file fails the run before any process, and leaves nothing in the state folder.
    const bad = withState({
      skills: [{ name: "bad", description: "d", body: "b", files: [{ path: "../../escape.md", content: "x" }] }],
    });
    const failed = await collectRun(await harness().start(bad));
    expect(failed.events.at(-1)).toMatchObject({ kind: "error", fatal: true });
    expect(readdirSync(bad.stateDir!)).toEqual([]);
  });

  it("a skill file that escapes its directory fails the run before any process", async () => {
    const r = req({
      skills: [
        {
          name: "bad",
          description: "d",
          body: "b",
          files: [{ path: "../../escape.md", content: "x" }],
        },
      ],
    });
    const { events } = await collectRun(await harness().start(r));
    expect(events.at(-1)).toMatchObject({ kind: "error", fatal: true });
    expect((events.at(-1) as { message: string }).message).toContain("escapes");
    expect(readdirSync(r.runDir)).toEqual([]);
  });

  it("a summary run gets no skills and no app tools", async () => {
    const r = req({
      purpose: "summary",
      permission: "read",
      mcp: { name: "polvo", url: "u", token: "t", tools: ["x_y"] },
      skills: [{ name: "s", description: "d", body: "b" }],
    });
    const p = await harness().prepare(r);
    expect(p.argv).not.toContain("--mcp-config");
    expect(p.argv).not.toContain("--plugin-dir");
    await p.cleanup();
  });

  it("a compact run gets no skills and no app tools either", async () => {
    const r = req({
      purpose: "compact",
      prompt: "/compact",
      permission: "read",
      mcp: { name: "polvo", url: "u", token: "t", tools: ["x_y"] },
      skills: [{ name: "s", description: "d", body: "b" }],
    });
    const p = await harness().prepare(r);
    expect(p.argv).not.toContain("--mcp-config");
    expect(p.argv).not.toContain("--plugin-dir");
    await p.cleanup();
  });

  it("description front matter survives quotes and colons", () => {
    expect(skillMarkdown({ name: "x", description: 'Say "hi": loudly', body: "b" }, "x")).toContain(
      'description: "Say \\"hi\\": loudly"',
    );
  });
});

describe("probe and checks", () => {
  const env = () => buildHarnessEnv({ home: temp() });

  it("signed in through the CLI's own login", async () => {
    const h = createClaudeHarness({ bin: FAKE_CLI_PATH });
    const health = await h.probe({
      env: { ...env(), FAKE_CLI_FIXTURE: fixture("probe-signed-in.txt") },
    });
    expect(health).toMatchObject({ status: "ok", version: "2.1.322" });
  });

  it("not signed in says what to do", async () => {
    const h = createClaudeHarness({ bin: FAKE_CLI_PATH });
    const health = await h.probe({
      env: { ...env(), FAKE_CLI_FIXTURE: fixture("probe-signed-out.txt") },
    });
    expect(health.status).toBe("unavailable");
    expect(health.message).toContain("claude setup-token");
  });

  it("a binary that is not installed", async () => {
    const h = createClaudeHarness({ bin: "polvo-no-such-claude" });
    expect((await h.probe({ env: env() })).status).toBe("unavailable");
  });

  it("parses auth status printed over several lines", () => {
    expect(parseLoggedIn('{\n  "loggedIn": true,\n  "authMethod": "claude.ai"\n}')).toBe(true);
    expect(parseLoggedIn("nonsense")).toBeNull();
  });

  it("resolves a bare name on the given PATH", () => {
    const dir = FAKE_CLI_PATH.slice(0, FAKE_CLI_PATH.lastIndexOf("/"));
    expect(resolveBin("fake-cli.mjs", ["/nonexistent", dir])).toBe(FAKE_CLI_PATH);
    expect(resolveBin("/abs/claude", [dir])).toBe("/abs/claude");
  });

  it("deep check reads the json result", async () => {
    const ok = await deepCheck({
      bin: FAKE_CLI_PATH,
      env: { ...env(), FAKE_CLI_FIXTURE: fixture("deep-check-ok.jsonl") },
    });
    expect(ok).toEqual({
      ok: true,
      message: "Claude Code answered a test prompt. It cost $0.0014.",
    });
    const bad = await deepCheck({
      bin: FAKE_CLI_PATH,
      env: { ...env(), FAKE_CLI_SCENARIO: "crash", FAKE_CLI_FIXTURE: fixture("reply.jsonl") },
    });
    expect(bad.ok).toBe(false);
  });
});

describe("the process for recovery", () => {
  it("the handle carries the process group leader's pid and the binary started", async () => {
    const r = req();
    r.env.FAKE_CLI_SCENARIO = "echo";
    r.env.FAKE_CLI_ECHO_FILE = join(temp(), "echo.json");
    const handle = await harness().start(r);
    expect(handle.pid).toEqual(expect.any(Number));
    expect(handle.command).toBe(FAKE_CLI_PATH);
    await collectRun(handle);
  });
});

describe("capabilities", () => {
  it("compacts by itself and on request, over the cli and over acp", async () => {
    expect(harness().capabilities).toMatchObject({ compaction: "self", manualCompact: true });
  });

  it("says it asks the permission tool exactly when configured to", () => {
    expect(harness().capabilities.permissionPrompt).toBe(false);
    expect(harness(undefined, { permissionTool: true }).capabilities.permissionPrompt).toBe(true);
  });
});
