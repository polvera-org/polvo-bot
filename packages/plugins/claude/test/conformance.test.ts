// The kernel's harness and plugin conformance suites, against the recorded fixtures replayed by
// the kernel's fake CLI. No real `claude`, no network.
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
import { createClaudeHarness } from "../src/harness.js";
import { claudePlugin } from "../src/plugin.js";
import { fixture, sessionOf } from "./support.js";

const TOKEN = "sk-ant-oat01-conformance-secret-token";
const MCP_TOKEN = "mcp-run-token-conformance";
const FIXTURE: Record<HarnessScenario, string> = {
  reply: "reply",
  resume: "resume",
  tool: "tool",
  error: "error-max-turns",
  crash: "tool",
  hang: "reply",
};

const made: RunRequest[] = [];
const probeHome = mkdtempSync(join(tmpdir(), "polvo-claude-probe-test-"));
afterAll(() => {
  made.forEach(removeRunDirs);
  rmSync(probeHome, { recursive: true, force: true });
});

function request(scenario: HarnessScenario): RunRequest {
  const name = FIXTURE[scenario];
  const req = tempRunRequest({
    prompt: "Create a file named x.txt containing hi.",
    instructions: "You are a test agent. Be brief.",
    mcp: {
      name: "polvo",
      url: "http://127.0.0.1:9/mcp",
      token: MCP_TOKEN,
      tools: ["page_publish"],
    },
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
  req.env.FAKE_CLI_FIXTURE = fixture(`${name}.jsonl`);
  // The fixture's conversation id becomes the one on argv, as with the real CLI.
  req.env.FAKE_CLI_REPLACE = JSON.stringify({ [sessionOf(name)]: "@flag:--resume|--session-id" });
  if (scenario === "crash") {
    req.env.FAKE_CLI_SCENARIO = "crash";
    req.env.FAKE_CLI_LINES = "20";
  }
  if (scenario === "hang") req.env.FAKE_CLI_SCENARIO = "hang";
  if (scenario === "resume") req.conversationId = sessionOf("resume");
  return req;
}

describe("claude harness conformance", () => {
  registerConformance(
    harnessConformance(
      () =>
        createClaudeHarness({
          bin: FAKE_CLI_PATH,
          auth: fixedAuth({ kind: "token", value: TOKEN }),
        }),
      {
        request,
        secrets: [TOKEN],
        probe: {
          env: {
            ...buildHarnessEnv({ home: probeHome }),
            FAKE_CLI_FIXTURE: fixture("probe-signed-in.txt"),
          },
        },
      },
    ),
    it,
  );
});

describe("claude plugin conformance", () => {
  registerConformance(pluginConformance(claudePlugin), it);
  // The "Send a test prompt" button, pressed against the fake CLI (R-12): never a real `claude`.
  // The probe env is built from nothing, so the fake gets no fixture and fails like a broken CLI;
  // the button must still answer { ok, message } in time.
  registerConformance(
    pluginConformance(claudePlugin, {
      config: { binaryPath: FAKE_CLI_PATH },
      secrets: { token: TOKEN },
      actions: true,
    }),
    it,
  );
});
