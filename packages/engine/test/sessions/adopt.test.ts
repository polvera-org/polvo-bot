// Adopt before a host read (agent-computer design 8.2): only a leased call during a computer run
// adopts; a refusal of adopt is an EngineError the host action stops on, never a silent fold.
import { describe, expect, it } from "vitest";
import { WorkspaceError } from "@polvo/workspaces";
import type { AdoptResult, CheckoutRef, Release } from "@polvo/workspaces";

import {
  ADOPT_REFUSAL,
  EngineError,
  adoptBeforeRead,
  adoptRefusalOf,
  neverComputerRun,
} from "../../src/index.js";

const REF = {
  mirrorPath: "/m",
  checkoutPath: "/c",
  branch: "agent/x",
  slug: "x",
} as unknown as CheckoutRef;
const LEASE = (() => {}) as unknown as Release;
const DONE: AdoptResult = { adopted: true, commits: 2, rewritten: false, tipSha: "a".repeat(40) };

function fakeWorkspaces(answer: () => Promise<AdoptResult>) {
  const calls: Array<{ ref: CheckoutRef; lease: Release | undefined }> = [];
  return {
    calls,
    workspaces: {
      adoptAgentCommits: (ref: CheckoutRef, o: { lease?: Release } = {}) => {
        calls.push({ ref, lease: o.lease });
        return answer();
      },
    },
  };
}

describe("adoptBeforeRead", () => {
  it("adopts with the lease during a computer run", async () => {
    const f = fakeWorkspaces(async () => DONE);
    const out = await adoptBeforeRead(f.workspaces, (id) => id === "s1", "s1", REF, LEASE);
    expect(out).toEqual(DONE);
    expect(f.calls).toEqual([{ ref: REF, lease: LEASE }]);
  });

  it("does nothing for a standard run, or without a lease", async () => {
    const f = fakeWorkspaces(async () => DONE);
    expect(await adoptBeforeRead(f.workspaces, neverComputerRun, "s1", REF, LEASE)).toBeNull();
    expect(await adoptBeforeRead(f.workspaces, () => true, "s1", REF, undefined)).toBeNull();
    expect(f.calls).toEqual([]);
  });

  it.each(["refused", "toolarge", "confinement"] as const)(
    "turns %s into a clear refusal",
    async (code) => {
      const f = fakeWorkspaces(async () => {
        throw new WorkspaceError(code, `raw ${code} from /srv/secret/path`);
      });
      const err = await adoptBeforeRead(f.workspaces, () => true, "s1", REF, LEASE).catch(
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(EngineError);
      const e = err as EngineError;
      expect(e.code).toBe("refused");
      expect(e.detail).toEqual({ reason: ADOPT_REFUSAL, code });
      expect(e.message).toMatch(/^polvo could not take your commits/);
      expect(e.message).not.toContain("/srv/secret");
    },
  );

  it("passes other errors through", async () => {
    const busy = new WorkspaceError("busy", "busy");
    const f = fakeWorkspaces(async () => {
      throw busy;
    });
    await expect(adoptBeforeRead(f.workspaces, () => true, "s1", REF, LEASE)).rejects.toBe(busy);
  });
});

describe("adoptRefusalOf", () => {
  it("names only adopt's refusals", () => {
    expect(adoptRefusalOf(new WorkspaceError("toolarge", "x"))).toMatch(/too large/);
    expect(adoptRefusalOf(new WorkspaceError("git", "x"))).toBeNull();
    expect(adoptRefusalOf(new Error("x"))).toBeNull();
  });
});
