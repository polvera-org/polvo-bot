// A computer run on the `acp` transport, against the kernel's scripted ACP agent: served by the
// adapter (no longer left on `cli`), launched from the harness root with the engine's env
// unchanged, with the `cli` transport's rules for the same run and never a bypass. A gate-approved
// run is answered allow_once by the host, each request noted, never asked. One line per run start
// names the transport, on both.
import { dirname } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { asComputerRun, FAKE_ACP_PATH, FAKE_ACP_TURNS, fakeAcpRecord, fakeAcpRequest, permissionStep } from "@polvo/acp/testing";
import type {
  Harness,
  RunHandle,
  RunPermissionRequest,
  RunPermissionsService,
  RunRequest,
} from "@polvo/kernel";
import { AGENT_BIN_DIR, failedHandle } from "@polvo/kernel/harness";
import { collectRun, createMemoryLogger, FAKE_CLI_PATH, removeRunDirs, tempRunRequest, testSpace } from "@polvo/kernel/testing";
import type { MemoryLogger } from "@polvo/kernel/testing";

import { CLAUDE_ACP_BIN, CLAUDE_CLI_BIN, claudeAcpProfile, NODE_BIN, type ClaudeAcpProfileOptions } from "../src/acp.js";
import { createClaudeAcpHarness, type ClaudeAcpHarnessOptions } from "../src/acp-harness.js";
import { buildClaudeArgs, DENIED_SHELL } from "../src/args.js";
import { fixedAuth } from "../src/auth.js";
import { createClaudeHarness } from "../src/harness.js";
import { fixture } from "./support.js";

const PROFILE_OPTIONS: ClaudeAcpProfileOptions = { sandbox: null, buildPath: ["/build/bin"], extraAllowedTools: [] };
const PROFILE = claudeAcpProfile(PROFILE_OPTIONS);
/** The fake adapter's and the fake CLI's folder stands in for `/opt/polvo-harness`. */
const ROOT = dirname(FAKE_ACP_PATH);
const BINS = { [CLAUDE_ACP_BIN]: FAKE_ACP_PATH, [CLAUDE_CLI_BIN]: FAKE_CLI_PATH, [NODE_BIN]: process.execPath };
const MCP = { name: "polvo" as const, url: "http://127.0.0.1:1/mcp", token: "m".repeat(64), tools: ["page_publish"] };
const PROXY = { url: "http://127.0.0.1:3/anthropic", token: "p".repeat(48) };
const WEB = ["WebFetch", "WebSearch"];

const made: RunRequest[] = [];
afterAll(() => made.forEach(removeRunDirs));

interface Asked extends RunPermissionsService {
  asked: RunPermissionRequest[];
  allowedLog: RunPermissionRequest[];
}

function permissions(allow = true): Asked {
  const p: Asked = {
    asked: [],
    allowedLog: [],
    ask(_s, _r, request) {
      p.asked.push(request);
      return Promise.resolve({ allow, message: allow ? "" : "Not now." });
    },
    allowed(_s, _r, request) {
      p.allowedLog.push(request);
    },
  };
  return p;
}

/** A `cli` harness that records what reached it and serves nothing. */
function recordingCli(): { cli: Harness; calls: string[] } {
  const calls: string[] = [];
  const base = createClaudeHarness({ bin: FAKE_CLI_PATH });
  const record = (what: string) => (): Promise<RunHandle> => {
    calls.push(what);
    return Promise.resolve(failedHandle("served by cli"));
  };
  return { cli: { ...base, start: record("start"), resume: record("resume") }, calls };
}

function harness(over: Partial<ClaudeAcpHarnessOptions> = {}): Harness {
  const auth = fixedAuth({ kind: "token", value: "sk-ant-oat01-computer-test" });
  const credential: { apiKey: boolean | null } = { apiKey: false };
  return createClaudeAcpHarness({
    cli: recordingCli().cli,
    credential,
    auth,
    bins: BINS,
    approvals: "auto",
    permissions: permissions(),
    space: testSpace(),
    log: createMemoryLogger(),
    profile: PROFILE_OPTIONS,
    settleMs: 300,
    harnessRoot: ROOT,
    ...over,
  });
}

/** A computer run as the engine builds one: the grants, autonomy, the proxy, the computer env. */
function computerRequest(o: { turn?: unknown[]; autonomy?: boolean } = {}): RunRequest {
  const req = fakeAcpRequest({ profile: PROFILE, turn: o.turn ?? FAKE_ACP_TURNS.reply, made, request: { mcp: MCP, modelProxy: PROXY } });
  return asComputerRun(req, o.autonomy !== undefined ? { autonomy: o.autonomy } : {});
}

const run = async (h: Harness, req: RunRequest) => collectRun(await h.start(req));
const optionsSent = (req: RunRequest) =>
  (fakeAcpRecord(req).find((m) => m.method === "session/new")!.params as { _meta: { claudeCode: { options: Record<string, unknown> } } })._meta
    .claudeCode.options;

const execTurn = [
  { update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "git push", kind: "execute", status: "pending", rawInput: { command: "git push" } } },
  permissionStep({ toolCallId: "t1", kind: "execute", title: "git push", expectOption: "allow-once" }),
  { stop: "end_turn" },
];

describe("a computer run on acp", () => {
  it("goes to the adapter, never to cli", async () => {
    const { cli, calls } = recordingCli();
    const req = computerRequest();
    const { events } = await run(harness({ cli }), req);
    expect(calls).toEqual([]);
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
  });

  it("node <adapter> from the harness root, polvo's CLI, the engine's env unchanged (no build path in front)", async () => {
    const req = computerRequest();
    req.env.IS_SANDBOX = "1";
    await run(harness(), req);
    const [first] = fakeAcpRecord(req) as [{ env: Record<string, string> }];
    expect(first.env.CLAUDE_CODE_EXECUTABLE).toBe(FAKE_CLI_PATH);
    // IS_SANDBOX is never passed on; everything else the engine built is, as it is.
    expect(first.env.IS_SANDBOX).toBeUndefined();
    for (const [k, v] of Object.entries(req.env)) if (k !== "IS_SANDBOX") expect(first.env[k], k).toBe(v);
    expect(first.env.PATH!.split(":")[0]).toBe(AGENT_BIN_DIR);
    expect(first.env.PATH).not.toContain("/build/bin");
    expect(first.env.HOME).toBe(req.home);
    expect(first.env.POLVO_BROKER_URL).toBeDefined();
    // Through the model proxy: the proxy's run token, never the stored sign-in.
    expect(first.env.ANTHROPIC_AUTH_TOKEN).toBe(PROXY.token);
    expect(first.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
  });

  it("prepare: node <adapter>, both pinned", async () => {
    const prepared = await harness().prepare(computerRequest());
    expect(prepared.argv).toEqual([process.execPath, FAKE_ACP_PATH]);
    await prepared.cleanup();
  });

  it("a standard run still gets the build path first", async () => {
    const req = fakeAcpRequest({ profile: PROFILE, turn: FAKE_ACP_TURNS.reply, made, request: { mcp: MCP } });
    await run(harness(), req);
    const [first] = fakeAcpRecord(req) as [{ env: Record<string, string> }];
    expect(first.env.PATH!.split(":")[0]).toBe("/build/bin");
  });

  it("the cli transport's rules for the same run: no shell denies, web on, the other denies kept, never a bypass", async () => {
    const req = computerRequest();
    await run(harness(), req);
    const options = optionsSent(req);
    // The same run as the cli transport's gate-approved one (`autonomousRun`: a run user, limits).
    const onCli = { ...req, runAs: { uid: 1500, gid: 1500 }, processLimits: { processes: 64, dataBytes: 2 ** 30, fileBytes: 2 ** 30, openFiles: 1024 } };
    const args = buildClaudeArgs({
      req: onCli,
      mode: "start",
      conversationId: "c",
      settingsFile: null,
      mcpConfigFile: null,
      instructionsFile: null,
      pluginDir: null,
      permissionTool: false,
    });
    const between = (from: string, to: string) => args.slice(args.indexOf(from) + 1, args.indexOf(to));
    expect(options.tools).toEqual(between("--tools", "--disallowedTools"));
    expect(options.disallowedTools).toEqual(between("--disallowedTools", "--max-turns"));
    for (const rule of DENIED_SHELL) expect(options.disallowedTools).not.toContain(rule);
    expect(options.tools).toEqual(expect.arrayContaining([...WEB, "Bash"]));
    expect(options.disallowedTools).toEqual(expect.arrayContaining(["Read(**/.env*)", "Edit(**/.claude/**)"]));
    // cli lifts the permission mode and the allow list with its skip flag; here neither goes.
    expect(args).toContain("--dangerously-skip-permissions");
    expect(options.allowedTools).toEqual(expect.arrayContaining(WEB));
    expect(options.allowDangerouslySkipPermissions).toBe(false);
    expect(options.settings).toMatchObject({ permissions: { disableBypassPermissionsMode: "disable" } });
  });

  it("gate-approved: the host answers allow_once and notes it, never asks", async () => {
    const p = permissions(false);
    const req = computerRequest({ turn: execTurn });
    const { events } = await run(harness({ permissions: p }), req);
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
    expect(p.asked).toEqual([]);
    expect(p.allowedLog.map((r) => r.toolName)).toEqual(["execute"]);
  });

  it("without the gate's yes, ask: a card", async () => {
    const p = permissions();
    await run(harness({ approvals: "ask", permissions: p }), computerRequest({ turn: execTurn, autonomy: false }));
    expect(p.asked).toHaveLength(1);
    expect(p.allowedLog).toEqual([]);
  });

  it("a CLI outside the harness root refuses it, retry false, and cli is not asked instead", async () => {
    const { cli, calls } = recordingCli();
    const h = harness({ cli, bins: { ...BINS, [CLAUDE_CLI_BIN]: process.execPath } });
    const { events } = await run(h, computerRequest());
    expect(calls).toEqual([]);
    expect(events).toEqual([
      expect.objectContaining({ kind: "error", fatal: true, retry: false, message: expect.stringContaining(`pinned ${CLAUDE_CLI_BIN}`) as unknown }),
    ]);
  });
});

describe("which transport served a run", () => {
  const started = (log: MemoryLogger) => log.entries.filter((e) => e.msg === "harness run start").map((e) => e.data);

  it("acp: one line naming the harness, acp, computer and autonomy", async () => {
    const log = createMemoryLogger();
    const req = computerRequest();
    await run(harness({ log }), req);
    expect(started(log)).toEqual([{ runId: req.runId, harness: "claude", transport: "acp", computer: true, autonomy: true }]);
  });

  it("cli: the same line with cli", async () => {
    const log = createMemoryLogger();
    const req = tempRunRequest({ env: {} });
    made.push(req);
    req.env = { PATH: "/usr/bin:/bin", HOME: req.home, FAKE_CLI_FIXTURE: fixture("reply.jsonl") };
    await collectRun(await createClaudeHarness({ bin: FAKE_CLI_PATH, log }).start(req));
    expect(started(log)).toEqual([{ runId: req.runId, harness: "claude", transport: "cli", computer: false, autonomy: false }]);
  });
});
