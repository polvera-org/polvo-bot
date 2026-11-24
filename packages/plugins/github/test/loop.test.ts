import type { GhPr, GhQuestion, GhRun } from "@polvo/db/github";
import { describe, expect, it } from "vitest";

import { CI_UNREADABLE, loopOf } from "../src/loop.js";

const HEAD = "a".repeat(40);
const at = new Date("2026-11-01T00:00:00Z");
const pr = (p: Partial<GhPr> = {}) => ({ headSha: HEAD, fixPrs: 0, ciState: null, readySha: null, ...p }) as GhPr;
const run = (p: Partial<GhRun>) =>
  ({ kind: "review", state: "posted", attempts: 0, attemptsMax: null, roundsMax: null, reason: null, message: null, createdAt: at, finishedAt: at, ...p }) as GhRun;
const asked = { state: "asked" } as GhQuestion;

describe("loopOf: what the loop waits on, first match wins", () => {
  it.each<[string, Partial<GhPr>, Partial<GhRun>[], GhQuestion[], string]>([
    ["a running sync before a running review", {}, [{ kind: "review", state: "running" }, { kind: "sync", state: "running" }], [], "sync"],
    ["a running review before a running fix", {}, [{ kind: "fix", state: "queued" }, { kind: "review", state: "running" }], [], "review"],
    ["a running fix before an open question", {}, [{ kind: "fix", state: "running" }], [asked], "fix"],
    ["an open question before CI", { ciState: "pending" }, [{}], [asked], "answer"],
    ["CI pending before ready", { ciState: "pending", readySha: HEAD }, [{}], [], "ci"],
    ["CI unreadable is waited on, not ready", { ciState: "unknown", readySha: HEAD }, [{}], [], "ci"],
    ["ready on the head", { readySha: HEAD, ciState: "green" }, [{}], [], "ready"],
    ["the newest run stopped short", {}, [{ kind: "sync", state: "escalated", reason: "base_conflict" }, {}], [], "owner"],
    ["an older stop is history", {}, [{}, { kind: "fix", state: "escalated" }], [], "idle"],
  ])("%s", (_, p, runs, questions, want) => {
    expect(loopOf(pr(p), runs.map(run), questions).waitingOn).toBe(want);
  });

  it("round, try and last stop", () => {
    const l = loopOf(
      pr({ fixPrs: 2, ciState: "red" }),
      [
        run({ kind: "fix", state: "running", attempts: 2, attemptsMax: 4, roundsMax: 3 }),
        run({ kind: "fix", state: "escalated", reason: "attempts_used", message: "Broke pnpm test." }),
      ],
      [],
    );
    expect(l).toEqual({
      waitingOn: "fix",
      round: { used: 2, of: 3 },
      tries: { k: 2, of: 4 },
      ci: "red",
      lastStop: { reason: "attempts_used", message: "Broke pnpm test.", at },
    });
  });

  it("names unreadable CI on the entry", () => {
    expect(loopOf(pr({ ciState: "unknown" }), [], []).ci).toBe(CI_UNREADABLE);
  });
});
