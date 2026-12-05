import type { GhPr, GhQuestion, GhRun } from "@polvo/db/github";
import { describe, expect, it } from "vitest";

import { CI_NOT_RUN, CI_UNREAD, CI_UNREADABLE, loopOf } from "../src/loop.js";

const HEAD = "a".repeat(40);
const at = new Date("2026-11-01T00:00:00Z");
const pr = (p: Partial<GhPr> = {}) => ({ headSha: HEAD, ciSha: HEAD, fixPrs: 0, ciState: null, readySha: null, ...p }) as GhPr;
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
    ["CI GitHub did not start waits on the owner, not on CI", { ciState: "not_run" }, [{}], [], "owner"],
    ["CI GitHub did not start on the last head says nothing of a new one", { ciState: "not_run", ciSha: "b".repeat(40) }, [{}], [], "idle"],
    ["CI red after the head's CI fix was started waits on the owner", { ciState: "red", ciFiredSha: HEAD }, [{}, { kind: "fix", state: "escalated" }], [], "owner"],
    ["CI red before its fix was started is not a stop", { ciState: "red", ciFiredSha: null }, [{}], [], "idle"],
    ["a fix still running on a red head is waited on", { ciState: "red", ciFiredSha: HEAD }, [{ kind: "fix", state: "running" }], [], "fix"],
    ["ready on the head", { readySha: HEAD, ciState: "green" }, [{}], [], "ready"],
    ["the newest run stopped short", {}, [{ kind: "sync", state: "escalated", reason: "base_conflict" }, {}], [], "owner"],
    ["an older stop is history", {}, [{}, { kind: "fix", state: "escalated" }], [], "idle"],
  ])("%s", (_, p, runs, questions, want) => {
    expect(loopOf(pr(p), runs.map(run), questions).waitingOn).toBe(want);
  });

  // Each review skip: a stop the owner must act on, or one that clears by itself.
  it.each<[string, boolean]>([
    ["too_large", true],
    ["pr_cap", true],
    ["draft", false],
    ["daily_cap", false],
    ["budget", false],
    ["paused", false],
    ["stale_head", false],
    ["duplicate", false],
    ["own_commit", false],
  ])("a review skipped for %s stops the loop: %s", (reason, stops) => {
    const skipped = { kind: "review" as const, state: "skipped" as const, reason: reason as GhRun["reason"], message: `why ${reason}` };
    const l = loopOf(pr({ ciState: "green" }), [run(skipped)], []);
    expect(l.waitingOn).toBe(stops ? "owner" : "idle");
    expect(l.lastStop).toEqual(stops ? { reason, message: `why ${reason}`, at } : null);
  });

  it("an owner skip waits on the owner even while CI runs; a fix skipped the same way does not", () => {
    const large = run({ kind: "review", state: "skipped", reason: "too_large" });
    expect(loopOf(pr({ ciState: "pending" }), [large], []).waitingOn).toBe("owner");
    expect(loopOf(pr({ ciState: "unknown" }), [large], []).waitingOn).toBe("owner");
    expect(loopOf(pr({ ciState: "pending" }), [run({ kind: "review", state: "escalated" })], []).waitingOn).toBe("ci");
    expect(loopOf(pr({ ciState: "green" }), [run({ kind: "fix", state: "skipped", reason: "pr_cap" })], []).waitingOn).toBe("idle");
  });

  it("a duplicate after a stop leaves the stop standing; a newer outcome clears it", () => {
    const large = run({ kind: "review", state: "skipped", reason: "too_large" });
    const dup = run({ kind: "review", state: "skipped", reason: "duplicate" });
    expect(loopOf(pr({ ciState: "green" }), [dup, large], []).waitingOn).toBe("owner");
    expect(loopOf(pr({ ciState: "green" }), [run({}), large], []).waitingOn).toBe("idle");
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
      fixesPaused: false,
    });
  });

  // Owner decision 2026-11-26: a fix that waits for CI GitHub did not start is no stop of its own;
  // the entry waits on the owner through CI, and says the fixes are paused.
  it("a fix or sync of the head that waits for CI: waits on the owner, fixes paused, on this head only", () => {
    const waiting = (kind: GhRun["kind"]) => run({ kind, state: "skipped", reason: "ci_not_run", headSha: HEAD });
    for (const kind of ["fix", "sync"] as const) {
      const l = loopOf(pr({ ciState: "not_run" }), [waiting(kind), run({ headSha: HEAD })], []);
      expect(l).toMatchObject({ waitingOn: "owner", ci: CI_NOT_RUN, fixesPaused: true, lastStop: null });
    }
    // CI ran since, or a new head came: nothing is paused any more.
    expect(loopOf(pr({ ciState: "green" }), [waiting("fix")], []).fixesPaused).toBe(false);
    expect(loopOf(pr({ ciState: "not_run", ciSha: "b".repeat(40) }), [waiting("fix")], []).fixesPaused).toBe(false);
    // The same on a head whose workflow runs could not be read: the entry waits on CI, fixes paused.
    for (const kind of ["fix", "sync"] as const)
      expect(loopOf(pr({ ciState: "unknown" }), [waiting(kind), run({ headSha: HEAD })], [])).toMatchObject({ waitingOn: "ci", ci: CI_UNREAD, fixesPaused: true, lastStop: null });
    expect(loopOf(pr({ ciState: "unknown" }), [run({ headSha: HEAD })], []).fixesPaused).toBe(false);
    expect(loopOf(pr({ ciState: "unknown", ciSha: "b".repeat(40) }), [waiting("fix")], []).fixesPaused).toBe(false);
    // A clean review, nothing waited: CI alone holds it.
    expect(loopOf(pr({ ciState: "not_run" }), [run({ headSha: HEAD })], []).fixesPaused).toBe(false);
    // The resumed fix runs: the loop waits on it.
    expect(loopOf(pr({ ciState: "green" }), [run({ kind: "fix", state: "running", headSha: HEAD }), waiting("fix")], []).waitingOn).toBe("fix");
  });

  it("names unreadable CI on the entry", () => {
    const ci = (ciUnread: unknown) => loopOf(pr({ ciState: "unknown", ciUnread }), [], []).ci;
    // The permission is named only when GitHub named it on the 403 (`needs`).
    expect(ci([{ source: "workflow runs", denied: true, needs: "actions" }])).toBe(CI_UNREADABLE);
    expect(CI_UNREADABLE).toBe("The GitHub token cannot read this commit's workflow runs. The review loop waits until the token has Actions: Read.");
    // A 403 that named nothing, a 404, a row stored before `needs`, nothing stored: no permission named.
    expect(ci([{ source: "workflow runs", denied: true }])).toBe(CI_UNREAD);
    expect(ci([{ source: "workflow runs", denied: false }])).toBe(CI_UNREAD);
    expect(ci([{ source: "check runs", denied: true, needs: "actions" }])).toBe(CI_UNREAD);
    expect(ci(null)).toBe(CI_UNREAD);
    expect(loopOf(pr({ ciState: "unknown" }), [], []).ci).toBe(CI_UNREAD);
    expect(CI_UNREAD).toBe(
      "[auto-fix] could not read this commit's workflow runs. Check the bot token's access to this repository and its Actions permission. It reads again in 15 minutes.",
    );
  });

  it("says CI GitHub did not start on the entry, with what to do", () => {
    expect(loopOf(pr({ ciState: "not_run" }), [], []).ci).toBe(CI_NOT_RUN);
    expect(loopOf(pr({ ciState: "not_run", ciSha: "b".repeat(40) }), [], []).ci).toBeNull();
    expect(CI_NOT_RUN).toBe(
      "GitHub did not start CI for this commit (no job ran). Check the repository's Actions billing or spending limit, then re-run CI.",
    );
  });
});
