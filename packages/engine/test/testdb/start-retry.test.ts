// Starting the test databases without making the API depend on them (W6, found by W5): a test
// server that does not answer leaves the engine running and is retried with backoff; one that is
// the live server still refuses the start. Timers and the server are injected: no Postgres needed.
import { describe, expect, it } from "vitest";
import { LIVE_SERVER_MESSAGE } from "@polvo/db";

import { createSecretRedactor } from "../../src/index.js";
import { START_RETRY_MS, startTestDatabases, testDatabaseEnv } from "../../src/testdb/index.js";

interface Logged {
  level: string;
  obj: Record<string, unknown>;
  msg: string;
}

function recorder() {
  const logs: Logged[] = [];
  const at =
    (level: string) =>
    (obj: Record<string, unknown>, msg = "") =>
      void logs.push({ level, obj, msg });
  const log = {
    debug: at("debug"),
    info: at("info"),
    warn: at("warn"),
    error: at("error"),
    child: () => log,
  };
  return { log, logs };
}

/** Timers that run only when the test says so. */
function manualTimers() {
  const pending: { fn: () => void; ms: number; cleared: boolean }[] = [];
  return {
    pending,
    setTimer: (fn: () => void, ms: number) => {
      const t = { fn, ms, cleared: false, unref() {} };
      pending.push(t);
      return t;
    },
    clearTimer: (t: unknown) => {
      (t as { cleared: boolean }).cleared = true;
    },
    /** Runs the oldest timer still waiting and lets its promise chain settle. */
    async fire() {
      const t = pending.find((p) => !p.cleared && p.fn);
      if (!t) throw new Error("no timer waiting");
      t.cleared = true;
      t.fn();
      for (let i = 0; i < 5; i++) await Promise.resolve();
    },
  };
}

/** A start that fails `n` times with ECONNREFUSED, then succeeds. */
function flaky(
  n: number,
  err: () => Error = () =>
    Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5442"), { code: "ECONNREFUSED" }),
) {
  let calls = 0;
  return {
    calls: () => calls,
    start: () => {
      calls++;
      return calls <= n ? Promise.reject(err()) : Promise.resolve();
    },
  };
}

const redactor = createSecretRedactor();

describe("startTestDatabases", () => {
  it("is ready at once when the test server answers", async () => {
    const { log, logs } = recorder();
    let ready = 0;
    const s = await startTestDatabases(flaky(0), { log, redactor, onReady: () => ready++ });
    expect(ready).toBe(1);
    expect(s.unavailable()).toBeNull();
    expect(logs.filter((l) => l.level === "error")).toEqual([]);
  });

  it("keeps the engine up when the test server does not answer, and retries with backoff until it does", async () => {
    const { log, logs } = recorder();
    const timers = manualTimers();
    const server = flaky(3);
    let ready = 0;
    const s = await startTestDatabases(server, {
      log,
      redactor,
      onReady: () => ready++,
      ...timers,
    });

    // The first failure: resolved (the engine starts), said loudly, retried after the first wait.
    expect(ready).toBe(0);
    expect(s.unavailable()).toMatch(/not answering \(.*ECONNREFUSED.*\); polvo keeps trying/);
    expect(logs[0]).toMatchObject({
      level: "error",
      msg: expect.stringMatching(/runs get no POLVO_TEST_DATABASE_URL\) and tries again in 1 s/),
    });
    expect(timers.pending.map((t) => t.ms)).toEqual([START_RETRY_MS[0]]);

    await timers.fire();
    await timers.fire();
    expect(timers.pending.map((t) => t.ms)).toEqual([1_000, 2_000, 5_000]);
    expect(logs.filter((l) => l.level === "warn")).toHaveLength(2);
    expect(ready).toBe(0);

    await timers.fire();
    expect(server.calls()).toBe(4);
    expect(ready).toBe(1);
    expect(s.unavailable()).toBeNull();
    expect(logs.at(-1)).toMatchObject({ level: "info", obj: { attempts: 4 } });
    // Nothing more is scheduled.
    expect(timers.pending.filter((t) => !t.cleared)).toEqual([]);
  });

  it("waits at most the last step between attempts", async () => {
    const { log } = recorder();
    const timers = manualTimers();
    await startTestDatabases(flaky(20), { log, redactor, onReady: () => undefined, ...timers });
    for (let i = 0; i < 9; i++) await timers.fire();
    expect(timers.pending.at(-1)!.ms).toBe(START_RETRY_MS.at(-1));
  });

  it("still refuses to start when the test server is the live one", async () => {
    const { log } = recorder();
    const timers = manualTimers();
    await expect(
      startTestDatabases(
        flaky(1, () => new Error(LIVE_SERVER_MESSAGE)),
        { log, redactor, onReady: () => undefined, ...timers },
      ),
    ).rejects.toThrow(LIVE_SERVER_MESSAGE);
    expect(timers.pending).toEqual([]);
  });

  it("stops retrying once the live server is found on a later attempt", async () => {
    const { log, logs } = recorder();
    const timers = manualTimers();
    let calls = 0;
    const server = {
      start: () =>
        Promise.reject(
          calls++ === 0 ? new Error("connect ECONNREFUSED") : new Error(LIVE_SERVER_MESSAGE),
        ),
    };
    const s = await startTestDatabases(server, {
      log,
      redactor,
      onReady: () => undefined,
      ...timers,
    });
    await timers.fire();
    expect(s.unavailable()).toBe(LIVE_SERVER_MESSAGE);
    expect(timers.pending.filter((t) => !t.cleared)).toEqual([]);
    expect(logs.at(-1)).toMatchObject({ level: "error", msg: "test databases: not started" });
  });

  it("stops retrying when stopped (engine shutdown)", async () => {
    const { log } = recorder();
    const timers = manualTimers();
    const server = flaky(5);
    const s = await startTestDatabases(server, {
      log,
      redactor,
      onReady: () => undefined,
      ...timers,
    });
    s.stop();
    expect(timers.pending.every((t) => t.cleared)).toBe(true);
    expect(server.calls()).toBe(1);
  });

  it("keeps the admin password out of the log and the notice", async () => {
    const { log, logs } = recorder();
    const timers = manualTimers();
    const r = createSecretRedactor();
    r.setSource("test", ["hunter2-admin"]);
    const s = await startTestDatabases(
      flaky(1, () => new Error("password hunter2-admin rejected")),
      { log, redactor: r, onReady: () => undefined, ...timers },
    );
    expect(JSON.stringify(logs)).not.toContain("hunter2-admin");
    expect(s.unavailable()).not.toContain("hunter2-admin");
  });
});

describe("testDatabaseEnv while the test databases are not started", () => {
  const ctx = () => {
    const appended: unknown[] = [];
    return {
      appended,
      ctx: { slot: 0, log: { append: (e: unknown) => void appended.push(e) } } as never,
    };
  };

  it("gives no address and says why in the run's log", async () => {
    const { appended, ctx: c } = ctx();
    const provider = testDatabaseEnv(
      { prepare: () => Promise.reject(new Error("not called")) },
      redactor,
      () => false,
      () => "the test database server is not answering",
    );
    expect(await provider(c)).toEqual({});
    expect(appended).toEqual([
      {
        type: "notice",
        code: "test_db_unavailable",
        message: "No test database for this run: the test database server is not answering",
      },
    ]);
  });

  it("gives nothing and says nothing when there is no reason (not configured, not started yet)", async () => {
    const { appended, ctx: c } = ctx();
    const provider = testDatabaseEnv(
      { prepare: () => Promise.reject(new Error("not called")) },
      redactor,
      () => false,
    );
    expect(await provider(c)).toEqual({});
    expect(appended).toEqual([]);
  });
});
