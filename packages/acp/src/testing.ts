// @polvo/acp/testing: runs an ACP profile against the kernel's scripted agent (`fake-acp.mjs`), so
// a plugin's tests need no real agent CLI and no network. `fakeAcpFixtures` gives the harness
// conformance suite its requests; `fakeAcpRequest` builds one request with a script of your own.
//
// The profile under test must launch `bins.<its probe bin>` as the agent (point that bin at
// `FAKE_ACP_PATH`) and pass `req.env` through: the fake reads its script from there.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { RunRequest } from "@polvo/kernel";
import { buildHarnessEnv } from "@polvo/kernel/harness";
import { tempRunRequest, type HarnessFixtures, type HarnessScenario } from "@polvo/kernel/testing";

import type { AcpProfile } from "./profile.js";

export { FAKE_ACP_PATH } from "@polvo/kernel/testing";

const say = (text: string) => ({
  update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
});

/** A permission step offering all three usual options; the test agent expects `allow_once`. */
export function permissionStep(o: {
  toolCallId: string;
  kind: string;
  title: string;
  onAllow?: unknown[];
  onReject?: unknown[];
  expectOption?: string;
}): Record<string, unknown> {
  return {
    permission: {
      toolCall: { toolCallId: o.toolCallId, kind: o.kind, title: o.title },
      options: [
        { optionId: "allow-once", name: "Allow", kind: "allow_once" },
        { optionId: "allow-always", name: "Always allow", kind: "allow_always" },
        { optionId: "reject-once", name: "Reject", kind: "reject_once" },
      ],
    },
    ...(o.expectOption !== undefined ? { expectOption: o.expectOption } : {}),
    onAllow: o.onAllow ?? [],
    onReject: o.onReject ?? [],
  };
}

/** The turn the fake plays for each conformance scenario. */
export const FAKE_ACP_TURNS: Record<HarnessScenario, unknown[]> = {
  reply: [say("Hel"), say("lo."), { stop: "end_turn", usage: { inputTokens: 10, outputTokens: 2 } }],
  resume: [say("Again."), { stop: "end_turn" }],
  tool: [
    { update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "touch x", kind: "execute", status: "pending", rawInput: { command: "touch x" } } },
    permissionStep({
      toolCallId: "t1",
      kind: "execute",
      title: "touch x",
      expectOption: "allow-once",
      onAllow: [{ update: { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" } }],
      onReject: [{ update: { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "failed" } }],
    }),
    say("Done."),
    { stop: "end_turn" },
  ],
  error: [{ error: { code: -32603, message: "the model refused" } }],
  crash: [say("Hm"), { exit: 3, stderr: "boom" }],
  hang: [say("Working"), { hang: true }],
};

/**
 * A script for `profile`: its read and edit modes, its forbidden modes, and its models, starting
 * in the first forbidden mode (so hardening has to move it), resume and load both offered.
 */
export function fakeAcpScript(profile: AcpProfile, turn: unknown[], over: Record<string, unknown> = {}): Record<string, unknown> {
  const modes = [...new Set([profile.modes.read, profile.modes.edit, ...profile.forbiddenModes])];
  return {
    agentInfo: { name: "fake", version: "1.0.0" },
    capabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
    sessionId: "sess-1",
    modes,
    startMode: profile.forbiddenModes[0] ?? profile.modes.read,
    models: profile.models.map((m) => m.id),
    turn,
    ...over,
  };
}

/** Points `req.env` at a script (written into the run's home, never its workdir or runDir). */
export function useFakeScript(req: RunRequest, script: Record<string, unknown>): RunRequest {
  const file = join(req.home, "fake-acp-script.json");
  writeFileSync(file, JSON.stringify(script));
  req.env = {
    ...req.env,
    FAKE_ACP_SCRIPT: file,
    FAKE_ACP_RECORD: join(req.home, "fake-acp-record.jsonl"),
    FAKE_ACP_PIDFILE: join(req.home, "fake-acp-pids"),
  };
  return req;
}

/** A fresh request (`tempRunRequest`) that makes the fake play `turn`. Add it to `made` to clean up. */
export function fakeAcpRequest(o: {
  profile: AcpProfile;
  turn: unknown[];
  script?: Record<string, unknown>;
  request?: Partial<RunRequest>;
  made?: RunRequest[];
}): RunRequest {
  const req = tempRunRequest(o.request ?? {});
  o.made?.push(req);
  return useFakeScript(req, fakeAcpScript(o.profile, o.turn, o.script));
}

/**
 * Makes `req` a computer run as the engine builds one (agent's computer design 2, 3): the grants
 * set, network on, `autonomy` unless told otherwise, and the engine's computer env (agent shims
 * first on PATH, tool homes, git over https, the egress proxy, the broker's variables with the
 * `credential` grant), keeping the fake's script variables.
 */
export function asComputerRun(req: RunRequest, o: { autonomy?: boolean; credential?: boolean } = {}): RunRequest {
  const credential = o.credential ?? true;
  const fake = Object.fromEntries(Object.entries(req.env).filter(([k]) => k.startsWith("FAKE_ACP_")));
  req.computer = { box: true, credential };
  req.autonomy = o.autonomy ?? true;
  req.network = true;
  req.env = {
    ...buildHarnessEnv({
      home: req.home,
      proxyUrl: "http://run-token@127.0.0.1:3128",
      computer: {
        gitUser: { name: "Agent", email: "agent@polvo.invalid" },
        broker: credential ? { url: "http://127.0.0.1:3129", tokenFile: join(req.runDir, "broker-token") } : null,
      },
    }),
    ...fake,
  };
  return req;
}

/** What the fake received: `{ argv, env, cwd }` first, then one message per line. */
export function fakeAcpRecord(req: RunRequest): Record<string, unknown>[] {
  return readFileSync(req.env.FAKE_ACP_RECORD!, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

/**
 * `HarnessFixtures` for `harnessConformance`: every scenario on the fake, with an MCP grant (so
 * the bearer token is checked against argv and the recorded argv), and a probe that answers ok.
 */
export function fakeAcpFixtures(
  profile: AcpProfile,
  o: { made: RunRequest[]; secrets?: string[]; request?: Partial<RunRequest> },
): HarnessFixtures {
  const probeHome = mkdtempSync(join(tmpdir(), "polvo-acp-probe-fixture-"));
  const probeScript = join(probeHome, "script.json");
  writeFileSync(probeScript, JSON.stringify(fakeAcpScript(profile, [])));
  return {
    request(scenario) {
      const req = fakeAcpRequest({
        profile,
        turn: FAKE_ACP_TURNS[scenario],
        made: o.made,
        request: {
          mcp: { name: "polvo", url: "http://127.0.0.1:1/mcp", token: "f".repeat(64), tools: [] },
          ...o.request,
        },
      });
      if (scenario === "resume") req.conversationId = "sess-earlier";
      return req;
    },
    recordFile: (req) => req.env.FAKE_ACP_RECORD!,
    secrets: o.secrets ?? [],
    probe: { env: { ...buildHarnessEnv({ home: probeHome }), FAKE_ACP_SCRIPT: probeScript } },
  };
}
