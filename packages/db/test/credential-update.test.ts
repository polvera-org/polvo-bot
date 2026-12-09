// `updateSealedCredential` plans on the row its transaction holds (#406): an update that starts
// while another transaction is writing the row waits for it, then builds on what it wrote.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { updateSealedCredential } from "../src/index.js";
import { createCredential, getCredential, updateCredential } from "../src/repos/credentials.js";
import type { TenantContext, TestSpaces } from "./helpers.js";
import {
  landlordQ,
  openTestDb,
  postgresReachable,
  SKIP_MESSAGE,
  SQLITE,
  withSpaceDb,
  withSpaceTx,
} from "./helpers.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const EMPTY = Buffer.alloc(0);

// SQLite needs no row lock: a transaction holds the whole file from BEGIN IMMEDIATE to COMMIT.
describe.skipIf(!reachable || SQLITE)("updateSealedCredential on Postgres", () => {
  let t: TestSpaces;
  let ctx: TenantContext;
  const space = () => ({ id: ctx.spaceId, schemaName: ctx.schemaName });

  beforeAll(async () => {
    t = await openTestDb();
    ctx = (await t.space("cred-update")).ctx;
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  /** True once a backend of this database waits on a lock to read a credential row. */
  const waitingOnCredential = async () =>
    (
      await landlordQ<{ n: string }>(
        `SELECT count(*) AS n FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%FROM credentials%'`,
      )
    ).rows[0]!.n !== "0";

  it("waits for a transaction writing the row, then plans on its write", async () => {
    const made = await withSpaceDb(ctx, (db) =>
      createCredential(db, {
        label: "Raced",
        type: "api_key",
        config: { kept: true },
        ciphertext: EMPTY,
        iv: EMPTY,
        authTag: EMPTY,
      }),
    );
    let seen: unknown;
    let second: Promise<unknown> | undefined;
    await withSpaceTx(ctx, async (db) => {
      // The first writer: its change is not committed until this callback returns.
      await updateCredential(db, made.id, { config: { kept: true, a: true } });
      second = updateSealedCredential(space(), made.id, (current) => {
        seen = current.config;
        return { patch: { config: { ...(current.config as Record<string, unknown>), b: true } } };
      });
      // Either the second update read the row already (it did not wait), or it waits on the lock.
      await vi.waitFor(
        async () => {
          if (seen === undefined && !(await waitingOnCredential())) throw new Error("not yet");
        },
        { timeout: 10_000, interval: 20 },
      );
    });
    await second;
    expect(seen).toEqual({ kept: true, a: true });
    expect((await withSpaceDb(ctx, (db) => getCredential(db, made.id)))!.config).toEqual({
      kept: true,
      a: true,
      b: true,
    });
  });
});
