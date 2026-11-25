// Shared by the Codex tests: the profile on the kernel's scripted ACP agent (`fake-acp.mjs`), a
// RunPermissions stand-in, and tool-call shapes recorded in spike 3 (ids, paths and session ids
// replaced; no output kept).
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createAcpHarness, type AcpAuth, type AcpPluginOptions } from "@polvo/acp";
import { FAKE_ACP_PATH } from "@polvo/acp/testing";
import type { Harness } from "@polvo/kernel";
import type { RunPermissionRequest, RunPermissionsService } from "@polvo/kernel/harness";
import { createMemoryLogger, testSpace } from "@polvo/kernel/testing";

import { CODEX_ADAPTER_BIN, NODE_BIN, codexProfile } from "../src/profile.js";

export const API_KEY = "sk-proj-codex-test-key-0123456789abcdef";
export const PROFILE = codexProfile({ buildPath: [] });
export const BINS = { [CODEX_ADAPTER_BIN]: FAKE_ACP_PATH, [NODE_BIN]: process.execPath };

export interface Asked extends RunPermissionsService {
  asked: RunPermissionRequest[];
  allowedLog: RunPermissionRequest[];
}

export function permissions(allow = true): Asked {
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

export function harness(o: { auth?: AcpAuth; over?: Partial<AcpPluginOptions> } = {}): Harness {
  const auth = o.auth ?? { kind: "secret", value: API_KEY };
  return createAcpHarness(PROFILE, {
    bins: BINS,
    auth: (fn) => fn(auth),
    approvals: "ask",
    permissions: permissions(),
    space: testSpace(),
    log: createMemoryLogger(),
    settleMs: 300,
    ...o.over,
  });
}

/** A fresh host-owned state folder, like the engine's `<data>/harness-state/<space>`. */
export const tempStateDir = (): string => mkdtempSync(join(tmpdir(), "polvo-codex-state-"));

const say = (text: string) => ({ update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } });
export { say };

/** Codex's escalation for a shell command in `read-only` (spike 3, C6). */
export const SHELL_CALL = {
  update: {
    sessionUpdate: "tool_call",
    toolCallId: "exec-1",
    kind: "execute",
    title: "touch asked.txt",
    status: "in_progress",
    content: [{ type: "terminal", terminalId: "exec-1" }],
    rawInput: { command: "touch asked.txt", cwd: "/work/repo" },
    _meta: { terminal_info: { cwd: "/work/repo", terminal_id: "exec-1" } },
  },
};

export function shellPermission(o: { expectOption: string }): Record<string, unknown> {
  return {
    permission: {
      toolCall: {
        toolCallId: "exec-1",
        title: "touch asked.txt",
        rawInput: { command: "touch asked.txt", cwd: "/work/repo" },
        kind: "execute",
        status: "pending",
      },
      options: [
        { optionId: "allow_once", name: "Yes, proceed", kind: "allow_once" },
        { optionId: "accept_execpolicy_amendment", name: "Yes, and don't ask again", kind: "allow_always" },
        { optionId: "cancel", name: "No", kind: "reject_once" },
      ],
    },
    expectOption: o.expectOption,
    onAllow: [{ update: { sessionUpdate: "tool_call_update", toolCallId: "exec-1", status: "completed" } }],
    onReject: [{ update: { sessionUpdate: "tool_call_update", toolCallId: "exec-1", status: "failed" } }],
  };
}

/** An MCP tool call, then its approval request, which carries only the call id (spike 3, C5). */
export function mcpCall(server: string, tool: string): Record<string, unknown> {
  return {
    update: {
      sessionUpdate: "tool_call",
      toolCallId: "exec-2",
      kind: "execute",
      title: `mcp.${server}.${tool}`,
      status: "in_progress",
      rawInput: { server, tool, arguments: { slug: "home" } },
      _meta: { is_mcp_tool_call: true },
    },
  };
}

export function mcpApproval(o: { expectOption: string }): Record<string, unknown> {
  return {
    permission: {
      toolCall: { toolCallId: "exec-2", kind: "execute", status: "pending" },
      _meta: { is_mcp_tool_approval: true },
      options: [
        { optionId: "allow_once", name: "Allow", kind: "allow_once" },
        { optionId: "allow_session", name: "Allow for this session", kind: "allow_always" },
        { optionId: "allow_always", name: "Always allow", kind: "allow_always" },
        { optionId: "cancel", name: "Cancel", kind: "reject_once" },
      ],
    },
    expectOption: o.expectOption,
    onAllow: [{ update: { sessionUpdate: "tool_call_update", toolCallId: "exec-2", status: "completed" } }],
    onReject: [{ update: { sessionUpdate: "tool_call_update", toolCallId: "exec-2", status: "failed" } }],
  };
}
