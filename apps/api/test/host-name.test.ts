// The `Host` header checks the guard (DNS rebinding) and the HSTS hook read.
import { describe, expect, it } from "vitest";

import { hostNameOf, isAllowedHost } from "../src/http/host-name.js";

describe("isAllowedHost", () => {
  it("reads the host name of a Host header", () => {
    expect(hostNameOf("Example.ORG:8443")).toBe("example.org");
    expect(hostNameOf("[::1]:4420")).toBe("[::1]");
    expect(hostNameOf("example.org.")).toBe("example.org");
    expect(hostNameOf("a b")).toBeNull();
    expect(hostNameOf("[::1]x")).toBeNull();
    expect(hostNameOf(undefined)).toBeNull();
  });

  it("allows loopback literals and the listed names only", () => {
    for (const h of ["localhost:4410", "127.0.0.1", "127.0.0.2:1", "[::1]:4420"]) expect(isAllowedHost(h, []), h).toBe(true);
    expect(isAllowedHost("polvo.ts.net:8443", ["polvo.ts.net"])).toBe(true);
    expect(isAllowedHost("evil.example", ["polvo.ts.net"])).toBe(false);
    expect(isAllowedHost("polvo.ts.net.evil.example", ["polvo.ts.net"])).toBe(false);
    expect(isAllowedHost(undefined, ["polvo.ts.net"])).toBe(false);
  });
});
