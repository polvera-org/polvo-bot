// S-04 on the pages listener: a rebinding page sends its own name as Host and is refused.
import { request } from "node:http";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createPagesServer, hostNameOf, isAllowedHost, type PagesServer } from "../src/index.js";
import { createTestPages, type TestPages } from "../src/testing.js";
import { loopbackReachable } from "../../../vitest.shared.js";

const LOOPBACK = await loopbackReachable();

function statusFor(port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path: "/s/site/", method: "GET", headers: { host } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end();
  });
}

describe("isAllowedHost", () => {
  it("reads the host name of a Host header", () => {
    expect(hostNameOf("Example.ORG:8443")).toBe("example.org");
    expect(hostNameOf("[::1]:4430")).toBe("[::1]");
    expect(hostNameOf("example.org.")).toBe("example.org");
    expect(hostNameOf("a b")).toBeNull();
    expect(hostNameOf("[::1]x")).toBeNull();
    expect(hostNameOf(undefined)).toBeNull();
  });

  it("allows loopback literals and the listed names only", () => {
    for (const h of ["localhost:4410", "127.0.0.1", "127.0.0.2:1", "[::1]:4430"]) expect(isAllowedHost(h, []), h).toBe(true);
    expect(isAllowedHost("polvo.ts.net:8443", ["polvo.ts.net"])).toBe(true);
    expect(isAllowedHost("evil.example", ["polvo.ts.net"])).toBe(false);
    expect(isAllowedHost("polvo.ts.net.evil.example", ["polvo.ts.net"])).toBe(false);
    expect(isAllowedHost(undefined, ["polvo.ts.net"])).toBe(false);
  });
});

describe.skipIf(!LOOPBACK)("the pages listener", () => {
  let pages: TestPages;
  let server: PagesServer;
  let port: number;
  beforeAll(async () => {
    pages = await createTestPages({});
    server = createPagesServer({
      service: pages.service,
      verifySession: () => Promise.resolve(false),
      appUrl: "https://polvo.tail1.ts.net",
    });
    port = await server.listen(0);
  });
  afterAll(async () => {
    await server?.close();
    await pages?.cleanup();
  });

  it("refuses a foreign Host with 421 and answers its own", async () => {
    expect(await statusFor(port, "rebind.attacker.example")).toBe(421);
    expect(await statusFor(port, `127.0.0.1:${port}`)).not.toBe(421);
    expect(await statusFor(port, "polvo.tail1.ts.net:8443")).not.toBe(421);
  });
});
