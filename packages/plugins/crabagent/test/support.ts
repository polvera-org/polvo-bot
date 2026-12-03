// Shared by the crabagent tests: the profile on the kernel's scripted ACP agent (`fake-acp.mjs`,
// started in the binary's place, so its recorded argv is what crabagent would get), a
// RunPermissions stand-in, and tool calls in the shape crabagent's ACP mapping sends them
// (`crates/sandcrab-agent/src/acp/map.rs` of the Sandcrab repository; no real run was recorded).
import { createAcpHarness, type AcpAuth, type AcpPluginOptions, type AcpProfile } from "@polvo/acp";
import { FAKE_ACP_PATH } from "@polvo/acp/testing";
import type { Harness, RunPermissionRequest, RunPermissionsService } from "@polvo/kernel";
import { createMemoryLogger, testSpace } from "@polvo/kernel/testing";

import { modelsFromSetting } from "../src/models.js";
import { CRABAGENT_BIN, crabagentProfile, type CrabagentProfileOptions } from "../src/profile.js";

export const API_KEY = "sk-crabagent-test-key-0123456789abcdef";
export const BINS = { [CRABAGENT_BIN]: FAKE_ACP_PATH };

export const options = (over: Partial<CrabagentProfileOptions> = {}): CrabagentProfileOptions => {
  const provider = over.provider ?? "openrouter";
  return {
    provider,
    baseUrl: null,
    backend: "libkrun",
    template: "ts-dev",
    models: modelsFromSetting(undefined, provider),
    sandcrabHome: null,
    crabd: null,
    templatesDir: null,
    ...over,
  };
};

export const PROFILE = crabagentProfile(options());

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

export function harness(o: { profile?: AcpProfile; auth?: AcpAuth; over?: Partial<AcpPluginOptions> } = {}): Harness {
  const auth = o.auth ?? { kind: "secret", value: API_KEY };
  return createAcpHarness(o.profile ?? PROFILE, {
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

export const say = (text: string) => ({ update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } });

/** crabagent's three options for a request in `ask`. */
const OPTIONS = [
  { optionId: "allow_once", name: "Allow", kind: "allow_once" },
  { optionId: "allow_always", name: "Always allow", kind: "allow_always" },
  { optionId: "reject_once", name: "Reject", kind: "reject_once" },
];

/** A `bash` call as crabagent announces it: pending, with the tool's name in `_meta.sandcrab`. */
export const BASH_CALL = {
  update: {
    sessionUpdate: "tool_call",
    toolCallId: "c1",
    title: "touch asked.txt",
    kind: "execute",
    status: "pending",
    rawInput: { command: "touch asked.txt" },
    _meta: { sandcrab: { toolName: "bash" } },
  },
};

/** The request for a call already announced: it repeats the title, the kind, the raw input and `_meta`. */
export function permissionFor(
  call: { update: { toolCallId: string; title: string; kind: string; rawInput: unknown; _meta: unknown } },
  o: { expectOption: string },
): Record<string, unknown> {
  const { toolCallId, title, kind, rawInput, _meta } = call.update;
  return {
    permission: { toolCall: { toolCallId, title, kind, rawInput, _meta }, options: OPTIONS },
    expectOption: o.expectOption,
    onAllow: [{ update: { sessionUpdate: "tool_call_update", toolCallId, status: "completed" } }],
    onReject: [{ update: { sessionUpdate: "tool_call_update", toolCallId, status: "failed" } }],
  };
}

/** An MCP tool call: kind `other`, the server and the tool in `_meta.sandcrab`. */
export function mcpCall(server: string, tool: string) {
  return {
    update: {
      sessionUpdate: "tool_call",
      toolCallId: "m1",
      title: `${server}: ${tool}`,
      kind: "other",
      status: "pending",
      rawInput: { slug: "home" },
      // `toolName` is the model's name: the parts reduced to letters, digits, `_` and `-`.
      _meta: { sandcrab: { toolName: `mcp__${server}__${tool}`.replace(/[^A-Za-z0-9_-]/g, "_"), mcpServer: server, mcpTool: tool } },
    },
  };
}

/** `usage_update` as crabagent sends it for a priced model: the session's cost, and this run's. */
export const usage = (o: { sessionUsd: number; runUsd: number }) => ({
  update: {
    sessionUpdate: "usage_update",
    used: 1200,
    size: 200_000,
    cost: { amount: o.sessionUsd, currency: "USD" },
    _meta: { sandcrab: { model: "claude-haiku-5-5", costKnown: true, runCostUsd: o.runUsd } },
  },
});
