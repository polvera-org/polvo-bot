import { describe, expect, it } from "vitest";

import { connectionDto, learnFromForbidden, mayRerunCi, TOKEN_PAGE_URL } from "../src/connection.js";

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

  it("prefills Commit statuses as read and Actions as write on GitHub's token page", () => {
    const q = new URL(TOKEN_PAGE_URL).searchParams;
    expect(q.get("statuses")).toBe("read");
    expect(q.get("actions")).toBe("write"); // optional: one CI re-run per head (github-loop §3.2)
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

  it("names a missing Actions write as optional, and the token still works", () => {
    const dto = connectionDto(facts([{ permission: "actions", access: "read" }]), { now, needs: [], devMode: false });
    expect(dto.status).toBe("ok");
    expect(dto.missing).toEqual([]);
    expect(dto.message).toContain("It can't re-run a failed CI job, so polvo takes a red CI as real at once.");
    expect(dto.fix).toBe("Optional: on GitHub, give the token Actions: Read and write to let polvo re-run a failed CI job once.");
    // No Actions read at all: only the read is named.
    const none = connectionDto(facts([{ permission: "actions", access: "none" }]), { now, needs: [], devMode: false });
    expect(none.message).toContain("It can't read Actions");
    expect(none.message).not.toContain("re-run");
  });

  it("re-runs CI unless a 403 taught that the token lacks Actions write", () => {
    expect(mayRerunCi([])).toBe(true);
    expect(mayRerunCi([{ permission: "actions", access: "unknown" }])).toBe(true);
    expect(mayRerunCi([{ permission: "actions", access: "write" }])).toBe(true);
    expect(mayRerunCi(learnFromForbidden("actions=write"))).toBe(false);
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
