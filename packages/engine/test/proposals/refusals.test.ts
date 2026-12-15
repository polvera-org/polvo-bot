// The proposals service's refusals as one sentence each (pr-proposals design 2.6). The agent tools
// that called this are gone (#647); the mapping stays because the service's own refusals still
// reach the owner's card path and the lead's merge of an independent child.
import { describe, expect, it } from "vitest";

import { PROPOSAL_REFUSALS, proposalRefusalOf as refusalOf, EngineError } from "../../src/index.js";

describe("the proposals refusals", () => {
  it("maps every service refusal to the same code and a sentence", () => {
    const redact = (s: string) => s.replaceAll("hunter2", "[redacted]");
    for (const reason of PROPOSAL_REFUSALS) {
      const r = refusalOf(new EngineError("refused", `said hunter2 for ${reason}.`, { reason }), redact);
      expect(r, reason).toMatchObject({ ok: false, status: "refused", reason });
      expect(r!.message.length, reason).toBeGreaterThan(20);
      expect(r!.message).not.toContain("hunter2");
    }
  });

  it("keeps what the reader needs, redacted, and maps the engine's own codes", () => {
    const redact = (s: string) => s.replaceAll("hunter2", "[redacted]");
    const ci = refusalOf(
      new EngineError("refused", "x", { reason: "ci_paths", paths: [".github/workflows/a.yml"] }),
      redact,
    );
    expect(ci!.message).toContain(".github/workflows/a.yml");
    const busy = refusalOf(new EngineError("busy", "busy"), redact, { childTitle: "part a" });
    expect(busy?.reason).toBe("busy");
    expect(busy?.message).toContain("part a is still working");
    expect(refusalOf(new EngineError("no_checkout", "x"), redact)?.reason).toBe("no_checkout");
    expect(refusalOf(new EngineError("unsaved_work", "x"), redact)?.reason).toBe("unsaved_work");
    expect(refusalOf(new Error("a bug"), redact)).toBeNull();
  });
});
