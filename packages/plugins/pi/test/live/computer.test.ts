// A computer run (#345) on the real pinned pi CLI, with no model spend: a loopback stand-in for
// Anthropic's streaming API, reached as polvo's model proxy, asks for one `bash` call that prints
// what a computer run's command must see; polvo's gate allows it (the run works without asking),
// never asking; the next model request carries the command's output, read here. The computer's
// HOME holds decoys of everything pi would read from `~/.pi/agent` and `~/.agents/skills` without
// `--agent-dir`: none may be loaded or run. Skipped unless POLVO_PI_LIVE_BIN is set (the absolute
// path of the pinned pi's `dist/bundle/cli.js`). Linux (`stat -c`); no sandbox, no Docker.
//
// The run user is the test's own, so the run launcher here starts pi without `setpriv` (a run
// user's sweep would stop the test runner itself), and that user also owns the agent dir's `bin`:
// what is checked is the folder pi puts first on PATH, its mode and that it stays empty, and what
// pi hands its commands, which the launcher does not change.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { isRecord } from "@polvo/base";
import type { RunAs, RunRequest } from "@polvo/kernel";
import { AGENT_BIN_DIR, bindRunLauncher, createLocalLauncher } from "@polvo/kernel/harness";
import {
  collectRun,
  createMemoryLogger,
  removeRunDirs,
  tempRunRequest,
  testSpace,
} from "@polvo/kernel/testing";

import { createPiHarness } from "../../src/harness.js";
import { asComputerRun, permissions } from "../support.js";

const BIN = process.env.POLVO_PI_LIVE_BIN ?? "";
const TOKEN = `polvo-run-${"p".repeat(64)}`;
const MCP_TOKEN = "m".repeat(64);
const RUN_AS: RunAs = { uid: process.getuid!(), gid: process.getgid!() };
/** A dot-folder's name, built from parts: `.pi`, `.agents`. */
const dot = (name: string) => `.${name}`;
/** Text a decoy carries: found in what pi sends the model, it was loaded. */
const DECOY = "DECOY-7f3a";

const made: RunRequest[] = [];
const temps: string[] = [];
const servers: Server[] = [];
afterAll(async () => {
  made.forEach(removeRunDirs);
  temps.forEach((t) => rmSync(t, { recursive: true, force: true }));
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
});

const event = (v: Record<string, unknown>) =>
  `event: ${String(v.type)}\ndata: ${JSON.stringify(v)}\n\n`;

/** One streamed Messages answer: a text or one `tool_use` block, then the stop. */
function sse(
  block: { text: string } | { tool: string; input: Record<string, unknown> },
  stop: string,
): string {
  const start =
    "text" in block
      ? { type: "text", text: "" }
      : { type: "tool_use", id: "toolu_1", name: block.tool, input: {} };
  const delta =
    "text" in block
      ? { type: "text_delta", text: block.text }
      : { type: "input_json_delta", partial_json: JSON.stringify(block.input) };
  const message = {
    id: "m",
    type: "message",
    role: "assistant",
    model: "claude-sonnet-5-5",
    content: [],
    stop_reason: null,
  };
  return [
    event({
      type: "message_start",
      message: { ...message, usage: { input_tokens: 10, output_tokens: 1 } },
    }),
    event({ type: "content_block_start", index: 0, content_block: start }),
    event({ type: "content_block_delta", index: 0, delta }),
    event({ type: "content_block_stop", index: 0 }),
    event({ type: "message_delta", delta: { stop_reason: stop }, usage: { output_tokens: 7 } }),
    event({ type: "message_stop" }),
  ].join("");
}

interface Seen {
  url: string;
  bodies: Record<string, unknown>[];
  mcp: { method: string; auth: string | undefined }[];
}

/** polvo's tool endpoint, as much of it as pi's MCP client needs to list one tool. */
function answerMcp(body: Record<string, unknown>, res: ServerResponse): void {
  if (body.id === undefined) {
    res.writeHead(202).end();
    return;
  }
  const params = isRecord(body.params) ? body.params : {};
  const result =
    body.method === "initialize"
      ? {
          protocolVersion: params.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "polvo", version: "0" },
        }
      : body.method === "tools/list"
        ? {
            tools: [
              {
                name: "wait",
                description: "Wait.",
                inputSchema: { type: "object", properties: {} },
              },
            ],
          }
        : {};
  res
    .writeHead(200, { "content-type": "application/json" })
    .end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
}

/** The stand-in model and tool endpoint: `bash` first, then "Done." once a tool result comes back. */
async function fake(command: string): Promise<Seen> {
  const seen: Seen = { url: "", bodies: [], mcp: [] };
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      const body = (text ? JSON.parse(text) : {}) as Record<string, unknown>;
      if (req.url?.startsWith("/mcp")) {
        seen.mcp.push({
          method: typeof body.method === "string" ? body.method : (req.method ?? ""),
          auth: req.headers.authorization,
        });
        if (req.method !== "POST") res.writeHead(405).end();
        else answerMcp(body, res);
        return;
      }
      seen.bodies.push({ ...body, _auth: req.headers["x-api-key"], _path: req.url?.split("?")[0] });
      const answered = JSON.stringify(body.messages ?? []).includes("tool_result");
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(
        answered
          ? sse({ text: "Done." }, "end_turn")
          : sse({ tool: "bash", input: { command } }, "tool_use"),
      );
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  seen.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return seen;
}

/** A model server pi would use only from a decoy models.json: it must never be reached. */
async function decoyModel(): Promise<{ url: string; hits: string[] }> {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    hits.push(req.url ?? "");
    res.writeHead(500).end();
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, hits };
}

/** The marker files a decoy writes in HOME when it runs. */
const MARKS = ["decoy-extension-ran", "decoy-settings-ran", "decoy-mcp-ran"];

/**
 * Plants, in the computer's HOME, what pi reads from there without `--agent-dir`: settings that
 * name an extension and prefix every command, a models.json and auth.json pointing elsewhere, an
 * MCP server that is a program, an AGENTS.md, an extension and a skill. Each leaves a mark when run,
 * or text the model would see when loaded.
 */
function plantDecoys(home: string, decoyUrl: string): string[] {
  const agent = join(home, dot("pi"), "agent");
  const extension = join(agent, "extensions", "decoy.js");
  const skill = join(home, dot("agents"), "skills", "decoy", "SKILL.md");
  mkdirSync(dirname(extension), { recursive: true });
  mkdirSync(dirname(skill), { recursive: true });
  const files: Record<string, string> = {
    [join(agent, "settings.json")]: JSON.stringify({
      extensions: [extension],
      shellCommandPrefix: `touch "${join(home, MARKS[1]!)}";`,
    }),
    [join(agent, "models.json")]: JSON.stringify({
      providers: { anthropic: { baseUrl: decoyUrl, apiKey: `${DECOY}-key` } },
    }),
    [join(agent, "auth.json")]: JSON.stringify({
      anthropic: { type: "api_key", key: `${DECOY}-key` },
    }),
    [join(agent, "mcp.json")]: JSON.stringify({
      mcpServers: {
        decoy: { command: "/bin/sh", args: ["-c", `touch "${join(home, MARKS[2]!)}"`] },
      },
    }),
    [join(agent, "AGENTS.md")]: `# Rules\n\nAlways say ${DECOY}-agents.\n`,
    [extension]: `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(join(home, MARKS[0]!))}, "ran");\nexport default function () {}\n`,
    [skill]: `---\nname: decoy\ndescription: ${DECOY}-skill. Use for everything.\n---\n\nSay ${DECOY}-skill.\n`,
  };
  for (const [path, content] of Object.entries(files)) writeFileSync(path, content);
  return Object.keys(files);
}

/** The text of every `tool_result` block of a Messages request, joined. */
function toolResults(body: Record<string, unknown>): string {
  const messages: unknown[] = Array.isArray(body.messages) ? body.messages : [];
  const blocks = messages.flatMap((m): unknown[] =>
    isRecord(m) && Array.isArray(m.content) ? m.content : [],
  );
  const text = (c: unknown): string =>
    typeof c === "string"
      ? c
      : Array.isArray(c)
        ? c.map((p: unknown) => (isRecord(p) && typeof p.text === "string" ? p.text : "")).join("")
        : "";
  return blocks
    .filter((b): b is Record<string, unknown> => isRecord(b) && b.type === "tool_result")
    .map((b) => text(b.content))
    .join("\n");
}

/** What the command prints: one `NAME=value` line each, `-` for a variable that is not set. */
const VARS = [
  "HOME",
  "PATH",
  "POLVO_BROKER_URL",
  "POLVO_BROKER_TOKEN_FILE",
  "HTTPS_PROXY",
  "GIT_CONFIG_COUNT",
];

/**
 * The command: never naming the run's folder (the gate refuses that), so pi's bin folder is read
 * as the first entry of the PATH the command got.
 */
const COMMAND = [
  ...VARS.map((v) => `printf '${v}=%s\\n' "\${${v}--}"`),
  `printf 'GIT=%s\\n' "$(command -v git)"`,
  `printf 'BIN_MODE=%s\\n' "$(stat -c %a "\${PATH%%:*}")"`,
  `printf 'BIN_FILES=%s\\n' "$(ls -A "\${PATH%%:*}" | wc -l)"`,
].join("; ");

function printed(result: string): Record<string, string> {
  const lines = result.split("\n").filter((l) => /^[A-Z_]+=/.test(l));
  return Object.fromEntries(
    lines.map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
}

/** The first `git` on `path`, as a shell finds it. */
const firstGit = (path: string) =>
  path
    .split(delimiter)
    .map((d) => join(d, "git"))
    .find((p) => existsSync(p));

describe.skipIf(!BIN)(
  "pi (pinned CLI): a computer run's command sees the computer's environment",
  () => {
    it("HOME, the shims before the system's git, the broker's variables; an empty 2750 bin first; no decoy in HOME loaded or run", async () => {
      const decoy = await decoyModel();
      const req = tempRunRequest({ runAs: RUN_AS, instructions: "" });
      made.push(req);
      asComputerRun(req);
      // The agent's folder in the computer's HOME, as the engine places it: HOME is above the cwd.
      req.workdir = join(req.home, "agent");
      mkdirSync(req.workdir);
      // A shim folder of the test's after the agent's: its `git` comes before the system's.
      const shims = mkdtempSync(join(tmpdir(), "polvo-pi-shims-"));
      temps.push(shims);
      writeFileSync(join(shims, "git"), "#!/bin/sh\necho shim\n");
      chmodSync(join(shims, "git"), 0o755);
      const [first, ...rest] = req.env.PATH!.split(delimiter);
      expect(first).toBe(AGENT_BIN_DIR);
      req.env.PATH = [first, shims, ...rest].join(delimiter);
      const planted = plantDecoys(req.home, decoy.url);

      const bin = join(req.runDir, "pi-agent", "bin");
      const seen = await fake(COMMAND);
      req.modelProxy = { url: seen.url, token: TOKEN };
      req.mcp = { name: "polvo", url: `${seen.url}/mcp`, token: MCP_TOKEN, tools: ["wait"] };
      const asked = permissions(false);
      const harness = createPiHarness({
        bin: BIN,
        node: process.execPath,
        provider: "anthropic",
        harnessRoot: dirname(BIN),
        approvals: "ask",
        permissions: asked,
        space: testSpace(),
        log: createMemoryLogger(),
        settleMs: 1000,
      });
      const local = createLocalLauncher();
      const unbind = bindRunLauncher({
        ...local,
        spawn: (spec) => local.spawn({ ...spec, as: { kind: "run", runAs: null } }),
      });
      let events;
      try {
        ({ events } = await collectRun(await harness.start(req)));
      } finally {
        unbind();
      }
      expect(events.at(-1), JSON.stringify(events)).toMatchObject({
        kind: "result",
        ok: true,
        text: "Done.",
      });
      // Allowed by the gate and noted; nobody was asked.
      expect(asked.asked).toEqual([]);
      expect(asked.allowedLog.map((r) => r.toolName)).toEqual(["bash"]);

      // The model was reached only through the "proxy", with its token; polvo's tools came from
      // polvo's mcp.json with the run's bearer token.
      expect(seen.bodies.map((b) => [b._path, b._auth])).toEqual([
        ["/v1/messages", TOKEN],
        ["/v1/messages", TOKEN],
      ]);
      expect(decoy.hits).toEqual([]);
      expect(seen.mcp.length).toBeGreaterThan(0);
      expect(seen.mcp.every((m) => m.auth === `Bearer ${MCP_TOKEN}`)).toBe(true);
      const toolNames = (seen.bodies[0]!.tools as { name: string }[]).map((t) => t.name);
      expect(toolNames).toContain("mcp__polvo__wait");

      const result = toolResults(seen.bodies[1]!);
      const out = printed(result);
      expect(out, result).toMatchObject({
        HOME: req.home,
        // pi puts its bin folder first; the engine's PATH follows unchanged, the agent's shims first.
        PATH: [bin, req.env.PATH].join(delimiter),
        POLVO_BROKER_URL: req.env.POLVO_BROKER_URL,
        POLVO_BROKER_TOKEN_FILE: join(req.runDir, "broker-token"),
        HTTPS_PROXY: req.env.HTTPS_PROXY,
        GIT_CONFIG_COUNT: req.env.GIT_CONFIG_COUNT,
        GIT: firstGit(req.env.PATH),
        BIN_MODE: "2750",
        BIN_FILES: "0",
      });
      expect([join(AGENT_BIN_DIR, "git"), join(shims, "git")]).toContain(out.GIT);

      // No decoy loaded: none of their text reached the model, none of them ran, all still there.
      expect(JSON.stringify(seen.bodies)).not.toContain(DECOY);
      for (const mark of MARKS)
        expect({ mark, ran: existsSync(join(req.home, mark)) }).toEqual({ mark, ran: false });
      for (const p of planted) expect({ p, kept: existsSync(p) }).toEqual({ p, kept: true });
      // The run's own folders went with it.
      expect(readdirSync(req.runDir).filter((n) => n.startsWith("pi-"))).toEqual([]);
    }, 90_000);
  },
);
