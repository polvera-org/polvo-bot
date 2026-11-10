import { describe, expect, it } from "vitest";

import { route } from "../src/mock/http";
import { RouteTable, compile } from "../src/mock/router";
import { createMockServer } from "../src/mock";

const noop = () => undefined;

describe("mock route table", () => {
  it("compiles params", () => {
    const c = compile(route("GET", "/sessions/:id/diff", noop));
    expect(c.keys).toEqual(["id"]);
    expect(c.regex.test("/sessions/abc/diff")).toBe(true);
    expect(c.regex.test("/sessions/abc/diff/")).toBe(true);
    expect(c.regex.test("/sessions/abc")).toBe(false);
  });

  it("matches method + path and decodes params", () => {
    const t = new RouteTable([route("GET", "/pages/:name", noop)]);
    const m = t.match("GET", "/pages/my%20page");
    expect(m).not.toBeNull();
    expect(m !== null && m !== "method_not_allowed" && m.params).toEqual({ name: "my page" });
  });

  it("prefers static segments over params regardless of order", () => {
    const byId = route("GET", "/automations/:id", noop);
    const types = route("GET", "/automations/node-types", noop);
    for (const order of [
      [byId, types],
      [types, byId],
    ]) {
      const m = new RouteTable(order).match("GET", "/automations/node-types");
      expect(m !== null && m !== "method_not_allowed" && m.route).toBe(types);
    }
  });

  it("tells unknown path from wrong method", () => {
    const t = new RouteTable([route("GET", "/agents", noop)]);
    expect(t.match("GET", "/nope")).toBeNull();
    expect(t.match("DELETE", "/agents")).toBe("method_not_allowed");
  });

  it("covers every v1 domain", () => {
    const list = createMockServer({ storage: null, latency: [0, 0], pace: 0 }).routes.list();
    for (const want of [
      "GET /me",
      "GET /setup",
      "POST /setup",
      "POST /auth/sign-in",
      "POST /auth/sign-out",
      "GET /threads",
      "GET /threads/:id",
      "GET /threads/:id/messages",
      "POST /threads/:id/messages",
      "POST /threads/:id/reset",
      "POST /threads/:id/read",
      "GET /budget",
      "GET /about",
      "GET /spaces",
      "GET /sessions",
      "POST /sessions",
      "GET /sessions/:id",
      "POST /sessions/:id/messages",
      "GET /runs/:id/events",
      "POST /runs/:id/approvals/:approvalId",
      "GET /agents",
      "GET /skills",
      "GET /team/edges",
      "GET /automations",
      "GET /pages",
      "GET /plugins",
      "GET /market",
      "GET /workspaces",
      "GET /credentials",
    ]) {
      expect(list).toContain(want);
    }
  });
});
