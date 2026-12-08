// Shared by the pi harness tests: the harness on the scripted fake CLI (`fake-pi.mjs`, run with
// this Node), a RunPermissions stand-in, and requests that make the fake play a scenario.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type {
  Harness,
  RunPermissionRequest,
  RunPermissionsService,
  RunRequest,
} from "@polvo/kernel";
import { buildHarnessEnv } from "@polvo/kernel/harness";
import {
  createMemoryLogger,
  tempRunRequest,
  testSpace,
  type HarnessFixtures,
} from "@polvo/kernel/testing";

import { fixedAuth, type PiAuth } from "../src/auth.js";
import { createPiHarness, type PiHarnessOptions } from "../src/harness.js";

export const FAKE_PI = fileURLToPath(new URL("./fake-pi.mjs", import.meta.url));
/** The fake's folder stands in for `/opt/polvo-harness` in a computer run. */
export const FAKE_PI_ROOT = dirname(FAKE_PI);
export const API_KEY = "sk-ant-api03-pi-test-key-0123456789abcdef";
export const KEY_AUTH: PiAuth = { kind: "key", provider: "anthropic", value: API_KEY };

export interface Perms extends RunPermissionsService {
  asked: RunPermissionRequest[];
  allowedLog: RunPermissionRequest[];
}

export function permissions(allow = true): Perms {
  const p: Perms = {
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

export function harness(over: Partial<PiHarnessOptions> = {}): Harness {
  return createPiHarness({
    bin: FAKE_PI,
    node: process.execPath,
    provider: "anthropic",
    auth: fixedAuth(KEY_AUTH),
    approvals: "ask",
    permissions: permissions(),
    space: testSpace(),
    log: createMemoryLogger(),
    settleMs: 300,
    ...over,
  });
}

export type FakeScenario =
  | "reply"
  | "tool"
  | "error"
  | "crash"
  | "hang"
  | "mcp_error"
  | "dialog"
  | "handled"
  | "refuse_prompt"
  | "compacted"
  | "no_state";

export const MCP = {
  name: "polvo" as const,
  url: "http://127.0.0.1:1/mcp",
  token: "f".repeat(64),
  tools: ["wait", "permission"],
};
export const PROXY = { url: "http://127.0.0.1:2/", token: "p".repeat(48) };

/**
 * A fresh request, with a state folder beside its workdir (removed with it), that makes the fake
 * play `scenario`. Add it to `made` to clean up.
 */
export function fakeRequest(
  scenario: FakeScenario,
  o: { made?: RunRequest[]; over?: Partial<RunRequest>; env?: Record<string, string> } = {},
): RunRequest {
  const req = tempRunRequest(o.over ?? {});
  o.made?.push(req);
  if (!("stateDir" in (o.over ?? {}))) {
    req.stateDir = join(req.workdir, "..", "state");
    mkdirSync(req.stateDir);
  }
  req.env = {
    ...req.env,
    FAKE_PI_SCENARIO: scenario,
    FAKE_PI_RECORD: join(req.home, "fake-pi-record.jsonl"),
    ...o.env,
  };
  return req;
}

/**
 * `req` as the engine hands over a computer run: `computer.box`, working without asking unless
 * `autonomy` says otherwise, and the computer's env (the agent's shims first on PATH, the run's
 * HOME with its tool homes, git, the egress proxy and the broker), keeping the fake's variables.
 */
export function asComputerRun(req: RunRequest, o: { autonomy?: boolean } = {}): RunRequest {
  const fake = Object.fromEntries(
    Object.entries(req.env).filter(([k]) => k.startsWith("FAKE_PI_")),
  );
  req.computer = { box: true, credential: true };
  req.autonomy = o.autonomy ?? true;
  req.network = true;
  req.env = {
    ...buildHarnessEnv({
      home: req.home,
      proxyUrl: "http://run-token@127.0.0.1:3128",
      computer: {
        gitUser: { name: "Agent", email: "agent@polvo.invalid" },
        broker: { url: "http://127.0.0.1:3129", tokenFile: join(req.runDir, "broker-token") },
      },
    }),
    ...fake,
  };
  return req;
}

/** A session the space already has: `<stateDir>/pi/sessions/<id>`. */
export function seedSession(req: RunRequest, id = "earlier.jsonl"): string {
  const dir = join(req.stateDir!, "pi", "sessions");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, id);
  writeFileSync(file, `${JSON.stringify({ type: "session", id: "earlier" })}\n`);
  return file;
}

/** What the fake recorded: `{ argv, env, cwd }` first, then one entry per line. */
export function fakeRecord(req: RunRequest): Record<string, unknown>[] {
  return readFileSync(req.env.FAKE_PI_RECORD!, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

/** The commands the fake received, by type. */
export const commandsOf = (req: RunRequest): Record<string, unknown>[] =>
  fakeRecord(req).flatMap((r) => (r.cmd ? [r.cmd as Record<string, unknown>] : []));

/** `HarnessFixtures` for `harnessConformance`: every scenario on the fake, with polvo's tools. */
export function piFixtures(o: { made: RunRequest[] }): HarnessFixtures {
  const probeHome = mkdtempSync(join(tmpdir(), "polvo-pi-probe-fixture-"));
  return {
    request(scenario) {
      const req = fakeRequest(scenario === "resume" ? "reply" : scenario, {
        made: o.made,
        over: { mcp: MCP, modelProxy: PROXY },
      });
      if (scenario === "resume") req.conversationId = "earlier.jsonl";
      if (scenario === "resume") seedSession(req);
      return req;
    },
    recordFile: (req) => req.env.FAKE_PI_RECORD!,
    secrets: [API_KEY, PROXY.token],
    probe: { env: buildHarnessEnv({ home: probeHome }) },
  };
}
