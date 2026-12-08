// A computer run (#371) on the real `crabagent acp --host-sandbox` drives the browser, with no model
// spend: the loopback stand-in model asks for two `bash` calls that run `agent-browser` against a
// loopback page the test serves: the first opens the page, the second reads its title, screenshots
// it into the run's working directory and closes the browser. The run works without asking, so
// polvo's bridge allows both calls and notes them, with no card. The test reads the PNG: the page's
// colour must fill most of it, with the heading drawn on top.
// Skipped unless CRABAGENT_HOST_SANDBOX_BIN is set (the absolute path of a crabagent binary, e.g.
// the release `pin.ts` pins) and the agent-browser shim is installed in /opt/polvo/agent/bin
// (deploy/agent/bin/agent-browser, as in the workspace image). Linux; no sandbox, no Docker.
//
// The run user is the test's own, so the run launcher starts crabagent without `setpriv` (a run
// user's sweep would stop the test runner itself).
import { spawnSync } from "node:child_process";
import { existsSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { createAcpHarness } from "@polvo/acp";
import { asComputerRun } from "@polvo/acp/testing";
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
  type TestPage,
} from "@polvo/kernel/testing";

import { CRABAGENT_BIN, crabagentProfile } from "../../src/profile.js";
import { options, permissions } from "../support.js";
import { fakeModel, printed, toolResultTexts, type FakeModel } from "./fake-model.js";

const BIN = process.env.CRABAGENT_HOST_SANDBOX_BIN ?? "";
const MISSING = BIN ? browserMissing() : "CRABAGENT_HOST_SANDBOX_BIN is not set";
const TOKEN = `polvo-run-${"c".repeat(64)}`;
const RUN_AS: RunAs = { uid: process.getuid!(), gid: process.getgid!() };
/** A run slot no real run here has: the shim's socket dir is per uid and slot. */
const SLOT = String(900 + (process.pid % 100));
const SOCKET_DIR = `/tmp/ab-${RUN_AS.uid}-${SLOT}`;
const SHOT = "browser-shot.png";

const made: RunRequest[] = [];
const closers: (FakeModel | TestPage)[] = [];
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
  await Promise.all(closers.map((c) => c.close()));
  rmSync(SOCKET_DIR, { recursive: true, force: true });
});

describe.skipIf(MISSING !== null)(`crabagent acp --host-sandbox drives the browser in a computer run${MISSING ? ` (skipped: ${MISSING})` : ""}`, () => {
  it("`bash` runs the agent-browser shim, which opens the loopback page and writes a screenshot of it; nothing is asked", async () => {
    const page = await serveTestPage();
    const model = await fakeModel(browserCommands(page.url, SHOT));
    closers.push(page, model);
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
    const req = tempRunRequest({ model: "claude-haiku-5-5", runAs: RUN_AS, modelProxy: { url: model.url, token: TOKEN } });
    made.push(req);
    asComputerRun(req);
    // The engine gives every run its slot (runs/request.ts).
    req.env.POLVO_RUN_SLOT = SLOT;
    const local = createLocalLauncher();
    const unbind = bindRunLauncher({ ...local, spawn: (spec) => local.spawn({ ...spec, as: { kind: "run", runAs: null } }) });
    let events;
    try {
      ({ events } = await collectRun(await harness.start(req)));
    } finally {
      unbind();
    }
    expect(events.at(-1), JSON.stringify(events)).toMatchObject({ kind: "result", ok: true, text: "Done." });
    // Allowed under "Work without asking" and noted; nobody was asked.
    expect(asked.asked).toEqual([]);
    expect(asked.allowedLog.map((r) => r.toolName)).toEqual(["bash", "bash"]);
    expect(model.bodies).toHaveLength(3);

    // One result per call: the first opened the page and returned (the browser's daemon kept
    // running without holding the call open); the second found that page still open.
    const results = toolResultTexts(model.bodies[2]!);
    expect(results).toHaveLength(2);
    const result = results.join("\n");
    const seen = Object.assign({}, ...results.map((r) => printed(r, ["AGENT_BROWSER", "TITLE"]))) as Record<string, string>;
    // The shell found the shim first on PATH, and the page loaded in the browser.
    expect(seen, result).toEqual({
      AGENT_BROWSER: AGENT_BROWSER_SHIM,
      TITLE: BROWSER_PAGE_TITLE,
    });
    expect(page.hits.length).toBeGreaterThan(0);
    expect(page.hits.every((ua) => ua.includes("HeadlessChrome")), page.hits.join("\n")).toBe(true);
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
});
