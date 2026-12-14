// The queue's `github` entries (github-autofix design 2.6): each kind of what the GitHub plugin's
// loop leaves on GitHub in words, linking out with `url`, a question answerable (`answer`), every
// other waiting entry dismissable (`dismiss`, #153) and a stop retriable (`retry`), and counted with
// what waits on the owner, so the badge, the pill and the page agree. A plugin that is off gives
// none; the rest of the queue still shows.
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAutomation, fireAutomation } from "@polvo/db";

import { createReviewQueue, DAILY_CAP_ASKS, DAILY_CAP_WAIT_WORDS, githubEntry, githubSource, waitingCount, waitsOnOwner } from "../../src/index.js";
import type { GithubQueueItem, QueueSource } from "../../src/index.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";
import { startCrew } from "../orchestration/support.js";
import type { Crew } from "../orchestration/support.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const PR = "https://github.com/acme/app/pull/4";
const item = (over: Partial<GithubQueueItem> & Pick<GithubQueueItem, "kind">): GithubQueueItem => ({
  id: randomUUID(),
  repo: "acme/app",
  prNumber: 4,
  prTitle: "Add chat tabs",
  prUrl: PR,
  url: PR,
  automationId: null,
  automationRunId: null,
  since: new Date(Date.UTC(2026, 10, 20, 9)),
  ...over,
});
const checks = [
  { command: "pnpm install --frozen-lockfile", install: true, passed: true },
  { command: "pnpm lint", install: false, passed: true },
  { command: "pnpm test", install: false, passed: true },
];

describe("github entries", () => {
  it("each row of the table: linking out, counted, a question answerable", () => {
    const rows = [
      item({ kind: "question", url: `${PR}#discussion_r11`, question: { text: "Should sessions live in Postgres?", options: ["Postgres", "Valkey"], recommended: "Postgres" } }),
      item({ kind: "answered", count: 2, reason: "daily_cap", message: "Today's 5 fix runs for this repo are used. More tomorrow." }),
      item({ kind: "ready", fixed: 3, decisions: 1, checks }),
      item({ kind: "fix", url: "https://github.com/acme/app/pull/5", checks }),
      item({ kind: "fix_failed", url: "https://github.com/acme/app/pull/6", draft: true, message: "`pnpm test` passed before this fix and failed with it", checks: [{ command: "pnpm test", install: false, passed: false }] }),
      item({ kind: "rounds", message: "This pull request used its 3 fix rounds with 2 findings left." }),
    ];
    const entries = rows.map((r) => githubEntry(r, "Review and fix issues · acme/app"));
    expect(entries.map((e) => e.title)).toEqual([
      "Question for you: Add chat tabs",
      "Answered, not started: Add chat tabs",
      "Ready to merge: Add chat tabs",
      "Fix to merge: Add chat tabs",
      "Fix did not pass its checks: Add chat tabs",
      "Fix rounds used: Add chat tabs",
    ]);
    const RETRY = ["retry", "dismiss", "open"];
    const DISMISS = ["dismiss", "open"];
    const actions = [["answer", "open"], DISMISS, DISMISS, DISMISS, RETRY, RETRY];
    for (const [i, e] of entries.entries()) {
      expect(e).toMatchObject({
        id: `github:${rows[i]!.id}`,
        kind: "github",
        sourceId: rows[i]!.id,
        actions: actions[i],
        url: rows[i]!.url,
        link: "/settings/github",
        blocking: false,
        state: "waiting",
        from: { kind: "automation", threadId: null, agentId: null, label: "Review and fix issues · acme/app" },
      });
      expect(e.details).toContainEqual({ label: "Pull request", value: PR });
      expect(waitsOnOwner(e)).toBe(true);
    }
    expect(waitingCount(entries)).toBe(6);
    const [question, answered, ready, fix, failed] = entries;
    expect(question!.details).toContainEqual({ label: "Options", value: "Postgres (polvo would pick this); Valkey" });
    expect(question!.question).toEqual(rows[0]!.question);
    expect(entries.slice(1).every((e) => e.question === undefined)).toBe(true);
    // A failed fix and used rounds name the pull request to run again; the rest have nothing to retry.
    expect(entries.map((e) => e.retry)).toEqual([undefined, undefined, undefined, undefined, { owner: "acme", repo: "app", number: 4 }, { owner: "acme", repo: "app", number: 4 }]);
    // The title says "Answered, not started"; the problem says why, once (#386).
    expect(answered!.problem).toBe("Today's 5 fix runs for this repo are used. More tomorrow.");
    expect(answered!.details.map((d) => d.label)).toEqual(["Answers", "Repository", "Pull request"]);
    expect(githubEntry(item({ kind: "answered", count: 1, reason: "rounds_used" }), null).problem).toBe("The fix was refused.");
    expect(githubEntry(item({ kind: "answered", count: 1, reason: "rounds_used", message: "" }), null).problem).toBe("The fix was refused.");
    expect(answered!.asks).toContain("starts it again by itself");
    expect(ready!.asks).toContain("Polvo never merges");
    expect(ready!.details).toContainEqual({ label: "Checks", value: "pnpm lint passed, pnpm test passed" });
    expect(ready!.details).toContainEqual({ label: "Fixed", value: "3 findings, 1 decision" });
    expect(fix!.details).toContainEqual({ label: "Fix pull request", value: "https://github.com/acme/app/pull/5" });
    expect(failed!.problem).toBe("Its checks failed.");
    // The rounds are used: the answers will not start by themselves.
    expect(githubEntry(item({ kind: "answered", count: 1, reason: "rounds_used", message: "used" }), null).asks).toContain("will not start");
    // No automation known: named after the repository.
    expect(githubEntry(item({ kind: "ready" }), null).from.label).toBe("acme/app");
    // Its run, when known, is the app's link.
    const a = randomUUID();
    const r = randomUUID();
    expect(githubEntry(item({ kind: "rounds", automationId: a, automationRunId: r }), null).link).toBe(`/automations/${a}/runs/${r}`);
  });

  // Live: CI passed on GitHub, polvo ran no checks of its own, the token was refused the check
  // runs, and the card said "None ran on this pull request".
  it("the ready entry's checks say GitHub CI and what could not be read, never none when CI ran", () => {
    const line = (o: Partial<GithubQueueItem>) =>
      githubEntry(item({ kind: "ready", fixed: 0, decisions: 0, checks: null, ...o }), null).details.find((d) => d.label === "Checks")!.value;
    const refused = [{ source: "check runs", denied: true }];
    const HINT =
      "Fine-grained tokens cannot be given access to check runs; a classic token needs the repo scope. Checks from apps other than GitHub Actions are not seen.";
    // Read, and none exist: none ran.
    expect(line({ ci: { state: "none", unread: [] } })).toBe("None ran on this pull request");
    // Read, with results.
    expect(line({ ci: { state: "green", unread: [] } })).toBe("GitHub CI passed.");
    expect(line({ checks, ci: { state: "green", unread: [] } })).toBe("pnpm lint passed, pnpm test passed. GitHub CI passed.");
    expect(line({ checks, ci: { state: "none", unread: [] } })).toBe("pnpm lint passed, pnpm test passed");
    // Could not be read: refused, then any other failure.
    expect(line({ ci: { state: "green", unread: refused } })).toBe(`GitHub CI passed. Could not read the check runs: the GitHub token has no access to them. ${HINT}`);
    expect(line({ ci: { state: "none", unread: refused } })).toBe(
      `No GitHub CI found on this commit. Could not read the check runs: the GitHub token has no access to them. ${HINT}`,
    );
    expect(line({ ci: { state: "green", unread: [{ source: "check runs", denied: false }] } })).toBe("GitHub CI passed. Could not read the check runs.");
    expect(
      line({
        ci: {
          state: "none",
          unread: [
            { source: "workflow runs", denied: true, needs: "actions" },
            { source: "commit statuses", denied: true },
          ],
        },
      }),
    ).toBe(
      "No GitHub CI found on this commit. Could not read the workflow runs and the commit statuses: the GitHub token has no access to them. Give the token Actions: Read. Give the token Commit statuses: Read.",
    );
    // Actions: Read is asked for only when GitHub named it on the refusal.
    expect(line({ ci: { state: "none", unread: [{ source: "workflow runs", denied: true }] } })).toBe(
      "No GitHub CI found on this commit. Could not read the workflow runs: the GitHub token has no access to them.",
    );
    // CI not kept for this head: only polvo's own checks are known.
    expect(line({ ci: { state: null, unread: [] } })).toBe("Polvo ran none on this pull request");
    // GitHub started none of the head's jobs (an account whose Actions billing failed).
    expect(line({ checks, ci: { state: "not_run", unread: [] } })).toBe(
      "pnpm lint passed, pnpm test passed. GitHub did not start CI for this commit (no job ran). Check the repository's Actions billing or spending limit, then re-run CI.",
    );
    // A fix entry is as it was.
    expect(githubEntry(item({ kind: "fix", checks: null }), null).details).toContainEqual({ label: "Checks", value: "None ran on this pull request" });
  });

  it("a finding that needs a person is a decision: states the finding, counts, can be retried and dismissed (#542)", () => {
    const e = githubEntry(item({ kind: "needs_person", message: "1 finding needs a person.", findings: ["Where sessions live"] }), null);
    expect(e).toMatchObject({ title: "Needs your decision: Add chat tabs", state: "waiting", actions: ["retry", "dismiss", "open"], retry: { owner: "acme", repo: "app", number: 4 } });
    expect(e.details).toEqual(expect.arrayContaining([{ label: "Finding", value: "Where sessions live" }, { label: "Review", value: "1 finding needs a person." }]));
    expect(e.asks).not.toContain("Nothing to do yet");
    expect(waitsOnOwner(e)).toBe(true);
  });

  it("a base conflict waits on the owner; the loop in progress shows where it stands and does not count", () => {
    const conflict = githubEntry(item({ kind: "conflict", message: "It conflicts with its base, and pnpm-lock.yaml" }), null);
    expect(conflict).toMatchObject({ title: "Base not merged: Add chat tabs", state: "waiting", actions: ["retry", "dismiss", "open"], retry: { owner: "acme", repo: "app", number: 4 } });
    expect(waitsOnOwner(conflict)).toBe(true);
    const loop = githubEntry(
      item({
        kind: "loop",
        loop: { waitingOn: "fix", round: { used: 2, of: 3 }, tries: { k: 1, of: 4 }, ci: "red", lastStop: { reason: "attempts_used", message: "Broke it.", at: new Date() } },
      }),
      null,
    );
    expect(loop.state).toBe("in_progress");
    // Under way: nothing to decide, nothing to dismiss.
    expect(loop.actions).toEqual(["open"]);
    expect(loop.retry).toBeUndefined();
    expect(waitsOnOwner(loop)).toBe(false);
    expect(loop.details).toEqual(
      expect.arrayContaining([
        { label: "Waiting on", value: "A fix" },
        { label: "Round", value: "2 of 3" },
        { label: "Try", value: "1 of 4" },
        { label: "CI", value: "red" },
        { label: "Last stop", value: "Broke it." },
      ]),
    );
    const stopped = githubEntry(item({ kind: "loop", loop: { waitingOn: "owner", round: { used: 0, of: null }, tries: null, ci: null, lastStop: null } }), null);
    expect(waitsOnOwner(stopped)).toBe(true);
  });

  it("a loop whose review today's cap held back says it waits on midnight, under way, and carries when (#451)", () => {
    const until = new Date("2026-11-11T03:00:00Z");
    const idle = { waitingOn: "idle" as const, round: { used: 0, of: null }, tries: null, ci: null, lastStop: null };
    const capped = githubEntry(item({ kind: "loop", loop: idle, dailyCap: { until } }), null);
    expect(capped).toMatchObject({ state: "in_progress", actions: ["open"], dailyCap: { until } });
    expect(waitsOnOwner(capped)).toBe(false);
    expect(capped.asks).toBe(DAILY_CAP_ASKS);
    expect(capped.details).toContainEqual({ label: "Waiting on", value: DAILY_CAP_WAIT_WORDS });
    // Without it, the same loop waits on a new commit and carries nothing.
    const plain = githubEntry(item({ kind: "loop", loop: idle }), null);
    expect(plain.dailyCap).toBeUndefined();
    expect(plain.details).toContainEqual({ label: "Waiting on", value: "A new commit" });
    // Only a loop entry carries it.
    expect(githubEntry(item({ kind: "rounds", dailyCap: { until } }), null).dailyCap).toBeUndefined();
  });

  it("a loop held because the workflow runs could not be read names the permission only when GitHub named it; other waits on CI say nothing", () => {
    const loop = { waitingOn: "ci" as const, round: { used: 0, of: null }, tries: null, ci: "The review loop waits until the token has Actions: Read.", lastStop: null };
    const held = githubEntry(item({ kind: "loop", loop, ci: { state: "unknown", unread: [{ source: "workflow runs", denied: true, needs: "actions" }] } }), null);
    // Only the owner can unblock it: it waits on the owner and counts in the badge, not under way.
    expect(held.title).toBe("Waiting on you: Add chat tabs");
    expect(held.state).toBe("waiting");
    expect(waitsOnOwner(held)).toBe(true);
    expect(held.asks).toBe(
      "Polvo is waiting: it cannot see whether CI ran on this pull request until the GitHub token has Actions: Read. Give the token that permission on GitHub, then check the connection again in Settings.",
    );
    expect(held.details).toContainEqual({ label: "Waiting on", value: "You: Polvo cannot read GitHub CI" });
    expect(held.details).toContainEqual({ label: "CI", value: loop.ci });
    // A review of the same commit would not help; the owner can dismiss it.
    expect(held.actions).toEqual(["dismiss", "open"]);
    expect(held.retry).toBeUndefined();
    const working = "Polvo is still working on this pull request. Nothing to do yet.";
    const asks = (ci: GithubQueueItem["ci"], over: Partial<typeof loop> = {}) => githubEntry(item({ kind: "loop", loop: { ...loop, ...over }, ...(ci ? { ci } : {}) }), null).asks;
    // CI still runs, with a source the token cannot be given (check runs).
    expect(asks({ state: "pending", unread: [{ source: "check runs", denied: true }] }, { ci: "pending" })).toBe(working);
    // Unknown with no proof of the missing permission: a 403 that named none, a 404, a row kept
    // before `needs`. Held all the same, and no permission is named.
    const generic =
      "Polvo is waiting: it could not read this pull request's workflow runs, so it cannot see whether CI ran. Check the bot token's access to this repository and its Actions permission. Polvo reads again by itself.";
    expect(asks({ state: "unknown", unread: [{ source: "workflow runs", denied: true }] })).toBe(generic);
    expect(asks({ state: "unknown", unread: [{ source: "workflow runs", denied: false }] })).toBe(generic);
    expect(asks({ state: "unknown", unread: [{ source: "commit statuses", denied: true }] })).toBe(generic);
    expect(asks({ state: "unknown", unread: [] })).toBe(generic);
    // Both tiers wait on the owner; CI that still runs, or was not read on this head, does not.
    const entry = (ci: GithubQueueItem["ci"], over: Partial<typeof loop> = {}) => githubEntry(item({ kind: "loop", loop: { ...loop, ...over }, ...(ci ? { ci } : {}) }), null);
    const unnamed = entry({ state: "unknown", unread: [{ source: "workflow runs", denied: false }] });
    expect(unnamed).toMatchObject({ title: "Waiting on you: Add chat tabs", state: "waiting", actions: ["dismiss", "open"] });
    expect(unnamed.details).toContainEqual({ label: "Waiting on", value: "You: Polvo cannot read GitHub CI" });
    expect(waitingCount([held, unnamed])).toBe(2);
    const running = entry({ state: "pending", unread: [] }, { ci: "pending" });
    expect(running).toMatchObject({ title: "In the loop: Add chat tabs", state: "in_progress", actions: ["open"] });
    expect(running.details).toContainEqual({ label: "Waiting on", value: "GitHub CI" });
    expect(waitsOnOwner(running)).toBe(false);
    expect(entry(undefined).state).toBe("in_progress");
    // A review running on such a head is under way: the loop waits on the review, not on CI.
    const reviewing = githubEntry(item({ kind: "loop", loop: { ...loop, waitingOn: "review" }, ci: { state: "unknown", unread: [] } }), null);
    expect(reviewing).toMatchObject({ title: "In the loop: Add chat tabs", state: "in_progress" });
    // CI not kept for this head, or an item without it.
    expect(asks({ state: null, unread: [] })).toBe(working);
    expect(asks(undefined)).toBe(working);
  });

  it("a loop stopped by a skip waits on the owner, says why and what to do, never in progress", () => {
    const stop = (reason: string, message: string) =>
      githubEntry(
        item({ kind: "loop", loop: { waitingOn: "owner", round: { used: 0, of: null }, tries: null, ci: "green", lastStop: { reason, message, at: new Date() } } }),
        null,
      );
    const large = stop("too_large", "3,342 changed lines, over the 3,000 limit. Raise the limit in the automation's settings or split the pull request.");
    expect(large).toMatchObject({ title: "Stopped: Add chat tabs", state: "waiting", actions: ["retry", "dismiss", "open"], retry: { owner: "acme", repo: "app", number: 4 } });
    // Where the limit is, said once: "Last stop" has the numbers, this has the place.
    expect(large.asks).toContain('pick its "Review it" step, and under Advanced set Skip large pull requests');
    expect(large.asks).toContain("Or split the pull request.");
    expect(large.details).toEqual(
      expect.arrayContaining([
        { label: "Waiting on", value: "You: the loop stopped" },
        { label: "Last stop", value: "3,342 changed lines, over the 3,000 limit. Raise the limit in the automation's settings or split the pull request." },
      ]),
    );
    expect(waitsOnOwner(large)).toBe(true);
    const cap = stop("pr_cap", "This pull request had its 10 reviews.");
    expect(cap).toMatchObject({ title: "Stopped: Add chat tabs", state: "waiting" });
    expect(cap.asks).toContain("stops reviewing it");
    expect(cap.asks).toContain("raise Reviews per pull request");
    expect(cap).toMatchObject({ actions: ["retry", "dismiss", "open"], retry: { owner: "acme", repo: "app", number: 4 } });
    expect(stop("needs_human", "1 finding needs a person.").asks).toContain("Last stop says why");
  });

  // Owner decision 2026-11-26: where GitHub CI checks the fixes and GitHub did not start it, the
  // fix waits for CI. The entry keeps the CI stop and says the fixes are paused.
  it("a loop whose fix waits for CI GitHub did not start: the CI stop, and fixes paused in its details", () => {
    const notRun =
      "GitHub did not start CI for this commit (no job ran). Check the repository's Actions billing or spending limit, then re-run CI.";
    const loop = (fixesPaused: boolean) =>
      githubEntry(
        item({
          kind: "loop",
          loop: { waitingOn: "owner", round: { used: 0, of: 3 }, tries: null, ci: notRun, lastStop: null, fixesPaused },
        }),
        null,
      );
    const paused = loop(true);
    expect(paused).toMatchObject({ title: "Stopped: Add chat tabs", state: "waiting", asks: notRun, actions: ["retry", "dismiss", "open"] });
    expect(paused.details).toEqual(
      expect.arrayContaining([
        { label: "CI", value: notRun },
        { label: "Fixes", value: "Fixes are paused until CI runs." },
      ]),
    );
    expect(waitsOnOwner(paused)).toBe(true);
    // Nothing waited (a clean review): CI alone is said.
    expect(loop(false).details.map((d) => d.label)).not.toContain("Fixes");
    // On a head whose workflow runs could not be read, CI may have run: the words say read, not run.
    const unread = githubEntry(
      item({
        kind: "loop",
        loop: { waitingOn: "ci", round: { used: 0, of: 3 }, tries: null, ci: "polvo could not read this commit's workflow runs.", lastStop: null, fixesPaused: true },
        ci: { state: "unknown", unread: [{ source: "workflow runs", denied: false }] },
      }),
      null,
    );
    expect(unread.details).toContainEqual({ label: "Fixes", value: "Fixes are paused until CI on this commit can be read." });
    // Answers whose fix waits for CI go on by themselves once it runs.
    const answered = githubEntry(item({ kind: "answered", count: 1, reason: "ci_not_run", message: `Fixes are paused until CI runs. ${notRun}` }), null);
    expect(answered.asks).toContain("starts it again by itself");
    expect(answered.problem).toBe(`Fixes are paused until CI runs. ${notRun}`);
  });

  it("every stopped loop and stopped fix, rounds or sync carries retry; work under way and the rest do not", () => {
    const loop = (waitingOn: "owner" | "review" | "idle", reason: string | null, repo = "acme/app") =>
      githubEntry(
        item({ kind: "loop", repo, loop: { waitingOn, round: { used: 0, of: null }, tries: null, ci: null, lastStop: reason ? { reason, message: null, at: new Date() } : null } }),
        null,
      );
    const PR4 = { owner: "acme", repo: "app", number: 4 };
    const retries = (e: ReturnType<typeof githubEntry>) => {
      expect(e.actions).toEqual(["retry", "dismiss", "open"]);
      expect(e.retry).toEqual(PR4);
    };
    // A stopped loop, whatever stopped it: a review skip, a failed run (an agent that does not
    // exist), an escalation, CI stuck with no stop.
    for (const reason of ["too_large", "pr_cap", "checkout_failed", "harness_error", "invalid_output", "post_failed", "push_failed", "token_problem", "needs_human", null])
      retries(loop("owner", reason));
    retries(githubEntry(item({ kind: "fix_failed", draft: false }), null));
    retries(githubEntry(item({ kind: "rounds", reason: "rounds_used" }), null));
    retries(githubEntry(item({ kind: "conflict" }), null));
    // An older stop under a loop that moved on: under way, nothing to retry or dismiss.
    for (const e of [loop("review", "too_large"), loop("idle", "pr_cap")]) {
      expect(e).toMatchObject({ state: "in_progress", actions: ["open"] });
      expect(e.retry).toBeUndefined();
    }
    // Answered, ready, a fix to merge: dismissed, never retried.
    for (const kind of ["answered", "ready", "fix"] as const) {
      const e = githubEntry(item({ kind }), null);
      expect(e.actions).toEqual(["dismiss", "open"]);
      expect(e.retry).toBeUndefined();
    }
    expect(githubEntry(item({ kind: "question", question: { text: "Which?", options: [], recommended: null } }), null).retry).toBeUndefined();
    // A repository name the route could not take: no retry button rather than a broken one.
    for (const odd of [loop("owner", "too_large", "app"), githubEntry(item({ kind: "fix_failed", repo: "a/b/c" }), null), githubEntry(item({ kind: "rounds", prNumber: 0 }), null)]) {
      expect(odd.actions).toEqual(["dismiss", "open"]);
      expect(odd.retry).toBeUndefined();
    }
  });

  it("retry names the automation whose run stopped, so that one runs again", () => {
    const a = randomUUID();
    const stopped = item({ kind: "loop", automationId: a, loop: { waitingOn: "owner", round: { used: 0, of: null }, tries: null, ci: null, lastStop: { reason: "harness_error", message: "That agent does not exist.", at: new Date() } } });
    expect(githubEntry(stopped, null).retry).toEqual({ owner: "acme", repo: "app", number: 4, automationId: a });
    expect(githubEntry(item({ kind: "fix_failed", automationId: a }), null).retry).toEqual({ owner: "acme", repo: "app", number: 4, automationId: a });
    // Not known on the ledger row: the route picks the repository's automation.
    expect(githubEntry(item({ kind: "conflict" }), null).retry).toEqual({ owner: "acme", repo: "app", number: 4 });
  });

  it("every waiting entry has something to do in the app besides opening it (#153)", () => {
    const loop = (waitingOn: "owner" | "ci" | "fix", ci?: GithubQueueItem["ci"]) =>
      item({ kind: "loop", loop: { waitingOn, round: { used: 1, of: 3 }, tries: null, ci: null, lastStop: { reason: "harness_error", message: "That agent does not exist.", at: new Date() } }, ...(ci ? { ci } : {}) });
    const entries = [
      item({ kind: "question", question: { text: "Which?", options: ["A"], recommended: null } }),
      item({ kind: "answered", count: 1, reason: "daily_cap" }),
      item({ kind: "ready" }),
      item({ kind: "fix" }),
      item({ kind: "fix_failed" }),
      item({ kind: "rounds" }),
      item({ kind: "conflict" }),
      loop("owner"),
      loop("ci", { state: "unknown", unread: [] }),
      loop("fix"),
    ].map((i) => githubEntry(i, null));
    const waiting = entries.filter((e) => e.state === "waiting");
    expect(waiting).toHaveLength(9);
    for (const e of waiting) expect(e.actions.some((a) => a !== "open")).toBe(true);
    // A loop under way decides nothing.
    expect(entries.at(-1)).toMatchObject({ state: "in_progress", actions: ["open"] });
  });

  it("a plugin that is off gives no entries, and the rest of the queue still shows", async () => {
    const off = githubSource(() => Promise.reject(new Error("Switch on the GitHub plugin first.")));
    const other: QueueSource = { name: "x", entries: () => Promise.resolve([]) };
    const space = { id: randomUUID(), schemaName: "s", slug: "s", timezone: "UTC" };
    expect(await createReviewQueue([other, off]).list(space)).toEqual([]);
    const throws = githubSource(() => {
      throw new Error("Switch on the GitHub plugin first.");
    });
    expect(await createReviewQueue([other, throws]).list(space)).toEqual([]);
    expect(await githubSource(() => Promise.resolve([])).entries(space)).toEqual([]);
  });
});

describe.skipIf(!reachable)("github entries in a space", () => {
  let db: TestDb;
  let t: Crew;
  beforeAll(async () => {
    db = await openTestDb();
    t = await startCrew({ space: await db.space() });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("are named after their automation and linked to its run", async () => {
    const a = await createAutomation(t.space, { name: "Review and fix issues · acme/app" });
    const fired = await fireAutomation(t.space, {
      automationId: a.id,
      triggerType: "manual",
      triggerKey: "github-queue-test",
    });
    const { automation, run } = { automation: a, run: fired!.run };
    const ready = item({ kind: "ready", automationId: automation.id, automationRunId: run.id, fixed: 1, decisions: 0, checks: null });
    const list = await createReviewQueue([githubSource(() => Promise.resolve([ready]))]).list(t.space);
    expect(list).toEqual([
      expect.objectContaining({
        id: `github:${ready.id}`,
        from: expect.objectContaining({ kind: "automation", label: "Review and fix issues · acme/app" }),
        link: `/automations/${automation.id}/runs/${run.id}`,
        url: PR,
        details: expect.arrayContaining([{ label: "Checks", value: "None ran on this pull request" }]),
      }),
    ]);
    expect(waitingCount(list)).toBe(1);
  });
});
