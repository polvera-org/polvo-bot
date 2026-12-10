// A computer run (#345) on the real `crabagent acp --host-sandbox`, with no model spend: a loopback
// stand-in for Anthropic's streaming API, reached as polvo's model proxy, asks for one `bash` call
// that prints the variables a computer run's command must see; polvo's bridge allows it under the
// engine's gate, never asking; the next model request carries the command's output, read here.
// Skipped unless CRABAGENT_HOST_SANDBOX_BIN is set (the absolute path of a crabagent binary, e.g.
// the release `pin.ts` pins). Linux or macOS; no sandbox, no Docker.
//
// The run user is the test's own, so the run launcher here starts crabagent without `setpriv`
// (a run user's sweep would stop the test runner itself); what is checked is what crabagent hands
// its commands, which the launcher does not change.
import { dirname, join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { createAcpHarness } from "@polvo/acp";
import { asComputerRun } from "@polvo/acp/testing";
import type { RunAs, RunRequest } from "@polvo/kernel";
import { bindRunLauncher, createLocalLauncher } from "@polvo/kernel/harness";
import { collectRun, createMemoryLogger, removeRunDirs, tempRunRequest, testSpace } from "@polvo/kernel/testing";

import { CRABAGENT_BIN, crabagentProfile } from "../../src/profile.js";
import { options, permissions } from "../support.js";
import { fakeModel, printed, toolResults, type FakeModel } from "./fake-model.js";

const BIN = process.env.CRABAGENT_HOST_SANDBOX_BIN ?? "";
const TOKEN = `polvo-run-${"c".repeat(64)}`;
const RUN_AS: RunAs = { uid: process.getuid!(), gid: process.getgid!() };
/** What the command prints: one `NAME=value` line per variable, `-` when it is not set. */
const VARS = ["HOME", "PATH", "POLVO_BROKER_URL", "POLVO_BROKER_TOKEN_FILE", "HTTPS_PROXY", "ANTHROPIC_API_KEY"];
const COMMAND = VARS.map((v) => `printf '${v}=%s\\n' "\${${v}--}"`).join("; ");

const made: RunRequest[] = [];
const models: FakeModel[] = [];
afterAll(async () => {
  made.forEach(removeRunDirs);
  await Promise.all(models.map((m) => m.close()));
});

describe.skipIf(!BIN)("crabagent acp --host-sandbox: a computer run's command sees the computer's environment", () => {
  it("HOME, PATH with the shims first and the broker's variables reach `bash`; the proxy token does not; nothing is asked", async () => {
    const model = await fakeModel(COMMAND);
    models.push(model);
    const { url, bodies } = model;
    const profile = crabagentProfile(options({ backend: "polvo", provider: "anthropic", models: [] }));
    const asked = permissions(false);
    const harness = createAcpHarness(profile, {
      bins: { [CRABAGENT_BIN]: BIN },
      harnessRoot: dirname(BIN),
      approvals: "ask",
      permissions: asked,
      space: testSpace(),
      log: createMemoryLogger(),
      settleMs: 1000,
    });
    const req = tempRunRequest({ model: "claude-haiku-5-5", runAs: RUN_AS, modelProxy: { url, token: TOKEN } });
    made.push(req);
    asComputerRun(req);
    const local = createLocalLauncher();
    const unbind = bindRunLauncher({ ...local, spawn: (spec) => local.spawn({ ...spec, as: { kind: "run", runAs: null } }) });
    let events;
    try {
      ({ events } = await collectRun(await harness.start(req)));
    } finally {
      unbind();
    }
    expect(events.at(-1), JSON.stringify(events)).toMatchObject({ kind: "result", ok: true, text: "Done." });
    expect(asked.asked).toEqual([]);
    expect(asked.allowedLog.map((r) => r.toolName)).toEqual(["bash"]);
    // The model was reached through the "proxy" with its token, twice.
    expect(bodies.map((b) => [b._path, b._auth])).toEqual([
      ["/v1/messages", TOKEN],
      ["/v1/messages", TOKEN],
    ]);
    const result = toolResults(bodies[1]!);
    const seen = printed(result, VARS);
    expect(seen, result).toEqual({
      HOME: req.env.HOME,
      PATH: req.env.PATH,
      POLVO_BROKER_URL: req.env.POLVO_BROKER_URL,
      POLVO_BROKER_TOKEN_FILE: join(req.runDir, "broker-token"),
      HTTPS_PROXY: req.env.HTTPS_PROXY,
      // crabagent keeps the model key variables from its commands.
      ANTHROPIC_API_KEY: "-",
    });
    expect(seen.PATH!.split(":")[0]).toBe("/opt/polvo/agent/bin");
  }, 60_000);
});
