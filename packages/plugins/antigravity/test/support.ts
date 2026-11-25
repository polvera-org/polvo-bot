// What the tests share: harness options on the kernel's scripted agent, a RunPermissions stand-in
// that records what it was asked, and agy's own message shapes from spike 3 (scrubbed: paths
// shortened, ids kept, the spike's MCP server renamed `polvo`).
import type { AcpPluginOptions } from "@polvo/acp";
import { FAKE_ACP_PATH } from "@polvo/acp/testing";
import type { RunPermissionRequest, RunPermissionsService } from "@polvo/kernel/harness";
import { createMemoryLogger, testSpace } from "@polvo/kernel/testing";

export const API_KEY = "AIza".padEnd(39, "k");

export interface FakePermissions extends RunPermissionsService {
  asked: RunPermissionRequest[];
  allowedLog: RunPermissionRequest[];
}

export function fakePermissions(answer = { allow: true, message: "" }): FakePermissions {
  const p: FakePermissions = {
    asked: [],
    allowedLog: [],
    ask(_space, _runId, request) {
      p.asked.push(request);
      return Promise.resolve(answer);
    },
    allowed(_space, _runId, request) {
      p.allowedLog.push(request);
    },
  };
  return p;
}

export function agyOptions(over: Partial<AcpPluginOptions> = {}): AcpPluginOptions {
  return {
    bins: { antigravity: FAKE_ACP_PATH },
    auth: (fn) => fn({ kind: "secret", value: API_KEY }),
    approvals: "ask",
    permissions: fakePermissions(),
    space: testSpace(),
    log: createMemoryLogger(),
    settleMs: 300,
    ...over,
  };
}

/** agy's options: only these two, never an "always" (spike 2). */
export const AGY_OPTIONS = [
  { optionId: "allow", name: "Allow", kind: "allow_once" },
  { optionId: "deny", name: "Deny", kind: "reject_once" },
];

/** `tool_call` updates as agy 1.5.17 sent them (spike 3, a3), with the extra `name` and `args`. */
export const AGY_CALLS = {
  shell: {
    sessionUpdate: "tool_call",
    toolCallId: "call_17448962334684124881",
    name: "run_command",
    args: { CommandLine: "ls", WaitMsBeforeAsync: 5000, toolSummary: "List directory contents" },
    status: "in_progress",
    kind: "execute",
    title: "ls",
    rawInput: { CommandLine: "ls", WaitMsBeforeAsync: 5000, toolSummary: "List directory contents" },
  },
  write: {
    sessionUpdate: "tool_call",
    toolCallId: "call_5743145520678418159",
    name: "write_file",
    args: { Content: "hi", Path: "/tmp/outside/x.txt" },
    status: "in_progress",
    kind: "edit",
    title: "File ../outside/x.txt",
    locations: [{ path: "/tmp/outside/x.txt" }],
    rawInput: { Content: "hi", Path: "/tmp/outside/x.txt" },
  },
  mcp: {
    sessionUpdate: "tool_call",
    toolCallId: "call_4875296033651181761",
    name: "mcp_polvo_page_publish",
    args: { toolSummary: "Publish the page" },
    status: "in_progress",
    kind: "other",
    title: "Run mcp_polvo_page_publish",
    rawInput: { toolSummary: "Publish the page" },
  },
  denied: {
    sessionUpdate: "tool_call",
    toolCallId: "call_14798727605968261609",
    name: "run_command",
    args: { CommandLine: "touch denied.txt", WaitMsBeforeAsync: 5000, toolSummary: "Touch denied file" },
    status: "in_progress",
    kind: "execute",
    title: "touch denied.txt",
    rawInput: { CommandLine: "touch denied.txt", WaitMsBeforeAsync: 5000, toolSummary: "Touch denied file" },
  },
} as const;

/** The permission step agy sends for `call`, then its update on allow and on reject. */
export function agyPermission(call: (typeof AGY_CALLS)[keyof typeof AGY_CALLS], o: { expect?: string } = {}) {
  const pending = { ...call, status: "pending" };
  return [
    { update: call },
    {
      permission: { toolCall: pending, options: AGY_OPTIONS },
      ...(o.expect ? { expectOption: o.expect } : {}),
      onAllow: [{ update: { ...call, sessionUpdate: "tool_call_update", status: "completed" } }],
      // A refusal fails the call, then the turn ends with no text (spike 2, G6).
      onReject: [
        {
          update: {
            ...call,
            sessionUpdate: "tool_call_update",
            status: "failed",
            rawOutput: `permission check failed for unsandboxed "${call.title}": user denied permission`,
          },
        },
      ],
    },
  ];
}
