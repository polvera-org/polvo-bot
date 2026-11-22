import { describe, expect, it } from "vitest";

import { connectionDto, learnFromForbidden, TOKEN_PAGE_URL } from "../src/connection.js";

describe("connection: the permissions of design 4.5", () => {
  const now = new Date("2026-11-10T12:00:00Z");
  const facts = (scopes: Parameters<typeof connectionDto>[0]["scopes"]) => ({
    status: "ok" as const,
    login: "polvo-bot",
    userId: 42,
    avatarUrl: null,
    tokenKind: "fine_grained" as const,
    expiresAt: null,
    scopes,
    checkedAt: now,
  });

  it("prefills Commit statuses and Actions as read on GitHub's token page", () => {
    const q = new URL(TOKEN_PAGE_URL).searchParams;
    expect(q.get("statuses")).toBe("read");
    expect(q.get("actions")).toBe("read");
    expect(q.get("workflows")).toBeNull();
    expect(q.get("administration")).toBeNull();
  });

  it("learns statuses, actions and issues from a 403", () => {
    expect(learnFromForbidden("statuses=read")).toEqual([{ permission: "statuses", access: "none" }]);
    expect(learnFromForbidden("actions=read")).toEqual([{ permission: "actions", access: "none" }]);
    expect(learnFromForbidden("issues=write")).toEqual([{ permission: "issues", access: "read" }]);
  });

  it("names a missing wanted permission, but the token still works", () => {
    const dto = connectionDto(facts([{ permission: "statuses", access: "none" }]), {
      now,
      needs: [],
      devMode: false,
    });
    expect(dto.status).toBe("ok");
    expect(dto.missing).toEqual([]);
    expect(dto.message).toContain("It can't read Commit statuses, so polvo can't read CI results.");
    expect(dto.fix).toBe("On GitHub, give the token Commit statuses: Read, then check again.");
  });

  it("says nothing about unprobed permissions", () => {
    const dto = connectionDto(facts([]), { now, needs: [], devMode: false });
    expect(dto.message).not.toMatch(/can't read/);
    expect(dto.fix).toBeUndefined();
  });

  it("names a missing required permission in GitHub's words", () => {
    const dto = connectionDto(facts([{ permission: "issues", access: "read" }]), {
      now,
      needs: [{ permission: "issues", access: "write" }],
      devMode: false,
    });
    expect(dto.status).toBe("insufficient_scopes");
    expect(dto.message).toContain("The token lacks Issues: Read and write.");
    expect(dto.fix).toBe("On GitHub, give the token Issues: Read and write, then check again.");
  });
});
