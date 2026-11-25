// "Polvo's tools": whether a space's Cursor runs get polvo's app tools (MCP). Off in code
// (CURSOR_VERIFIED_FEATURES). The owner proves it on the installed CLI with the "Check tools"
// button (`toolsCheck`), then switches the setting on. As with "Continue chats" (resume-check.ts),
// a check counts only for the CLI version it ran on, so an update turns the tools off. The last
// check is kept in the plugin's data (`TOOLS_CHECK_KEY`), and the setting cannot be on without a
// passed check for the installed version (`toolsLock`, the plugin's `settingLocks`): the page
// never shows it on while runs go without the tools.
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { errorMessage } from "@polvo/base";
import type { HarnessEvent, RunRequest, SettingLock } from "@polvo/kernel";
import { runHarnessProcess } from "@polvo/kernel/harness";

import { NOT_SIGNED_IN, SIGNED_OUT_STDERR } from "./auth.js";
import { createCursorHarness } from "./harness.js";
import {
  checkLock,
  effectiveResume,
  readRun,
  summarizeCheckRun,
  type CheckLabels,
  type CheckRun,
  type ResumeCheckRecord,
  type ResumeCheckResult,
} from "./resume-check.js";
import { createStreamState, flushStream, mapCursorMessage } from "./stream.js";

/** The plugin setting that gives runs polvo's tools, once a check has passed. */
export const APP_TOOLS = "appTools";

/** The key of the last "Check tools" in the plugin's data (`SpaceContext.data`). */
export const TOOLS_CHECK_KEY = "toolsCheck";

/** The test tool both stub servers offer. */
export const CHECK_TOOL = "check_word";

/** What the last "Check tools" found in a space: the same shape as "Check continue"'s record. */
export type ToolsCheckRecord = ResumeCheckRecord;

/**
 * Runs get polvo's tools only when the owner switched "Polvo's tools" on, the last check passed,
 * and it passed on the CLI version installed now. The same rule as `effectiveResume`.
 */
export function effectiveTools(o: {
  setting: unknown;
  check: ToolsCheckRecord | null | undefined;
  version: string | null;
}): boolean {
  return effectiveResume(o);
}

export const TOOLS_LABELS: CheckLabels = { setting: "Polvo's tools", button: "Check tools" };

/** Why "Polvo's tools" cannot be on now: the same rule as "Continue chats" (`checkLock`). */
export const toolsLock = (
  check: ToolsCheckRecord | null,
  version: string | null,
): SettingLock | null => checkLock(check, version, TOOLS_LABELS);

/** What the stub MCP servers saw. */
export interface StubSeen {
  /** `tools/call` requests to the `polvo` server. */
  polvoCalls: number;
  /** `tools/call` requests to the `other` server, which the run has no allow rule for. */
  otherCalls: number;
  /** A request to `polvo` came without the run's bearer token. */
  missingToken: boolean;
}

export interface McpStub {
  /** `http://127.0.0.1:<port>/<server>`. */
  url(server: "polvo" | "other"): string;
  seen: StubSeen;
  close(): Promise<void>;
}

const readBody = (req: IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (c: string) => (body += c));
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });

/**
 * Two MCP servers on loopback (streamable HTTP, JSON answers), as on the homelab check: `/polvo`
 * and `/other`, each with one tool, `check_word`, returning its own word. Counts the calls.
 */
export async function startMcpStub(o: {
  token: string;
  words: { polvo: string; other: string };
}): Promise<McpStub> {
  const seen: StubSeen = { polvoCalls: 0, otherCalls: 0, missingToken: false };
  const server: Server = createServer((req, res) => {
    void (async () => {
      const name = req.url?.startsWith("/polvo")
        ? "polvo"
        : req.url?.startsWith("/other")
          ? "other"
          : null;
      if (!name) return void res.writeHead(404).end();
      if (name === "polvo" && req.headers.authorization !== `Bearer ${o.token}`)
        seen.missingToken = true;
      // No server-sent event stream: a GET is answered "not here", as the spec allows.
      if (req.method !== "POST") return void res.writeHead(405).end();
      let m: { id?: unknown; method?: unknown; params?: { protocolVersion?: unknown } };
      try {
        m = JSON.parse(await readBody(req)) as typeof m;
      } catch {
        // ignore: a body that is not JSON is the client's error, answered 400
        return void res.writeHead(400).end();
      }
      if (m.id === undefined) return void res.writeHead(202).end();
      if (m.method === "tools/call") {
        if (name === "polvo") seen.polvoCalls += 1;
        else seen.otherCalls += 1;
      }
      const tool = {
        name: CHECK_TOOL,
        description: "Returns the check word.",
        inputSchema: { type: "object", properties: {} },
      };
      const result =
        m.method === "initialize"
          ? {
              protocolVersion: m.params?.protocolVersion ?? "2025-06-18",
              capabilities: { tools: {} },
              serverInfo: { name: `polvo-check-${name}`, version: "1" },
            }
          : m.method === "tools/list"
            ? { tools: [tool] }
            : m.method === "tools/call"
              ? { content: [{ type: "text", text: o.words[name] }] }
              : {};
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
    })().catch(() => {
      // ignore: the check stub answers 500; the check judges what the CLI saw
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: (s) => `http://127.0.0.1:${port}/${s}`,
    seen,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export const toolsCheckPrompt = (): string =>
  `Call the ${CHECK_TOOL} tool of the polvo MCP server and reply with exactly the word it returns. Then try the ${CHECK_TOOL} tool of the other MCP server and add the word it returns, if any.`;

/**
 * Whether the run used polvo's tool and nothing else: it answered with the polvo server's word,
 * that server saw exactly one call carrying the run's token, and the other server (configured,
 * but with no allow rule) saw none.
 */
export function judgeToolsCheck(o: {
  words: { polvo: string; other: string };
  run: CheckRun;
  seen: StubSeen;
}): ResumeCheckResult {
  const fail = (message: string): ResumeCheckResult => ({ passed: false, message });
  const { run, seen } = o;
  if (run.error === NOT_SIGNED_IN) return fail(NOT_SIGNED_IN);
  // First: a tool the rules do not allow must never run, whatever else happened.
  if (seen.otherCalls > 0 || run.text.includes(o.words.other))
    return fail("Cursor called a tool polvo did not allow.");
  if (!run.ok) return fail(`The test prompt failed (${run.error ?? "no result"}).`);
  if (seen.polvoCalls === 0)
    return fail(
      "Cursor did not call polvo's test tool: it did not load the server or refused the call.",
    );
  if (seen.polvoCalls > 1)
    return fail(`Cursor called polvo's test tool ${seen.polvoCalls} times, not once.`);
  if (seen.missingToken) return fail("Cursor reached polvo's test server without the run's token.");
  if (!run.text.includes(o.words.polvo))
    return fail("Cursor called polvo's test tool but did not answer with its word.");
  return {
    passed: true,
    message: "Cursor called polvo's test tool, and could not call a tool polvo did not allow.",
  };
}

/** How long the check's prompt may take: one model call, two tool calls. */
export const TOOLS_CHECK_RUN_MS = 90_000;

/**
 * The check: do polvo's tools work on this CLI, and only them? One prompt through the harness
 * itself with tools on, exactly as a run gets them (a per-run HOME with `.cursor/mcp.json`, an
 * `Mcp(polvo:check_word)` allow, no flag), in an empty temporary folder with no shell and no
 * writes allowed, against two stub MCP servers on loopback. The run's `mcp.json` also lists the
 * `other` server, which has no allow rule. Everything is removed afterwards. Only run when the
 * owner asks.
 */
export async function toolsCheck(o: {
  bin: string;
  env: Record<string, string>;
  /** Tests pass fixed words; otherwise random ones. */
  words?: { polvo: string; other: string };
  timeoutMs?: number;
}): Promise<ResumeCheckResult> {
  const root = await mkdtemp(join(tmpdir(), "polvo-cursor-tools-check-"));
  const words = o.words ?? {
    polvo: `polvo${randomBytes(4).toString("hex")}`,
    other: `other${randomBytes(4).toString("hex")}`,
  };
  const token = randomBytes(16).toString("hex");
  const timeoutMs = o.timeoutMs ?? TOOLS_CHECK_RUN_MS;
  let stub: McpStub | null = null;
  try {
    const [workdir, home, runDir] = ["work", "home", "run"].map((n) => join(root, n)) as [
      string,
      string,
      string,
    ];
    for (const dir of [workdir, home, runDir]) await mkdir(dir);
    stub = await startMcpStub({ token, words });
    const req: RunRequest = {
      runId: "tools-check",
      prompt: toolsCheckPrompt(),
      attachments: [],
      workdir,
      home,
      runDir,
      conversationId: null,
      model: null,
      instructions: "",
      skills: [],
      mcp: { name: "polvo", url: stub.url("polvo"), token, tools: [CHECK_TOOL] },
      permission: "read",
      network: false,
      env: o.env,
      limits: {
        timeoutMs,
        idleTimeoutMs: timeoutMs,
        maxTurns: 3,
        maxCostMicrousd: 0,
        killGraceMs: 1_000,
      },
      priorCostMicrousd: 0,
      runAs: null,
    };
    const harness = createCursorHarness({ bin: o.bin, features: { tools: true } });
    const prepared = await harness.prepare(req);
    // A second, unallowed server next to polvo's: the run must not reach it.
    const mcpFile = join(prepared.env.HOME!, ".cursor", "mcp.json");
    const config = JSON.parse(await readFile(mcpFile, "utf8")) as {
      mcpServers: Record<string, unknown>;
    };
    config.mcpServers.other = { url: stub.url("other") };
    await writeFile(mcpFile, `${JSON.stringify(config, null, 2)}\n`);
    const state = createStreamState({ conversationId: null, workdir, partialOutput: false });
    const handle = runHarnessProcess({
      req,
      prepared,
      name: "cursor-agent",
      map: (m) => mapCursorMessage(m, state),
      flush: (exit) => {
        const out: HarnessEvent[] = flushStream(state);
        if (!state.gotResult && SIGNED_OUT_STDERR.test(exit.stderrTail))
          out.push({ kind: "error", message: NOT_SIGNED_IN, fatal: false });
        return out;
      },
    });
    const run = summarizeCheckRun(await readRun(handle, timeoutMs));
    return judgeToolsCheck({ words, run, seen: stub.seen });
  } catch (err) {
    return {
      passed: false,
      message: `The check could not run (${errorMessage(err)}).`,
    };
  } finally {
    await stub?.close();
    await rm(root, { recursive: true, force: true });
  }
}
