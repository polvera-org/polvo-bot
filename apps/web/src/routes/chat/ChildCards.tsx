import type { ChildNoteCard } from "@polvo/shared";
import { ArrowUpRightIcon } from "@phosphor-icons/react/dist/csr/ArrowUpRight";
import { GitMergeIcon } from "@phosphor-icons/react/dist/csr/GitMerge";
import { ListChecksIcon } from "@phosphor-icons/react/dist/csr/ListChecks";
import { AgentAvatar, Icon, StatusPill } from "@polvo/ui";
import { Link } from "react-router";

import { useChildren, type Child } from "../../api";
import { childStatus, diffWords, filesWords, noteLine } from "../../lib/children";
import { markdownToPlain } from "../../lib/plainText";
import { useChatEnv } from "./env";
import type { ChildPart } from "./run";

import "./children.css";

/**
 * What a lead did with its children, in the run that did it. Each is one printed row that is a
 * link to the child's chat (or to the review queue), like a hand-off: the face or mark says what
 * happened, the words say it again.
 */
export function ChildPartCard({ part }: { part: ChildPart }) {
  const env = useChatEnv();
  switch (part.event) {
    case "started": {
      const child = env.lookOf(part.agentId);
      return (
        <Link
          className="handoff child-card"
          to={`/chat/${part.childThreadId}`}
          aria-label={`Open ${child.name}'s chat: ${part.title}`}
          data-testid="child-started-card"
          data-state="working"
        >
          <AgentAvatar seed={child.seed} size={44} state="working" />
          <span className="handoff__text">
            <span className="handoff__title polvo-label">
              Started {child.name}
              {part.childKind === "independent"
                ? " · its own pull request"
                : part.childKind === "scratch"
                  ? " · no folder"
                  : ""}
            </span>
            <span className="handoff__task">{part.title}</span>
            {part.branch ? <span className="child-card__meta">{part.branch}</span> : null}
          </span>
          <Icon icon={ArrowUpRightIcon} size={16} className="handoff__go" />
        </Link>
      );
    }
    case "merged":
      return (
        <Link
          className="handoff child-card"
          to={`/chat/${part.childThreadId}`}
          aria-label={`Merged: ${part.title}. Open its chat`}
          data-testid="child-merged-card"
          data-state="done"
        >
          <span className="child-card__mark" aria-hidden="true">
            <Icon icon={GitMergeIcon} size={22} />
          </span>
          <span className="handoff__text">
            <span className="handoff__title polvo-label">Merged into this chat</span>
            <span className="handoff__task">{part.title}</span>
            <span className="child-card__meta">
              {filesWords(part.files)} · {diffWords(part.additions, part.deletions)} ·{" "}
              {part.sha.slice(0, 7)}
            </span>
          </span>
          <Icon icon={ArrowUpRightIcon} size={16} className="handoff__go" />
        </Link>
      );
    case "review":
      return (
        <Link
          className="handoff child-card"
          to="/review"
          aria-label={`Waiting for your review: ${part.title}. Open the review queue`}
          data-testid="child-review-card"
          data-state="needs"
        >
          <span className="child-card__mark child-card__mark--needs" aria-hidden="true">
            <Icon icon={ListChecksIcon} size={22} />
          </span>
          <span className="handoff__text">
            <span className="handoff__title polvo-label">
              {part.pullRequest ? "Pull request to tick off" : "Needs your review"}
            </span>
            <span className="handoff__task">{part.title}</span>
            <StatusPill tone="needs">
              {filesWords(part.files)} · {part.lines.toLocaleString("en-US")} lines
            </StatusPill>
          </span>
          <Icon icon={ArrowUpRightIcon} size={16} className="handoff__go" />
        </Link>
      );
  }
}

/**
 * News about the lead's children that came while nobody was running: a report, a review decision,
 * a pull request. One card, a line per child; its text is what the lead's model read, not shown.
 *
 * A note is history, but a row about a child that is still open shows where it is now (#663): a
 * child stopped at a limit, restarted by the lead, still reads "Failed" otherwise. The live list
 * the chat already polls says it; a closed child keeps what its note recorded, and so does one the
 * list does not know. The summary never changes: it is the report the lead read.
 */
export function ChildNoteView({ note }: { note: ChildNoteCard }) {
  const env = useChatEnv();
  const children = useChildren(env.threadId);
  const liveOf = (childId: string): Child | undefined =>
    children.data?.find((c) => c.id === childId && !c.closed);
  return (
    <section className="child-note" aria-label="About this chat's children" data-testid="child-note">
      <p className="child-note__head polvo-label">From the children</p>
      <ul className="child-note__list" role="list">
        {note.entries.map((e) => {
          const who = env.lookOf(e.agentId);
          const live = liveOf(e.childId);
          const state = live?.state ?? e.state;
          const status = childStatus(state, {
            queueAhead: live?.queueAhead ?? null,
            reviewItemId: live?.reviewItemId,
          });
          return (
            <li key={`${e.childId}:${e.state}`}>
              <Link className="child-note__row" to={`/chat/${e.childThreadId}`}>
                <AgentAvatar seed={who.seed} size={32} />
                <span className="child-note__text">
                  <span className="child-note__line">{noteLine(e.title, state)}</span>
                  {e.summary ? (
                    <span className="child-note__summary">{markdownToPlain(e.summary)}</span>
                  ) : null}
                </span>
                <StatusPill tone={status.tone} icon={null}>
                  {status.label}
                </StatusPill>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
