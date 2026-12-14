// Computer runs over ACP (agent's computer design 2, 3.3, G4): a profile that cannot keep the
// computer's guarantees refuses one before the spawn; one that can gets the engine's env unchanged
// and starts only pinned artifacts from the harness root (host tools outside the run's folders).
// A gate-approved one is allowed by the host, each request noted, never asked.
import { dirname, join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { isCodedError } from "@polvo/base";
import type { RunRequest } from "@polvo/kernel";
import { collectRun, createMemoryLogger, removeRunDirs } from "@polvo/kernel/testing";

import { acpComputerRun } from "../src/computer.js";
import { prepareAcpRun } from "../src/local.js";
import { checkComputerLaunch, createAcpHarness, type AcpPluginOptions, type AcpProfile, type ComputerLaunch } from "../src/index.js";
import { asComputerRun, FAKE_ACP_PATH, FAKE_ACP_TURNS, fakeAcpRecord, fakeAcpRequest, permissionStep } from "../src/testing.js";
import { TEST_PROFILE, fakePermissions, testOptions } from "./support.js";

const made: RunRequest[] = [];
afterAll(() => made.forEach(removeRunDirs));

/** The fake agent's folder stands in for `/opt/polvo-harness`. */
const ROOT = dirname(FAKE_ACP_PATH);
const COMPUTER: AcpProfile = { ...TEST_PROFILE, computer: { hostBins: ["node"] } };
const BINS = { "test-acp": FAKE_ACP_PATH, node: process.execPath };

const execTurn = [
  { update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "git push", kind: "execute", status: "pending", rawInput: { command: "git push" } } },
  permissionStep({ toolCallId: "t1", kind: "execute", title: "git push", expectOption: "allow-once" }),
  { stop: "end_turn" },
];

function computerRequest(o: { turn?: unknown[]; autonomy?: boolean; credential?: boolean; request?: Partial<RunRequest> } = {}) {
  const req = fakeAcpRequest({ profile: COMPUTER, turn: o.turn ?? FAKE_ACP_TURNS.reply, made, ...(o.request ? { request: o.request } : {}) });
  return asComputerRun(req, { ...(o.autonomy !== undefined ? { autonomy: o.autonomy } : {}), ...(o.credential !== undefined ? { credential: o.credential } : {}) });
}

const options = (over: Partial<AcpPluginOptions> = {}) => testOptions({ bins: BINS, harnessRoot: ROOT, ...over });

async function run(req: RunRequest, profile: AcpProfile = COMPUTER, over: Partial<AcpPluginOptions> = {}) {
  return collectRun(await createAcpHarness(profile, options(over)).start(req));
}

const prepare = (req: RunRequest, profile: AcpProfile = COMPUTER, over: Partial<AcpPluginOptions> = {}) =>
  prepareAcpRun({ req, profile, options: options(over), auth: { kind: "none" } });

describe("which runs are computer runs", () => {
  it("box only, never untrusted or a summary", () => {
    expect(acpComputerRun({ computer: { box: true, credential: false } })).toBe(true);
    expect(acpComputerRun({ computer: { box: false, credential: true } })).toBe(false);
    expect(acpComputerRun({ computer: null })).toBe(false);
    expect(acpComputerRun({ computer: { box: true, credential: true }, profile: "untrusted" })).toBe(false);
    expect(acpComputerRun({ computer: { box: true, credential: true }, purpose: "summary" })).toBe(false);
    expect(acpComputerRun({ computer: { box: true, credential: true }, purpose: "compact" })).toBe(false);
  });
});

describe("checkComputerLaunch, for a harness outside the ACP base", () => {
  // pi (#345) launches itself: only a name and its host tools, no AcpProfile.
  const base = (): ComputerLaunch => {
    const req = computerRequest();
    return { req, profile: { name: "pi", computer: { hostBins: ["node"] } }, bins: BINS, argv: [process.execPath, FAKE_ACP_PATH], env: { ...req.env, EXTRA: "1" }, root: ROOT };
  };

  it("passes the engine's env unchanged plus variables of its own", () => {
    expect(() => checkComputerLaunch(base())).not.toThrow();
  });

  it("names the harness in a refusal: a pinned entry outside the root, a changed variable", () => {
    const c = base();
    expect(() => checkComputerLaunch({ ...c, bins: { ...BINS, "test-acp": process.execPath } })).toThrow(/^pi: .*pinned test-acp/);
    expect(() => checkComputerLaunch({ ...c, env: { ...c.env, HOME: "/elsewhere" } })).toThrow(/^pi: .*HOME would differ/);
  });
});

describe("a profile without `computer`", () => {
  it("refuses a computer run, with or without autonomy, never retried, nothing spawned", async () => {
    for (const autonomy of [true, false]) {
      const req = computerRequest({ autonomy });
      const { events } = await run(req, TEST_PROFILE);
      expect(events).toEqual([
        {
          kind: "error",
          message: expect.stringContaining("Test agent cannot take a computer run yet") as unknown,
          fatal: true,
          retry: false,
        },
      ]);
      expect(() => fakeAcpRecord(req)).toThrow();
    }
    await expect(createAcpHarness(TEST_PROFILE, options()).prepare(computerRequest())).rejects.toSatisfy((e: unknown) =>
      isCodedError(e, "refused_run"),
    );
  });

  it("still takes a standard run", async () => {
    const req = fakeAcpRequest({ profile: TEST_PROFILE, turn: FAKE_ACP_TURNS.reply, made });
    const { events } = await run(req, TEST_PROFILE);
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
  });
});

describe("a profile with `computer`", () => {
  it("launches the pinned agent with the engine's env unchanged: shims first, HOME, git, broker", async () => {
    const log = createMemoryLogger();
    const req = computerRequest();
    const { events } = await run(req, COMPUTER, { log });
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
    const [first] = fakeAcpRecord(req) as [{ env: Record<string, string> }];
    for (const [k, v] of Object.entries(req.env)) expect(first.env[k], k).toBe(v);
    expect(first.env.PATH!.split(":")[0]).toBe("/opt/polvo/agent/bin");
    expect(first.env.HOME).toBe(req.home);
    expect(first.env.POLVO_BROKER_TOKEN_FILE).toBe(join(req.runDir, "broker-token"));
    expect(first.env.TEST_ACP_LAUNCHED).toBe("1");
    expect(log.entries.find((e) => e.msg === "harness run start")?.data).toEqual({
      runId: req.runId,
      harness: "test-acp",
      transport: "acp",
      computer: true,
      autonomy: true,
    });
  });

  it("prepare: the pinned agent is what starts", async () => {
    const { prepared } = await prepare(computerRequest());
    expect(prepared.argv).toEqual([FAKE_ACP_PATH]);
    await prepared.cleanup();
  });

  it("a gate-approved computer run: allow_once and a notice, never a card", async () => {
    const permissions = fakePermissions({ allow: false, message: "no" });
    const req = computerRequest({ turn: execTurn });
    const { events } = await run(req, COMPUTER, { permissions });
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
    expect(permissions.asked).toEqual([]);
    expect(permissions.allowedLog.map((r) => r.title)).toEqual(["git push"]);
  });

  it("without autonomy, `ask` asks the owner", async () => {
    const permissions = fakePermissions();
    const req = computerRequest({ turn: execTurn, autonomy: false });
    await run(req, COMPUTER, { permissions });
    expect(permissions.asked).toHaveLength(1);
    expect(permissions.allowedLog).toEqual([]);
  });

  it("refuses a pinned artifact outside the harness root, or one climbing out of it", async () => {
    const outside = { "test-acp": process.execPath, node: process.execPath };
    await expect(prepare(computerRequest(), COMPUTER, { bins: outside })).rejects.toSatisfy((e: unknown) => isCodedError(e, "bad_path"));
    // A file that is there, named through the root: `..` is folded before the check.
    const climbing = { "test-acp": `${ROOT}/../package.json`, node: process.execPath };
    await expect(prepare(computerRequest(), COMPUTER, { bins: climbing })).rejects.toSatisfy((e: unknown) => isCodedError(e, "bad_path"));
    // The same artifacts serve a standard run.
    const standard = fakeAcpRequest({ profile: COMPUTER, turn: [], made });
    const { prepared } = await prepare(standard, COMPUTER, { bins: outside });
    await prepared.cleanup();
  });

  it("refuses a host tool, or the program started, inside a folder the run can write", async () => {
    const req = computerRequest();
    const planted = join(req.home, "fake-acp-script.json");
    await expect(prepare(req, COMPUTER, { bins: { ...BINS, node: planted } })).rejects.toSatisfy((e: unknown) => isCodedError(e, "bad_path"));
    const fromHome: AcpProfile = {
      ...COMPUTER,
      launch: (i) => ({ argv: [join(i.req.home, "fake-acp-script.json"), i.bins["test-acp"]!], env: {} }),
    };
    await expect(prepare(computerRequest(), fromHome)).rejects.toSatisfy((e: unknown) => isCodedError(e, "bad_path"));
  });

  it("refuses a host tool inside the agent's memory or the space's shared folder", async () => {
    for (const key of ["memoryDir", "knowledgeDir"] as const) {
      // node's own folder, outside every other folder of the run: only this field makes it writable.
      const dir = dirname(process.execPath);
      await expect(prepare({ ...computerRequest(), [key]: dir })).rejects.toSatisfy((e: unknown) => isCodedError(e, "bad_path"));
    }
    const { prepared } = await prepare(computerRequest());
    await prepared.cleanup();
  });

  it("refuses a launch that changes the engine's env: PATH with a build path in front, HOME replaced", async () => {
    const pathFirst: AcpProfile = { ...COMPUTER, launch: (i) => ({ argv: [i.bins["test-acp"]!], env: { PATH: `/build/bin:${i.req.env.PATH}` } }) };
    await expect(prepare(computerRequest(), pathFirst)).rejects.toSatisfy(
      (e: unknown) => isCodedError(e, "refused_run") && (e as Error).message.includes("PATH"),
    );
    const ownHome: AcpProfile = {
      ...COMPUTER,
      homes: (r) => ({ env: { HOME: join(r.runDir, "h") }, args: [], make: [], perRun: [join(r.runDir, "h")] }),
    };
    await expect(prepare(computerRequest(), ownHome)).rejects.toSatisfy(
      (e: unknown) => isCodedError(e, "refused_run") && (e as Error).message.includes("HOME"),
    );
    // Both are fine for a standard run.
    const { prepared } = await prepare(fakeAcpRequest({ profile: COMPUTER, turn: [], made }), pathFirst);
    await prepared.cleanup();
  });
});
