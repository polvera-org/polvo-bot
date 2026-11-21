import type { ProposalDto } from "@polvo/shared";

import { mockTextVersion, type ProposalRow } from "../domains/proposals";
import { fid } from "../ids";
import { AGENT, ago, K, SPACE, WORKSPACE } from "./ids";
import { CHAT, CHILD, CHILD_CHAT } from "./orchestration";

/**
 * Pull request proposals in polvera (pr-proposals design 2.2), on Lesson Writer's two lead chats:
 *
 * - **Chapter 4 sprint**: a stack of two, both proposed. The bottom one is the chat's own branch
 *   into `main`; on top of it, "Tighten the chapter 4 exercises" (a stacked child) goes into the
 *   bottom one's branch. "Approve stack" sends both.
 * - **Book build checks**: the chat's own, which failed to go out; an independent child's that is
 *   open with new commits to send; and "Cache the book's images", stacked on the chat's earlier
 *   proposal, whose pull request was closed without merging, so it is blocked.
 *
 * The texts are an agent's: one description carries a markdown link, which the app must print as
 * plain text.
 */

const p = (n: number) => fid(K.misc, 7_300_000 + n);

export const PROPOSAL = {
  sprint: p(1),
  exercises: p(2),
  checksEarlier: p(3),
  images: p(4),
  citations: p(5),
  checks: p(6),
};

const sha = (seed: string) => seed.repeat(40).slice(0, 40);

const base = (
  o: Pick<ProposalDto, "id" | "leadThreadId" | "source" | "branch" | "title" | "body" | "state"> &
    Partial<ProposalDto> & { minutesAgo: number },
): ProposalRow => {
  const { minutesAgo, ...rest } = o;
  const row: ProposalRow = {
    spaceId: SPACE.polvera,
    childId: null,
    parentId: null,
    workspaceId: WORKSPACE.polBook,
    workspaceName: "book",
    remoteBranch: o.branch.replace(/^agent\//, "polvo/"),
    baseKind: "folder",
    baseBranch: "main",
    tipSha: sha("4c1e"),
    baseSha: sha("9a07"),
    files: 1,
    lines: 10,
    reasons: [],
    draft: false,
    proposedBy: "agent",
    textBy: "agent",
    unpushed: false,
    remoteAhead: false,
    prUrl: null,
    prNumber: null,
    error: null,
    note: null,
    createdAt: ago(0, 0, minutesAgo),
    updatedAt: ago(0, 0, minutesAgo),
    decidedAt: null,
    textVersion: "",
    ...rest,
  };
  return { ...row, textVersion: mockTextVersion(row) };
};

const lesson = (threadId: string, title: string) => ({
  threadId,
  title,
  agentId: AGENT.polLesson,
  agentName: "Lesson Writer",
});

export function proposals(): ProposalRow[] {
  return [
    base({
      id: PROPOSAL.sprint,
      leadThreadId: CHAT.leadSprint,
      source: lesson(CHAT.leadSprint, "Chapter 4 sprint"),
      branch: "agent/chapter-4-sprint",
      title: "Chapter 4: proofreading, glossary and image paths",
      body: [
        "Gets chapter 4 ready for Friday.",
        "",
        "- 14 typos fixed, six sentences over 25 words split",
        "- 14 image paths point at the new folder",
        "- Chapter 2 follows the four beats",
        "",
        "Every picture loads in the preview.",
      ].join("\n"),
      files: 10,
      lines: 277,
      state: "proposed",
      minutesAgo: 25,
    }),
    base({
      id: PROPOSAL.exercises,
      leadThreadId: CHAT.leadSprint,
      source: {
        threadId: CHILD_CHAT.exercises,
        title: "Tighten the chapter 4 exercises",
        agentId: AGENT.polReview,
        agentName: "Reviewer",
      },
      childId: CHILD.exercises,
      parentId: PROPOSAL.sprint,
      branch: "agent/tighten-the-chapter-4-exercis",
      remoteBranch: "polvo/tighten-the-chapter-4-exercises",
      baseKind: "stack",
      baseBranch: "polvo/chapter-4-sprint",
      tipSha: sha("7be2"),
      baseSha: sha("4c1e"),
      title: "Chapter 4 exercises: one right answer each",
      body: [
        "Every exercise in chapter 4 has one right answer and a worked solution.",
        "",
        "See [the answer key](https://example.com/answer-key) for the reasoning.",
      ].join("\n"),
      files: 2,
      lines: 76,
      state: "proposed",
      minutesAgo: 24,
    }),
    base({
      id: PROPOSAL.checksEarlier,
      leadThreadId: CHAT.leadChecks,
      source: lesson(CHAT.leadChecks, "Book build checks"),
      branch: "agent/book-build-checks",
      title: "Book build: link check",
      body: "Adds a link check to the book's build.",
      files: 3,
      lines: 66,
      state: "closed",
      proposedBy: "owner",
      textBy: "owner",
      prUrl: "https://github.com/example/book/pull/40",
      prNumber: 40,
      decidedAt: ago(0, 23, 0),
      minutesAgo: 24 * 60,
    }),
    base({
      id: PROPOSAL.images,
      leadThreadId: CHAT.leadChecks,
      source: {
        threadId: CHILD_CHAT.images,
        title: "Cache the book's images",
        agentId: AGENT.polReview,
        agentName: "Reviewer",
      },
      childId: CHILD.images,
      parentId: PROPOSAL.checksEarlier,
      branch: "agent/cache-the-book-s-images",
      baseKind: "stack",
      baseBranch: "polvo/book-build-checks",
      tipSha: sha("e5d0"),
      title: "Cache the resized images between builds",
      body: "Keeps resized images between builds, so a build that changes no picture skips them.",
      files: 2,
      lines: 31,
      state: "blocked",
      note: "The pull request under it was closed without merging.",
      minutesAgo: 20 * 60,
    }),
    base({
      id: PROPOSAL.citations,
      leadThreadId: CHAT.leadChecks,
      source: {
        threadId: CHILD_CHAT.pullRequest,
        title: "Update the citation style guide",
        agentId: AGENT.polResearch,
        agentName: "Researcher",
      },
      childId: CHILD.pullRequest,
      branch: "agent/update-the-citation-style-g",
      remoteBranch: "polvo/update-the-citation-style-guide",
      tipSha: sha("31f8"),
      title: "Citation style guide in the publisher's format",
      body: "One example per kind of source, in the publisher's format.",
      files: 1,
      lines: 60,
      state: "open",
      // The owner asked for it; the text is the agent's writeup.
      proposedBy: "owner",
      unpushed: true,
      prUrl: "https://github.com/example/book/pull/42",
      prNumber: 42,
      decidedAt: ago(0, 23, 50),
      minutesAgo: 24 * 60,
    }),
    base({
      id: PROPOSAL.checks,
      leadThreadId: CHAT.leadChecks,
      source: lesson(CHAT.leadChecks, "Book build checks"),
      branch: "agent/book-build-checks",
      remoteBranch: "polvo/book-build-checks-2",
      tipSha: sha("b8a3"),
      title: "Book build: link check and image cache",
      body: "Adds a link check to the book's build and keeps resized images between builds.",
      files: 5,
      lines: 97,
      reasons: ["ci"],
      state: "failed",
      error: "GitHub refused the push: the key for this folder cannot write to example/book.",
      decidedAt: ago(0, 1, 0),
      minutesAgo: 90,
    }),
  ];
}
