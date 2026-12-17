// `GET /api/space/trusted-hosts` (#761): the `POLVO_EGRESS_TRUSTED_HOSTS` entries this process
// holds, for the read-only list in Settings › Security. The space owner only: the list names hosts
// on the owner's own network. A member is refused, even one who owns the install.
import { addMember } from "@polvo/db";
import { trustedHostsSchema } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("GET /api/space/trusted-hosts", () => {
  let w: World;
  let cookie: string;
  let space: string;
  let userId: string;
  beforeAll(async () => {
    w = await startWorld({
      env: { POLVO_EGRESS_TRUSTED_HOSTS: "10.0.0.5:22, [fd7a:115c:a1e0::1]:2222 100.101.102.103:22 127.0.0.1:22" },
    });
    ({ cookie, spaceId: space, userId } = await w.setup());
  });
  afterAll(async () => {
    await w?.close();
  });

  it("needs a session", async () => {
    expect((await w.call("GET", "/api/space/trusted-hosts", { space })).statusCode).toBe(401);
  });

  it("shows the space owner the configured entries, in order, without the ignored ones", async () => {
    const res = await w.call("GET", "/api/space/trusted-hosts", { cookie, space });
    expect(res.statusCode).toBe(200);
    expect(trustedHostsSchema.parse(res.json())).toEqual({
      items: [
        { host: "10.0.0.5", port: 22 },
        { host: "fd7a:115c:a1e0::1", port: 2222 },
        { host: "100.101.102.103", port: 22 },
      ],
    });
  });

  it("refuses a member who is not the space's owner, even the install's owner", async () => {
    await addMember({ spaceId: space, userId, role: "member" });
    try {
      const res = await w.call("GET", "/api/space/trusted-hosts", { cookie, space });
      expect(res.statusCode).toBe(403);
      expect(res.json<{ error: { code: string } }>().error.code).toBe("forbidden");
    } finally {
      await addMember({ spaceId: space, userId, role: "owner" });
    }
  });
});

describe.skipIf(!reachable)("GET /api/space/trusted-hosts, setting unset", () => {
  let w: World;
  afterAll(async () => {
    await w?.close();
  });

  it("answers an empty list", async () => {
    w = await startWorld();
    const { cookie, spaceId } = await w.setup();
    const res = await w.call("GET", "/api/space/trusted-hosts", { cookie, space: spaceId });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ items: [] });
  });
});
