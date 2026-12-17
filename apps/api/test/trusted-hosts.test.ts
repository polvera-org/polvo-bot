// `GET /api/instance/trusted-hosts` (#761): the `POLVO_EGRESS_TRUSTED_HOSTS` entries this process
// holds, for the read-only list in Settings › Security. Owner only, like the walls' self-test:
// the list names hosts on the owner's own network.
import { getBootstrap } from "@polvo/db";
import { updateRows } from "@polvo/db/testing";
import { trustedHostsSchema } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("GET /api/instance/trusted-hosts", () => {
  let w: World;
  let cookie: string;
  beforeAll(async () => {
    w = await startWorld({
      env: { POLVO_EGRESS_TRUSTED_HOSTS: "10.0.0.5:22, [fd7a:115c:a1e0::1]:2222 build.lan:22 127.0.0.1:22" },
    });
    cookie = (await w.setup()).cookie;
  });
  afterAll(async () => {
    await w?.close();
  });

  it("needs a session", async () => {
    expect((await w.call("GET", "/api/instance/trusted-hosts")).statusCode).toBe(401);
  });

  it("shows the owner the configured entries, in order, without the ignored ones", async () => {
    const res = await w.call("GET", "/api/instance/trusted-hosts", { cookie });
    expect(res.statusCode).toBe(200);
    expect(trustedHostsSchema.parse(res.json())).toEqual({
      items: [
        { host: "10.0.0.5", port: 22 },
        { host: "fd7a:115c:a1e0::1", port: 2222 },
        { host: "build.lan", port: 22 },
      ],
    });
  });

  it("refuses a signed-in user who is not the owner", async () => {
    const owner = (await getBootstrap())!.ownerUserId!;
    await updateRows(null, "bootstrap", { id: 1 }, { owner_user_id: null });
    try {
      const res = await w.call("GET", "/api/instance/trusted-hosts", { cookie });
      expect(res.statusCode).toBe(403);
      expect(res.json<{ error: { code: string } }>().error.code).toBe("forbidden");
    } finally {
      await updateRows(null, "bootstrap", { id: 1 }, { owner_user_id: owner });
    }
  });
});

describe.skipIf(!reachable)("GET /api/instance/trusted-hosts, setting unset", () => {
  let w: World;
  afterAll(async () => {
    await w?.close();
  });

  it("answers an empty list", async () => {
    w = await startWorld();
    const { cookie } = await w.setup();
    const res = await w.call("GET", "/api/instance/trusted-hosts", { cookie });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ items: [] });
  });
});
