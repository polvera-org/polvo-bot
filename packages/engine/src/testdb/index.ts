// The run slots' test databases (design 10.1). Creating and resetting them drives `pg`, so it
// lives in @polvo/db (`createTestDatabases`) and is re-exported here; this file keeps what is
// engine business: starting them without making the API depend on them, and the run's env.
import type { Logger } from "@polvo/kernel";
import { LIVE_SERVER_MESSAGE } from "@polvo/db";
import type { TestDatabases } from "@polvo/db";

import type { EnvProvider } from "../runs/index.js";
import type { SecretRedactor } from "../redact/index.js";

export {
  IDENTITY_QUERIES,
  LIVE_SERVER_MESSAGE,
  createTestDatabases,
  sameServerAddress,
  serverIdentity,
  serverOf,
  testDbName,
} from "@polvo/db";
export type { TestDatabases, TestDatabasesDeps } from "@polvo/db";

/** Waits between attempts to start the test databases after a failure, the last one repeated. */
export const START_RETRY_MS = [1_000, 2_000, 5_000, 10_000, 30_000, 60_000] as const;

export interface TestDatabasesStarter {
  /** Why runs get no test database right now, or null once started. For the run's notice. */
  unavailable(): string | null;
  /** Stops retrying. Idempotent. */
  stop(): void;
}

/**
 * Starts the test databases without making the API depend on them. The first attempt is awaited:
 * a test server that is the live one throws (`LIVE_SERVER_MESSAGE`, never retried; that is a
 * setting to fix). Any other failure, such as the test server not answering yet (in the workspace
 * container it shares the API's network namespace and can only start after it), is logged and
 * retried in the background with backoff (`START_RETRY_MS`) until it starts or `stop` is called.
 * Until then runs get no test database and a `test_db_unavailable` notice (`testDatabaseEnv`).
 * `onReady` is called once, when a start succeeded.
 */
export async function startTestDatabases(
  dbs: Pick<TestDatabases, "start">,
  o: {
    log: Logger;
    redactor: SecretRedactor;
    onReady: () => void;
    delaysMs?: readonly number[];
    setTimer?: (fn: () => void, ms: number) => { unref?(): void };
    clearTimer?: (t: unknown) => void;
  },
): Promise<TestDatabasesStarter> {
  const delays = o.delaysMs ?? START_RETRY_MS;
  const setTimer = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = o.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout));
  let reason: string | null = "the test databases have not started yet";
  let stopped = false;
  let timer: unknown = null;
  let failures = 0;

  const ready = () => {
    reason = null;
    if (failures > 0)
      o.log.info({ attempts: failures + 1 }, "test databases: started after retrying");
    o.onReady();
  };
  const failed = (err: unknown) => {
    if (err instanceof Error && err.message === LIVE_SERVER_MESSAGE) throw err;
    const why = o.redactor.redactError(err);
    const wait = delays[Math.min(failures, delays.length - 1)]!;
    failures++;
    reason = `the test database server is not answering (${why}); polvo keeps trying`;
    const msg = `test databases unavailable: the API runs on without them (runs get no POLVO_TEST_DATABASE_URL) and tries again in ${wait / 1000} s`;
    if (failures === 1) o.log.error({ err: why }, msg);
    else o.log.warn({ err: why, attempt: failures }, msg);
    if (stopped) return;
    const t = setTimer(() => {
      timer = null;
      if (stopped) return;
      dbs.start().then(ready, (e: unknown) => {
        try {
          failed(e);
        } catch (live) {
          // The server answered and turned out to be the live one: say so, and stop trying.
          reason = LIVE_SERVER_MESSAGE;
          o.log.error({ err: o.redactor.redactError(live) }, "test databases: not started");
        }
      });
    }, wait);
    t.unref?.();
    timer = t;
  };

  try {
    await dbs.start();
    ready();
  } catch (err) {
    failed(err);
  }
  return {
    unavailable: () => reason,
    stop() {
      stopped = true;
      if (timer !== null) clearTimer(timer);
      timer = null;
    },
  };
}

/**
 * The env provider of design 10.1: `POLVO_TEST_DATABASE_URL` for the run's slot. When `prepare`
 * throws, the run's log gets a `test_db_unavailable` notice and the run starts without it.
 * `ready()` false (the engine has not started the test databases): nothing, with the same notice
 * when `unavailable()` says why (the start failed and is being retried, `startTestDatabases`).
 */
export function testDatabaseEnv(
  dbs: Pick<TestDatabases, "prepare">,
  redactor: SecretRedactor,
  ready: () => boolean = () => true,
  unavailable: () => string | null = () => null,
): EnvProvider {
  return async (ctx): Promise<Record<string, string>> => {
    if (!ready()) {
      const why = unavailable();
      if (why)
        ctx.log.append({
          type: "notice",
          code: "test_db_unavailable",
          message: `No test database for this run: ${why}`,
        });
      return {};
    }
    try {
      const { url } = await dbs.prepare(ctx.slot);
      return { POLVO_TEST_DATABASE_URL: url };
    } catch (err) {
      ctx.log.append({
        type: "notice",
        code: "test_db_unavailable",
        message: `No test database for this run: ${redactor.redactError(err)}`,
      });
      return {};
    }
  };
}
