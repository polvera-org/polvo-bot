import { describe, expect, it } from "vitest";

import { checkDiagnosticAccess } from "../src/diagnostics/acl.js";
import type { DiagnosticActor } from "../src/diagnostics/acl.js";

const space = { id: "here", schemaName: "here", slug: "here", timezone: "UTC" };
const actor: DiagnosticActor = {
  kind: "agent",
  agentId: "agent",
  spaceId: space.id,
  runId: "run",
  origin: { kind: "owner", userId: "owner" },
  untrusted: false,
};
const resource = { kind: "runs", spaceId: space.id } as const;

describe("diagnostic access", () => {
  it("requires an enabled, live agent in the calling space", async () => {
    for (const [agent, reason] of [
      [null, "disabled"],
      [{ canReadDiagnostics: false, deletedAt: null }, "disabled"],
      [{ canReadDiagnostics: true, deletedAt: new Date() }, "disabled"],
      [{ canReadDiagnostics: true, deletedAt: null }, null],
    ] as const) {
      const result = await checkDiagnosticAccess(
        { getAgent: () => Promise.resolve(agent) },
        space,
        actor,
        resource,
      );
      expect(result).toMatchObject(reason ? { allowed: false, reason } : { allowed: true });
    }
  });

  it("refuses untrusted or cross-space requests before an agent lookup", async () => {
    const deps = {
      getAgent: () => {
        throw new Error("Unexpected lookup");
      },
    };
    expect(
      await checkDiagnosticAccess(deps, space, { ...actor, untrusted: true }, resource),
    ).toMatchObject({ reason: "untrusted" });
    expect(
      await checkDiagnosticAccess(deps, space, actor, { ...resource, spaceId: "elsewhere" }),
    ).toMatchObject({ reason: "cross_space" });
    expect(
      await checkDiagnosticAccess(deps, { ...space, id: "elsewhere" }, actor, resource),
    ).toMatchObject({ reason: "cross_space" });
  });
});
