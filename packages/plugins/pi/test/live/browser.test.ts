// A computer run (#371) on the real pinned pi CLI drives the browser, with no model spend: a
// loopback stand-in for Anthropic's streaming API, reached as polvo's model proxy, asks for two
// `bash` calls that run `agent-browser` against a loopback page the test serves: the first opens
// the page, the second reads its title, screenshots it into the run's working directory and closes
// the browser. The run works without asking, so polvo's gate allows both calls and notes them, with
// no card. The test reads the PNG: the page's colour must fill most of it, with the heading drawn
// on top. Skipped unless POLVO_PI_LIVE_BIN is set (the absolute path of the
// pinned pi's `dist/bundle/cli.js`) and the agent-browser shim is installed in /opt/polvo/agent/bin
// (deploy/agent/bin/agent-browser, as in the workspace image). Linux; no sandbox, no Docker.
//
// The run user is the test's own, so the run launcher starts pi without `setpriv` (a run user's
// sweep would stop the test runner itself).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { isRecord } from "@polvo/base";
import type { RunAs, RunRequest } from "@polvo/kernel";
import { bindRunLauncher, createLocalLauncher } from "@polvo/kernel/harness";
import {
  AGENT_BROWSER_SHIM,
  BROWSER_PAGE_RGB,
  BROWSER_PAGE_TITLE,
  browserCommands,
  browserMissing,
  collectRun,
  createMemoryLogger,
  readPng,
  removeRunDirs,
  serveTestPage,
  shareOf,
  tempRunRequest,
  testSpace,
} from "@polvo/kernel/testing";

import { createPiHarness } from "../../src/harness.js";
import { asComputerRun, permissions } from "../support.js";

const BIN = process.env.POLVO_PI_LIVE_BIN ?? "";
const MISSING = BIN ? browserMissing() : "POLVO_PI_LIVE_BIN is not set";
const TOKEN = `polvo-run-${"p".repeat(64)}`;
const RUN_AS: RunAs = { uid: process.getuid!(), gid: process.getgid!() };
/** A run slot no real run here has: the shim's socket dir is per uid and slot. */
const SLOT = String(800 + (process.pid % 100));
const SOCKET_DIR = `/tmp/ab-${RUN_AS.uid}-${SLOT}`;
const SHOT = "browser-shot.png";

const made: RunRequest[] = [];
const closers: (() => Promise<void>)[] = [];
afterAll(async () => {
  // A run that stopped between `open` and `close` leaves the browser's daemon running: close it
  // through the shim (which finds the same socket dir from the slot) before its socket dir goes.
  if (MISSING === null)
    spawnSync(AGENT_BROWSER_SHIM, ["close"], {
      env: { PATH: "/usr/bin:/bin", HOME: tmpdir(), POLVO_RUN_SLOT: SLOT },
      timeout: 15_000,
      stdio: "ignore",
    });
  made.forEach(removeRunDirs);
  await Promise.all(closers.map((c) => c()));
  rmSync(SOCKET_DIR, { recursive: true, force: true });
});

const event = (v: Record<string, unknown>) =>
  `event: ${String(v.type)}\ndata: ${JSON.stringify(v)}\n\n`;

/** One streamed Messages answer: a text or one `tool_use` block, then the stop. */
function sse(
  block: { text: string } | { tool: string; id: string; input: Record<string, unknown> },
  stop: string,
): string {
  const start =
    "text" in block
      ? { type: "text", text: "" }
      : { type: "tool_use", id: block.id, name: block.tool, input: {} };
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

/** The stand-in model: one `bash` call per command, each once the previous result came back, then "Done.". */
async function fakeModel(
  steps: string[],
): Promise<{ url: string; bodies: Record<string, unknown>[] }> {
  const bodies: Record<string, unknown>[] = [];
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<
        string,
        unknown
      >;
      bodies.push({ ...body, _auth: req.headers["x-api-key"], _path: req.url?.split("?")[0] });
      const answered = JSON.stringify(body.messages ?? []).split('"tool_result"').length - 1;
      const command = steps[answered];
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(
        command === undefined
          ? sse({ text: "Done." }, "end_turn")
          : sse({ tool: "bash", id: `toolu_${answered + 1}`, input: { command } }, "tool_use"),
      );
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => new Promise((r) => server.close(() => r())));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, bodies };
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

/** The `NAME=value` lines of the command's output. */
function printed(result: string): Record<string, string> {
  const lines = result.split("\n").filter((l) => /^[A-Z_]+=/.test(l));
  return Object.fromEntries(
    lines.map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
}

describe.skipIf(MISSING !== null)(
  `pi (pinned CLI) drives the browser in a computer run${MISSING ? ` (skipped: ${MISSING})` : ""}`,
  () => {
    it("`bash` runs the agent-browser shim, which opens the loopback page and writes a screenshot of it; nothing is asked", async () => {
      const page = await serveTestPage();
      closers.push(() => page.close());
      const model = await fakeModel(browserCommands(page.url, SHOT));
      const req = tempRunRequest({ runAs: RUN_AS, instructions: "" });
      made.push(req);
      asComputerRun(req);
      // The agent's folder in the computer's HOME, as the engine places it: HOME is above the cwd.
      req.workdir = join(req.home, "agent");
      mkdirSync(req.workdir);
      // The engine gives every run its slot (runs/request.ts).
      req.env.POLVO_RUN_SLOT = SLOT;
      req.modelProxy = { url: model.url, token: TOKEN };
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
      // Allowed under "Work without asking" and noted; nobody was asked.
      expect(asked.asked).toEqual([]);
      expect(asked.allowedLog.map((r) => r.toolName)).toEqual(["bash", "bash"]);
      expect(model.bodies.map((b) => [b._path, b._auth])).toEqual([
        ["/v1/messages", TOKEN],
        ["/v1/messages", TOKEN],
        ["/v1/messages", TOKEN],
      ]);

      // Both results, in order: the first call opened the page and returned (the browser's daemon
      // kept running without holding the call open); the second found that page still open.
      const result = toolResults(model.bodies[2]!);
      expect(result.indexOf("AGENT_BROWSER=")).toBeLessThan(result.indexOf("TITLE="));
      // The shell found the shim first on PATH (pi's own bin folder before it stays empty), and
      // the page loaded in the browser.
      expect(printed(result), result).toEqual({
        AGENT_BROWSER: AGENT_BROWSER_SHIM,
        TITLE: BROWSER_PAGE_TITLE,
      });
      expect(page.hits.length).toBeGreaterThan(0);
      expect(
        page.hits.every((ua) => ua.includes("HeadlessChrome")),
        page.hits.join("\n"),
      ).toBe(true);
      // The shim's private socket dir for this uid and the run's slot.
      expect(statSync(SOCKET_DIR).mode & 0o777).toBe(0o700);

      // The screenshot is in the run's working directory and shows the page.
      const shot = join(req.workdir, SHOT);
      expect(existsSync(shot), result).toBe(true);
      const png = readPng(shot);
      expect(png.width).toBeGreaterThan(0);
      const share = shareOf(png, BROWSER_PAGE_RGB);
      expect(share).toBeGreaterThan(0.8);
      expect(share).toBeLessThan(1);
    }, 90_000);
  },
);
