// First-run setup under double submits (AUTH-1): exactly one owner, and setup closes for good.
// Started from the reviewer's probes (two simultaneous POST /api/setup, same or different email).
import { getBootstrap, setBootstrapOwner } from "@polvo/db";
import { countRows, deleteRows, insertRow } from "@polvo/db/testing";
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
    for (const table of ["space_members", "invitations", "spaces", "bootstrap", "user"]) await deleteRows(null, table);
  }
  beforeEach(reset);

  const needed = async (): Promise<boolean> =>
    (await w.call("GET", "/api/setup")).json<{ needed: boolean }>().needed;

  async function state() {
    return {
      users: await countRows(null, "user"),
      owned: (await countRows(null, "bootstrap")) - (await countRows(null, "bootstrap", { owner_user_id: null })),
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
    const usersAfter = await countRows(null, "user");
    return { codes, ...s, intruder: intruder.statusCode, usersAfter };
  }

  it("a claim being finished cannot be taken over by the same email", async () => {
    // The first submit holds a fresh claim; its sign-up has not finished.
    await insertRow(null, "bootstrap", { id: 1, user_email: "one@test.invalid", claimed_at: new Date() });
    const second = await w.call("POST", "/api/setup", { body: body("one@test.invalid", 2) });
    expect(second.statusCode).toBe(409);
    const claim = await getBootstrap();
    expect(claim).toMatchObject({ userEmail: "one@test.invalid", ownerUserId: null });
  });

  it("a claim older than two minutes may be taken over", async () => {
    await insertRow(null, "bootstrap", { id: 1, user_email: "gone@test.invalid", claimed_at: new Date(Date.now() - 3 * 60_000) });
    const res = await w.call("POST", "/api/setup", { body: body("one@test.invalid", 1) });
    expect(res.statusCode).toBe(201);
    expect(await state()).toMatchObject({ users: 1, owned: 1, needed: false });
  });

  it("an owner exists and the claim row is missing: setup is closed", async () => {
    const res = await w.call("POST", "/api/setup", { body: body("one@test.invalid", 1) });
    expect(res.statusCode).toBe(201);
    await deleteRows(null, "bootstrap");
    expect(await needed()).toBe(false);
    const again = await w.call("POST", "/api/setup", { body: body("intruder@test.invalid", 2) });
    expect(again.statusCode).toBe(409);
    expect((await state()).users).toBe(1);
  });

  it("recording the owner writes the claim row back when it is gone", async () => {
    const res = await w.call("POST", "/api/setup", { body: body("one@test.invalid", 1) });
    const userId = res.json<{ user: { id: string } }>().user.id;
    await deleteRows(null, "bootstrap");
    await setBootstrapOwner(userId);
    expect(await getBootstrap()).toMatchObject({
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
