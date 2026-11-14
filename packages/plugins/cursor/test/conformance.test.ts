// The kernel's harness and plugin conformance suites, against the fixtures replayed by the
// kernel's fake CLI. No real `cursor-agent`, no network.
//
// Skipped: `error`. cursor-agent 2025.09.12 never writes a failed result: on failure it writes to
// stderr and exits non-zero with no result line (its print-mode writer), which the `crash` checks
// cover. The mapper still reports a non-success result as failed (stream.test.ts).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, it } from "vitest";

import type { RunRequest } from "@polvo/kernel";
import { buildHarnessEnv } from "@polvo/kernel/harness";
import {
  FAKE_CLI_PATH,
  harnessConformance,
  pluginConformance,
  registerConformance,
  removeRunDirs,
  tempRunRequest,
  type HarnessScenario,
} from "@polvo/kernel/testing";

import { fixedAuth } from "../src/auth.js";
import { createCursorHarness, type CursorFeatures } from "../src/harness.js";
import { cursorPlugin } from "../src/plugin.js";
import { fixture, sessionOf } from "./support.js";

const API_KEY = "key_conformance_secret_0123456789";
const made: RunRequest[] = [];
const probeHome = mkdtempSync(join(tmpdir(), "polvo-cursor-probe-test-"));
afterAll(() => {
  made.forEach(removeRunDirs);
  rmSync(probeHome, { recursive: true, force: true });
});

const MCP_TOKEN = "mcp_token_conformance_0123456789";

function requestFor(fixtures: Record<HarnessScenario, string>, o: { tools?: boolean } = {}) {
  return (scenario: HarnessScenario): RunRequest => {
    const name = fixtures[scenario];
    const req = tempRunRequest({
      prompt: "Create a file named x.txt containing hi.",
      instructions: "You are a test agent. Be brief.",
      skills: [
        {
          name: "Site builder",
          description: "Use when asked to build a site.",
          body: "# Site builder\nRun polvo-site build.",
          files: [{ path: "refs/tone.md", content: "Plain words." }],
        },
      ],
    });
    made.push(req);
    if (o.tools)
      req.mcp = {
        name: "polvo",
        url: "http://127.0.0.1:4421/mcp",
        token: MCP_TOKEN,
        tools: ["spawn", "wait", "run_checks"],
      };
    req.env.FAKE_CLI_FIXTURE = fixture(`${name}.jsonl`);
    // On resume the CLI reports the chat id it was given.
    req.env.FAKE_CLI_REPLACE = JSON.stringify({ [sessionOf(name)]: "@flag:--resume" });
    if (scenario === "crash") {
      req.env.FAKE_CLI_SCENARIO = "crash";
      req.env.FAKE_CLI_LINES = "4";
      req.env.FAKE_CLI_STDERR = "Error: stream closed";
    }
    if (scenario === "hang") {
      req.env.FAKE_CLI_SCENARIO = "hang";
      // Past `system/init`: with resume off the chat id is not reported, so the first event the
      // suite waits for is the assistant's turn.
      req.env.FAKE_CLI_LINES = "3";
    }
    if (scenario === "resume") req.conversationId = sessionOf(name);
    return req;
  };
}

const make =
  (features: Partial<CursorFeatures> = {}) =>
  () =>
    createCursorHarness({
      bin: FAKE_CLI_PATH,
      auth: fixedAuth({ kind: "apiKey", value: API_KEY }),
      features,
    });

const probe = {
  env: {
    ...buildHarnessEnv({ home: probeHome }),
    FAKE_CLI_FIXTURE: fixture("probe-signed-in.txt"),
  },
};

describe("cursor harness conformance, as shipped (nothing verified: resume and deltas off)", () => {
  registerConformance(
    harnessConformance(make(), {
      request: requestFor({
        reply: "reply",
        resume: "resume",
        tool: "tool",
        error: "reply",
        crash: "tool",
        hang: "reply",
      }),
      skip: ["error"],
      secrets: [API_KEY],
      probe,
    }),
    it,
  );
});

describe("cursor harness conformance, with resume and partial output switched on", () => {
  registerConformance(
    harnessConformance(make({ resume: true, partialOutput: true }), {
      request: requestFor({
        reply: "partial",
        resume: "resume",
        tool: "partial",
        error: "partial",
        crash: "partial",
        hang: "partial",
      }),
      skip: ["error"],
      secrets: [API_KEY],
      probe,
    }),
    it,
  );
});

describe("cursor harness conformance, with polvo's tools switched on", () => {
  registerConformance(
    harnessConformance(make({ tools: true }), {
      request: requestFor(
        {
          reply: "reply",
          resume: "resume",
          tool: "tool",
          error: "reply",
          crash: "tool",
          hang: "reply",
        },
        { tools: true },
      ),
      skip: ["error"],
      secrets: [API_KEY, MCP_TOKEN],
      probe,
    }),
    it,
  );
});

describe("cursor plugin conformance", () => {
  registerConformance(pluginConformance(cursorPlugin), it);
  // The "Send a test prompt" button, pressed against the fake CLI (R-12): never a real
  // `cursor-agent`. The probe env is built from nothing, so the fake gets no fixture and answers
  // as an unhealthy CLI would; the button must still answer { ok, message } in time.
  registerConformance(
    pluginConformance(cursorPlugin, {
      config: { binaryPath: FAKE_CLI_PATH },
      secrets: { apiKey: API_KEY },
      actions: true,
    }),
    it,
  );
});
