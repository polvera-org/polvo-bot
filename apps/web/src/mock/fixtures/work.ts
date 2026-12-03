import type { EgressRefusal, RunEgressDto, SessionWorkDto } from "@polvo/shared";

import type { ChildRow } from "../domains/orchestration";
import type { RunEgressRow, SessionWorkRow, WorkLoopGoalsRow } from "../domains/work";
import type { RunRow, ThreadRow } from "../types";
import { ago, SPACE, WORKSPACE } from "./ids";
import { CHAT, CHILD, CHILD_CHAT } from "./orchestration";

/**
 * The agent's computer in polvera (agent-computer design 8.5, 10), on Lesson Writer's two lead
 * chats:
 *
 * - **Chapter 4 sprint**: its own branch with an open pull request, passing checks and one commit
 *   not pushed yet; the exercises child's draft pull request with checks running; the proofreading
 *   child pushed under another prefix and rewrote its history, checks not readable.
 * - **Book build checks**: its own pull request, merged; a helper with two commits and nothing on
 *   GitHub yet.
 *
 * Network: the runs of those chats reached GitHub and npm; a few connections were refused.
 */

const sha = (seed: string) => seed.repeat(40).slice(0, 40);
const remote = (child: ChildRow | undefined) => child?.branch?.replace(/^agent\//, "polvo/") ?? null;

export function work(threads: readonly ThreadRow[], children: readonly ChildRow[]): SessionWorkRow[] {
  const sessionOf = (id: string) => threads.find((t) => t.id === id)?.currentSessionId ?? null;
  const childOf = (id: string) => children.find((c) => c.id === id);
  const row = (
    threadId: string,
    o: Partial<SessionWorkDto> & Pick<SessionWorkDto, "remoteBranch">,
  ): SessionWorkRow | null => {
    const sessionId = sessionOf(threadId);
    if (!sessionId) return null;
    return {
      id: sessionId,
      spaceId: SPACE.polvera,
      sessionId,
      threadId,
      workspaceId: WORKSPACE.polBook,
      workspaceName: "book",
      remoteSha: o.remoteBranch ? sha("5d2a") : null,
      tipSha: sha("5d2a"),
      unpushed: 0,
      outsidePrefix: false,
      pr: null,
      checks: { state: "unknown", url: null },
      rewrittenAt: null,
      seenAt: ago(0, 0, 2),
      ...o,
    };
  };
  const exercises = remote(childOf(CHILD.exercises));
  return [
    row(CHAT.leadSprint, {
      remoteBranch: "polvo/chapter-4-sprint",
      tipSha: sha("7e31"),
      unpushed: 1,
      pr: {
        number: 42,
        url: "https://github.com/polvera/book/pull/42",
        state: "open",
        draft: false,
        title: "Chapter 4: proofreading, glossary and image paths",
        base: "main",
      },
      checks: { state: "passing", url: "https://github.com/polvera/book/pull/42/checks" },
    }),
    row(CHILD_CHAT.exercises, {
      remoteBranch: exercises,
      pr: {
        number: 43,
        url: "https://github.com/polvera/book/pull/43",
        state: "open",
        draft: true,
        title: "Chapter 4 exercises: one right answer each",
        base: "polvo/chapter-4-sprint",
      },
      checks: { state: "running", url: "https://github.com/polvera/book/pull/43/checks" },
    }),
    row(CHILD_CHAT.reported, {
      remoteBranch: "proofread/chapter-4",
      outsidePrefix: true,
      rewrittenAt: ago(0, 1, 10),
    }),
    row(CHAT.leadChecks, {
      remoteBranch: "polvo/book-build-checks",
      pr: {
        number: 38,
        url: "https://github.com/polvera/book/pull/38",
        state: "merged",
        draft: false,
        title: "Check the book builds on every push",
        base: "main",
      },
      checks: { state: "passing", url: null },
    }),
    row(CHILD_CHAT.failed, { remoteBranch: null, unpushed: 2 }),
  ].filter((r): r is SessionWorkRow => r !== null);
}

type Host = Pick<RunEgressDto, "host" | "port" | "connects"> & { reason?: EgressRefusal };

/** What a computer run reaches: the code host, the package registry, and now and then a refusal. */
const HOSTS: Host[] = [
  { host: "github.com", port: 443, connects: 14 },
  { host: "api.github.com", port: 443, connects: 9 },
  { host: "registry.npmjs.org", port: 443, connects: 63 },
  { host: "objects.githubusercontent.com", port: 443, connects: 4 },
  { host: "169.254.169.254", port: 80, connects: 2, reason: "private_address" },
  { host: "localhost", port: 5432, connects: 1, reason: "local_name" },
  { host: "smtp.example.com", port: 25, connects: 3, reason: "port" },
];

export function runEgress(runs: readonly RunRow[], threads: readonly ThreadRow[]): RunEgressRow[] {
  const sessions = new Set(
    [CHAT.leadSprint, CHAT.leadChecks, CHILD_CHAT.exercises]
      .map((id) => threads.find((t) => t.id === id)?.currentSessionId)
      .filter((id): id is string => !!id),
  );
  const out: RunEgressRow[] = [];
  runs
    .filter((r) => sessions.has(r.sessionId))
    .forEach((run, i) => {
      const at = run.startedAt ?? run.createdAt;
      const end = run.finishedAt ?? at;
      // Every run reaches GitHub; refusals only on some, so the filter has something to show.
      HOSTS.filter((h, k) => !h.reason || k % 3 === i % 3).forEach((h, k) => {
        const allowed = !h.reason;
        out.push({
          id: `${run.id}:${h.host}:${h.port}:${allowed}`,
          spaceId: run.spaceId,
          runId: run.id,
          host: h.host,
          port: h.port,
          allowed,
          reason: h.reason ?? null,
          connects: Math.max(1, h.connects - ((i + k) % 3)),
          firstAt: at,
          lastAt: end,
        });
      });
    });
  return out;
}

/**
 * The Work loop's goals in polvera: two agreed with the lead, the book's sprint. The other spaces
 * have no `work-loop.md`, so their Work loop page asks for goals.
 */
export function workLoopGoals(): WorkLoopGoalsRow[] {
  return [
    {
      id: SPACE.polvera,
      spaceId: SPACE.polvera,
      state: "set",
      goals: [
        "Finish chapter 4. Done when: milestone Chapter 4 has no open issues",
        "Print-ready PDF build. Done when: #31 closed",
      ],
      modifiedAt: ago(1, 3),
    },
  ];
}
