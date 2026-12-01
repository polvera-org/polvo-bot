// The folder check command (design section 9): not_run when there is nothing to run or the copy
// is busy, passed / failed with the commit and a redacted tail, the timeout, the process group,
// and the child environment without network (12.4, B3).
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFakeHarness, createFakeLauncher, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness } from "@polvo/kernel/testing";
import { getSession, updateWorkspace } from "@polvo/db";
import type { Workspace } from "@polvo/db";
import { createWorkspaces } from "@polvo/workspaces";

import {
  CHECK_TAIL_LINES,
  DEFAULT_CHECK_TIMEOUT_MS,
  DEFAULT_ENGINE_CONFIG,
  Spaces,
  childCheckEnv,
  createChecks,
  isSensitivePath,
} from "../../src/index.js";
import type { Checks, ChecksDeps } from "../../src/index.js";
import { owner, startEngine, until } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const SECRET = "chk-secret-9f8e7d6c5b4a";
const ENV = { PATH: process.env.PATH ?? "/usr/bin:/bin", POLVO_PORT_BASE: "20000" };

describe("childCheckEnv", () => {
  it("drops every proxy variable and keeps the rest", () => {
    const lead = {
      ...ENV,
      HTTPS_PROXY: "http://tok@127.0.0.1:4422",
      HTTP_PROXY: "http://tok@127.0.0.1:4422",
      https_proxy: "http://tok@127.0.0.1:4422",
      http_proxy: "http://tok@127.0.0.1:4422",
      NO_PROXY: "127.0.0.1",
      no_proxy: "127.0.0.1",
    };
    const child = childCheckEnv(lead);
    expect(child).toEqual(ENV);
    // The lead's own env is not touched.
    expect(lead.HTTPS_PROXY).toBeDefined();
  });

  it("times out after 20 minutes unless configured (the API parses POLVO_CHECK_TIMEOUT_MS)", () => {
    expect(DEFAULT_CHECK_TIMEOUT_MS).toBe(20 * 60_000);
  });
});

describe.skipIf(!reachable)("checks", () => {
  let db: TestDb;
  let t: TestEngine;
  let fake: FakeHarness;
  let deps: ChecksDeps;
  let checks: Checks;
  let active = false;
  let ws: Workspace;
  let sessionId: string;
  let checkout: string;

  const setCommand = (command: string | null, id = ws.id) =>
    updateWorkspace(t.space, id, { checkCommand: command });
  const run = (o: Partial<Parameters<Checks["run"]>[2]> = {}, c = checks, sid = sessionId) =>
    c.run(t.space, sid, { env: ENV, ...o });

  beforeAll(async () => {
    db = await openTestDb();
    fake = createFakeHarness();
    t = await startEngine({ space: await db.space(), harnesses: [fake], secrets: [SECRET] });
    deps = {
      spaces: new Spaces({ ...DEFAULT_ENGINE_CONFIG, dataDir: t.dataDir, isolation: "none" }),
      workspaces: createWorkspaces({
        dataDir: t.dataDir,
        allowLocalRemotes: true,
        isSensitivePath,
      }),
      redactor: t.redactor,
      log: t.log,
      isActive: () => active,
    };
    checks = createChecks(deps);

    // A chat with a copy: one run makes it.
    ws = await t.workspace();
    const agent = await t.agent({ name: "Checker", defaultWorkspaceId: ws.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    fake.script(fakeScripts.reply("ok"));
    const sent = await t.engine.threads.send(t.space, ref.threadId, {
      text: "hi",
      origin: owner(t.ownerId),
    });
    if (sent.kind !== "started") throw new Error("not started");
    await t.done(sent.runId);
    sessionId = ref.sessionId;
    const session = (await getSession(t.space, sessionId))!;
    checkout = session.checkoutPath!;
    expect(checkout).toBeTruthy();
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("is not_run when the folder has no check command", async () => {
    await setCommand(null);
    const out = await run();
    expect(out).toMatchObject({
      result: "not_run",
      sha: null,
      tail: "",
      detail: "This folder has no check command.",
    });
  });

  it("is not_run for a chat in Scratch and for a chat without a copy yet", async () => {
    const scratch = await t.agent({ name: "Scratcher" });
    const s = await t.engine.threads.open(t.space, scratch.id);
    expect((await run({}, checks, s.sessionId)).detail).toMatch(/Scratch/);

    const other = await t.workspace();
    await setCommand("true", other.id);
    const fresh = await t.agent({ name: "Fresh", defaultWorkspaceId: other.id });
    const f = await t.engine.threads.open(t.space, fresh.id);
    const out = await run({}, checks, f.sessionId);
    expect(out).toMatchObject({
      result: "not_run",
      detail: "This chat has no copy of its folder yet.",
    });
  });

  it("passes on exit 0 and records the tip it ran on, with the run's env", async () => {
    await setCommand('echo "port=$POLVO_PORT_BASE"; echo "home=${HOME:-unset}"');
    const session = (await getSession(t.space, sessionId))!;
    const rt = await deps.spaces.resolve(t.space);
    const status = await deps.workspaces.status({
      mirrorPath: deps.spaces.paths(rt).mirror(ws.id),
      checkoutPath: session.checkoutPath!,
      branch: session.branch!,
      baseSha: session.baseSha!,
      runAs: null,
    });
    const out = await run();
    expect(out.result).toBe("passed");
    expect(out.sha).toBe(status.tipSha);
    expect(out.sha).toMatch(/^[0-9a-f]{40}/);
    expect(out.dirty).toBe(false);
    expect(out.detail).toBe("Exit code 0.");
    // Exactly `o.env`: the slot variable arrives, the host's HOME does not.
    expect(out.tail).toBe("port=20000\nhome=unset");
    expect(out.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("fails with the exit code and the redacted tail of stdout and stderr", async () => {
    await setCommand(`echo "one"; echo "token ${SECRET}" 1>&2; exit 3`);
    const out = await run();
    expect(out.result).toBe("failed");
    expect(out.detail).toBe("Exit code 3.");
    expect(out.tail).toContain("one");
    expect(out.tail).toContain("token");
    expect(out.tail).not.toContain(SECRET);
  });

  it("redacts a long line whole before it cuts it", async () => {
    // The known secret starts 9 characters before the 4000-character cut of a line: cut first,
    // `chk-secre` would be kept, which no longer matches the whole value.
    await setCommand(`head -c 3990 /dev/zero | tr '\\0' x; echo " ${SECRET}"`);
    const out = await run();
    expect(out.tail.startsWith("xxx")).toBe(true);
    expect(out.tail).not.toContain(SECRET.slice(0, 8));
  });

  it("keeps the last 200 lines", async () => {
    await setCommand("seq 1 500");
    const out = await run();
    const lines = out.tail.split("\n");
    expect(lines).toHaveLength(CHECK_TAIL_LINES);
    expect(lines[0]).toBe("301");
    expect(lines.at(-1)).toBe("500");
  });

  it("reports unsaved changes in the copy", async () => {
    await setCommand("true");
    writeFileSync(path.join(checkout, "loose.txt"), "unsaved\n");
    const out = await run();
    expect(out).toMatchObject({ result: "passed", dirty: true });
  });

  it("times out, kills the group and says so", async () => {
    // The engine config's checkTimeoutMs (POLVO_CHECK_TIMEOUT_MS) sets the timeout.
    const quick = createChecks({
      ...deps,
      spaces: new Spaces({ ...DEFAULT_ENGINE_CONFIG, dataDir: t.dataDir, isolation: "none", checkTimeoutMs: 300 }),
    });
    await setCommand("echo started; sleep 30");
    const t0 = Date.now();
    const out = await run({}, quick);
    expect(out.result).toBe("failed");
    expect(out.detail).toBe("Timed out after 0.3 s.");
    expect(out.tail).toBe("started");
    expect(Date.now() - t0).toBeLessThan(5_000);
  });

  it("stops on the signal, and leaves nothing of the command running", async () => {
    // Stopped once the command is running, never on a timer (a loaded machine is slow to start it).
    const started = path.join(t.dataDir, "started");
    await setCommand(`sleep 30 & echo $! > ${started}; wait`);
    const ac = new AbortController();
    const pending = run({ signal: ac.signal });
    const pid = await until(() => {
      try {
        return Number(readFileSync(started, "utf8").trim());
      } catch {
        return 0;
      }
    }, "the command to start", 10_000);
    ac.abort();
    const out = await pending;
    expect(out).toMatchObject({ result: "failed", detail: "Stopped." });
    // The launcher's exec resolves once the whole group is gone.
    expect(() => process.kill(pid, 0)).toThrow();
  });

  it("starts the command through the launcher: as the space's run user, in the copy, with the run's network", async () => {
    const launcher = createFakeLauncher();
    const via = createChecks({ ...deps, launcher });
    await setCommand("echo via");
    const lead = { ...ENV, HTTPS_PROXY: "http://lead-token@127.0.0.1:4422" };
    expect(await run({ env: lead }, via)).toMatchObject({ result: "passed", tail: "via" });
    expect(await run({ env: childCheckEnv(lead) }, via)).toMatchObject({ result: "passed" });
    const [withProxy, without] = launcher.execs();
    expect(withProxy).toMatchObject({
      label: `check:${sessionId}`,
      argv: ["/bin/sh", "-c", "echo via"],
      env: lead,
      cwd: checkout,
      // Development: the space has no run user.
      as: { kind: "run", runAs: null },
      folders: [{ path: checkout, mode: "rw" }],
      network: { kind: "endpoints", endpoints: [{ port: 4422 }] },
      stderr: "merge",
      timeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
      killGraceMs: 5_000,
    });
    // A child's checks carry no proxy. In development that reads as an open network; with a run
    // user it is none (the firewall gives a pool uid the proxies and nothing else).
    expect(without!.network).toEqual({ kind: "open" });
  });

  it("does not start the command when the stop came first", async () => {
    await setCommand("sleep 30");
    const ac = new AbortController();
    ac.abort();
    const out = await run({ signal: ac.signal });
    expect(out.result).toBe("not_run");
  });

  it("leaves nothing running that the command started", async () => {
    const pidFile = path.join(t.dataDir, "bg.pid");
    await setCommand(`sleep 60 & echo $! > ${pidFile}; echo done`);
    const out = await run();
    expect(out.result).toBe("passed");
    const pid = Number(readFileSync(pidFile, "utf8").trim());
    expect(pid).toBeGreaterThan(0);
    const alive = () => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    await until(() => !alive(), "the background process to be gone", 5_000);
  });

  it("is not_run on a busy copy without a lease, and runs with one", async () => {
    await setCommand("echo ran");
    active = true;
    try {
      const busy = await run();
      expect(busy).toMatchObject({ result: "not_run", sha: null });
      expect(busy.detail).toMatch(/busy/);
      const leased = await run({ lease: () => undefined });
      expect(leased).toMatchObject({ result: "passed", tail: "ran" });
    } finally {
      active = false;
    }
  });

  it("runs a child's checks without network", async () => {
    await setCommand('echo "proxy=${HTTPS_PROXY:-none} ${http_proxy:-none} ${NO_PROXY:-none}"');
    const lead = {
      ...ENV,
      HTTPS_PROXY: "http://lead-token@127.0.0.1:4422",
      http_proxy: "http://lead-token@127.0.0.1:4422",
      NO_PROXY: "127.0.0.1",
    };
    const asLead = await run({ env: lead });
    expect(asLead.tail).toContain("lead-token");
    const asChild = await run({ env: childCheckEnv(lead) });
    expect(asChild.tail).toBe("proxy=none none none");
  });

  it("throws not_found for a chat that does not exist", async () => {
    await expect(run({}, checks, "00000000-0000-4000-8000-000000000000")).rejects.toMatchObject({
      code: "not_found",
    });
  });
});
