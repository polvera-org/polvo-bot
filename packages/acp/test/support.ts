// A neutral test profile for the base, and a RunPermissions stand-in that records what it was asked.
import { join } from "node:path";

import type { HarnessModel, RunRequest } from "@polvo/kernel";
import type { RunPermissionRequest, RunPermissionsService } from "@polvo/kernel/harness";
import { createMemoryLogger, testSpace } from "@polvo/kernel/testing";

import type { AcpPluginOptions, AcpProfile, ToolCallView } from "../src/index.js";
import { FAKE_ACP_PATH } from "../src/testing.js";

export const TEST_MODELS: HarnessModel[] = [
  { id: "fast", name: "Fast", tier: "fast" },
  { id: "deep", name: "Deep", tier: "deep" },
];

export const TEST_PROFILE: AcpProfile = {
  id: "test-acp",
  name: "Test agent",
  modelHosts: ["api.test.invalid"],
  capabilities: {
    resume: true,
    tools: true,
    cost: "none",
    usage: true,
    textDeltas: true,
    images: false,
    hardBudget: false,
    toolCallHoldMs: 60_000,
    contextUsage: true,
    compaction: "engine",
    permissionPrompt: true,
    extraDirs: true,
  },
  models: TEST_MODELS,
  launch: ({ bins }) => ({ argv: [bins["test-acp"]!], env: { TEST_ACP_LAUNCHED: "1" } }),
  homes: (req: RunRequest) => ({ env: {}, args: [], make: [], perRun: [join(req.runDir, "agent-home")] }),
  modes: { read: "read-only", edit: "write" },
  forbiddenModes: ["yolo"],
  modelOptions: (model) => (model === "deep" ? [{ configId: "effort", value: "high" }] : []),
  sessionMeta: ({ mode }) => ({ test: { mode } }),
  persona: "std",
  mcpServer: (mcp) => ({
    type: "http",
    name: mcp.name,
    url: mcp.url,
    headers: [{ name: "Authorization", value: `Bearer ${mcp.token}` }],
  }),
  appTool: (call: ToolCallView) => (call.title.startsWith("mcp.polvo.") ? call.title.slice("mcp.polvo.".length) : null),
  describe: (call: ToolCallView) => ({ toolName: call.kind === "execute" ? "shell" : call.kind, input: call.rawInput ?? {} }),
  noise: (text) => text.startsWith("Warning: adapter"),
  controlFiles: [".testagent", ".gemini/config.json"],
  auth: {
    env: (a): Record<string, string> => (a.kind === "secret" ? { TEST_ACP_KEY: a.value } : {}),
    metered: (a) => a.kind === "secret",
    notSignedIn: "The test agent is not signed in.",
  },
};

export interface FakePermissions extends RunPermissionsService {
  asked: RunPermissionRequest[];
  allowedLog: RunPermissionRequest[];
  answer: { allow: boolean; message: string };
}

export function fakePermissions(answer = { allow: true, message: "" }): FakePermissions {
  const p: FakePermissions = {
    asked: [],
    allowedLog: [],
    answer,
    ask(_space, _runId, request) {
      p.asked.push(request);
      return Promise.resolve(p.answer);
    },
    allowed(_space, _runId, request) {
      p.allowedLog.push(request);
    },
  };
  return p;
}

export function testOptions(over: Partial<AcpPluginOptions> = {}): AcpPluginOptions {
  return {
    bins: { "test-acp": FAKE_ACP_PATH },
    approvals: "ask",
    permissions: fakePermissions(),
    space: testSpace(),
    log: createMemoryLogger(),
    settleMs: 300,
    ...over,
  };
}
