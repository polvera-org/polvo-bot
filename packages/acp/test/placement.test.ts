// `placement: "host"`: the agent starts through the launcher bound for everything but harness
// runs, so a sandbox launcher bound for runs never sees it; any other profile still goes through
// the run launcher. And `sessionDirs`: more folders for the session, none of them twice.
import { afterAll, describe, expect, it } from "vitest";

import type { RunRequest } from "@polvo/kernel";
import { bindLauncher, bindRunLauncher } from "@polvo/kernel/harness";
import { collectRun, createFakeLauncher, removeRunDirs } from "@polvo/kernel/testing";

import { createAcpHarness, type AcpProfile } from "../src/index.js";
import { FAKE_ACP_TURNS, fakeAcpRecord, fakeAcpRequest } from "../src/testing.js";
import { TEST_PROFILE, testOptions } from "./support.js";

const made: RunRequest[] = [];
afterAll(() => made.forEach(removeRunDirs));

const HOST_PROFILE: AcpProfile = { ...TEST_PROFILE, placement: "host" };

async function runWith(profile: AcpProfile, request: Partial<RunRequest> = {}) {
  const runs = createFakeLauncher();
  const rest = createFakeLauncher();
  const unbindRuns = bindRunLauncher(runs);
  const unbindRest = bindLauncher(rest);
  try {
    const req = fakeAcpRequest({ profile, turn: FAKE_ACP_TURNS.reply, made, request });
    const { events } = await collectRun(await createAcpHarness(profile, testOptions()).start(req));
    return { runs, rest, req, events };
  } finally {
    unbindRest();
    unbindRuns();
  }
}

describe("placement", () => {
  it("host: the agent starts through the launcher bound for the host, not the one bound for runs", async () => {
    const { runs, rest, req, events } = await runWith(HOST_PROFILE);
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
    expect(runs.spawns()).toEqual([]);
    expect(rest.spawns()).toHaveLength(1);
    // The same spec as any run: a run identity, the run's folders declared, its label.
    const [spec] = rest.spawns();
    expect(spec!.as.kind).toBe("run");
    expect(spec!.label).toBe(`run:${req.runId}`);
    expect(spec!.folders!.map((f) => f.path)).toContain(req.workdir);
  });

  it("absent: the agent starts through the launcher bound for runs", async () => {
    const { runs, rest, events } = await runWith(TEST_PROFILE);
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
    expect(runs.spawns()).toHaveLength(1);
    expect(rest.spawns()).toEqual([]);
  });
});

describe("sessionDirs", () => {
  it("are added after the extra folders, each once", async () => {
    const profile: AcpProfile = { ...TEST_PROFILE, sessionDirs: () => ["/tmp/memory", "/tmp/other", "/tmp/mirror"] };
    const { req } = await runWith(profile, { extraDirs: ["/tmp/other"] });
    const opened = fakeAcpRecord(req).find((m) => m.method === "session/new")!.params as Record<string, unknown>;
    expect(opened.additionalDirectories).toEqual(["/tmp/other", "/tmp/memory", "/tmp/mirror"]);
  });
});
