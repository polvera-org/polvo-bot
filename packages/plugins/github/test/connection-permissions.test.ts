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

  it("prefills the organization's Projects as read and write, for agents that keep a board", () => {
    const q = new URL(TOKEN_PAGE_URL).searchParams;
    // GitHub's name for Organization permissions › Projects. A user-owned board is out of reach
    // of a fine-grained token (docs/github.md).
    expect(q.get("organization_projects")).toBe("write");
    expect(q.get("organization_administration")).toBeNull();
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
    // No Actions read at all: only the read is asked for (see the review loop's needs below).
    const none = connectionDto(facts([{ permission: "actions", access: "none" }]), { now, needs: [], devMode: false });
    expect(none.message).not.toContain("re-run");
    expect(none.fix).not.toContain("Optional");
  });

  it("flags a known missing Actions read as what the review loop waits for; the token still works", () => {
    const dto = connectionDto(facts(learnFromForbidden("actions=read")), { now, needs: [], devMode: false });
    expect(dto.status).toBe("ok");
    expect(dto.missing).toEqual([]);
    expect(dto.loopMissing).toEqual([{ permission: "actions", access: "read" }]);
    expect(dto.message).toBe("Connected as polvo-bot. The token never expires.");
    expect(dto.fix).toBe("On GitHub, give the token Actions: Read, then check again.");
    // With Commit statuses missing too: one fix names both, and statuses keep the wanted wording.
    const both = connectionDto(facts([...learnFromForbidden("actions=read"), ...learnFromForbidden("statuses=read")]), { now, needs: [], devMode: false });
    expect(both.status).toBe("ok");
    expect(both.loopMissing).toEqual([{ permission: "actions", access: "read" }]);
    expect(both.message).toContain("It can't read Commit statuses, so polvo can't read CI results.");
    expect(both.fix).toBe("On GitHub, give the token Actions: Read, Commit statuses: Read, then check again.");
    // A token that expires soon still works, and the loop still waits.
    const soon = connectionDto({ ...facts(learnFromForbidden("actions=read")), expiresAt: new Date("2026-11-12T12:00:00Z") }, { now, needs: [], devMode: false });
    expect(soon).toMatchObject({ status: "expiring", loopMissing: [{ permission: "actions", access: "read" }] });
  });

  it("does not flag Actions read when it is there, or was never probed", () => {
    const of = (scopes: Parameters<typeof facts>[0]) => connectionDto(facts(scopes), { now, needs: [], devMode: false });
    expect(of([]).loopMissing).toEqual([]);
    expect(of([{ permission: "actions", access: "unknown" }]).loopMissing).toEqual([]);
    expect(of([{ permission: "actions", access: "read" }]).loopMissing).toEqual([]);
    expect(of([{ permission: "actions", access: "write" }]).loopMissing).toEqual([]);
    // Statuses missing only: wanted, as before, and nothing blocks the loop.
    expect(of([{ permission: "statuses", access: "none" }]).loopMissing).toEqual([]);
    // A token GitHub refuses says nothing about the loop.
    expect(connectionDto({ ...facts(learnFromForbidden("actions=read")), status: "invalid" }, { now, needs: [], devMode: false }).loopMissing).toEqual([]);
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
    expect(dto.loopMissing).toEqual([]);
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
