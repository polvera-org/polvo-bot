// First-run setup under double submits (AUTH-1): exactly one owner, and setup closes for good.
// Started from the reviewer's probes (two simultaneous POST /api/setup, same or different email).
import { getBootstrap, setBootstrapOwner, withLandlordDb } from "@polvo/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const body = (email: string, n: number) => ({
  name: `Owner ${n}`,
  email,
  password: "correct horse battery",
  spaceName: `Space ${n}`,
});

describe.skipIf(!reachable)("setup under double submits", () => {
  let w: World;
  beforeAll(async () => {
    // Many setups from one address on purpose: the sign-in and setup limiter is off here.
    w = await startWorld({ env: { POLVO_AUTH_RATE_LIMIT: "0" } });
  });
  afterAll(async () => {
    await w?.close();
  });

  /** Back to a fresh install: no accounts, no spaces, no claim. */
  async function reset(): Promise<void> {
    await w.deps.pool.query(
      'delete from space_members; delete from invitations; delete from spaces; delete from bootstrap; delete from "user"',
    );
  }
  beforeEach(reset);

  const count = async (sql: string): Promise<number> =>
    Number((await w.deps.pool.query<{ n: number }>(sql)).rows[0]!.n);
  const needed = async (): Promise<boolean> =>
    (await w.call("GET", "/api/setup")).json<{ needed: boolean }>().needed;

  async function state() {
    return {
      users: await count('select count(*)::int as n from "user"'),
      owned: await count("select count(*)::int as n from bootstrap where owner_user_id is not null"),
      needed: await needed(),
    };
  }

  async function race(emails: [string, string]) {
    const [a, b] = await Promise.all([
      w.call("POST", "/api/setup", { body: body(emails[0], 1) }),
      w.call("POST", "/api/setup", { body: body(emails[1], 2) }),
    ]);
    const codes = [a.statusCode, b.statusCode].sort();
    const s = await state();
    // Then a third person tries.
    const intruder = await w.call("POST", "/api/setup", { body: body("intruder@test.invalid", 3) });
    const usersAfter = await count('select count(*)::int as n from "user"');
    return { codes, ...s, intruder: intruder.statusCode, usersAfter };
  }

  it("a claim being finished cannot be taken over by the same email", async () => {
    // The first submit holds a fresh claim; its sign-up has not finished.
    await w.deps.pool.query("insert into bootstrap (id, user_email) values (1, 'one@test.invalid')");
    const second = await w.call("POST", "/api/setup", { body: body("one@test.invalid", 2) });
    expect(second.statusCode).toBe(409);
    const claim = await withLandlordDb((db) => getBootstrap(db));
    expect(claim).toMatchObject({ userEmail: "one@test.invalid", ownerUserId: null });
  });

  it("a claim older than two minutes may be taken over", async () => {
    await w.deps.pool.query(
      "insert into bootstrap (id, user_email, claimed_at) values (1, 'gone@test.invalid', now() - interval '3 minutes')",
    );
    const res = await w.call("POST", "/api/setup", { body: body("one@test.invalid", 1) });
    expect(res.statusCode).toBe(201);
    expect(await state()).toMatchObject({ users: 1, owned: 1, needed: false });
  });

  it("an owner exists and the claim row is missing: setup is closed", async () => {
    const res = await w.call("POST", "/api/setup", { body: body("one@test.invalid", 1) });
    expect(res.statusCode).toBe(201);
    await w.deps.pool.query("delete from bootstrap");
    expect(await needed()).toBe(false);
    const again = await w.call("POST", "/api/setup", { body: body("intruder@test.invalid", 2) });
    expect(again.statusCode).toBe(409);
    expect((await state()).users).toBe(1);
  });

  it("recording the owner writes the claim row back when it is gone", async () => {
    const res = await w.call("POST", "/api/setup", { body: body("one@test.invalid", 1) });
    const userId = res.json<{ user: { id: string } }>().user.id;
    await w.deps.pool.query("delete from bootstrap");
    await withLandlordDb((db) => setBootstrapOwner(db, userId));
    expect(await withLandlordDb((db) => getBootstrap(db))).toMatchObject({
      ownerUserId: userId,
      userEmail: "one@test.invalid",
    });
  });

  it("same email submitted twice at once, many rounds: one owner, setup closed", async () => {
    for (let i = 0; i < 25; i++) {
      await reset();
      const r = await race(["one@test.invalid", "one@test.invalid"]);
      expect(r, `round ${i}`).toMatchObject({ users: 1, owned: 1, needed: false, intruder: 409, usersAfter: 1 });
      expect(r.codes, `round ${i}`).toContain(201);
    }
  }, 300_000);

  it("two different emails at once, many rounds: one owner, setup closed", async () => {
    for (let i = 0; i < 15; i++) {
      await reset();
      const r = await race(["one@test.invalid", "two@test.invalid"]);
      expect(r, `round ${i}`).toMatchObject({ users: 1, owned: 1, needed: false, intruder: 409, usersAfter: 1 });
      expect(r.codes, `round ${i}`).toEqual([201, 409]);
    }
  }, 300_000);
});
