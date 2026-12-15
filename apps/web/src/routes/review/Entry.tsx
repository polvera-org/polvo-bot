import { ArrowUpRightIcon } from "@phosphor-icons/react/dist/csr/ArrowUpRight";
import { WarningCircleIcon } from "@phosphor-icons/react/dist/csr/WarningCircle";
import { AgentAvatar, Button, Card, Icon, ScrollArea, StatusPill } from "@polvo/ui";
import { Link } from "react-router";

import type { QueueEntry, QueueKind } from "../../api";
import { useAgentLook } from "../../lib/agents";
import { formatStamp, relativeDay } from "../../lib/dates";
import { safeHref } from "../../lib/links";
import { Actions, ProposalEntry } from "./actions";
import { ChangeProposalEntry } from "./ChangeProposalEntry";

/* One entry of the review queue, as the list and one by one both draw it. */

/** What kind of thing it is, as the entry's first line says it. */
const KIND_WORDS: Record<QueueKind, string> = {
  approval: "Needs your OK",
  merge: "Merge past a limit",
  // No entry of this kind is made any more (its engine source is gone, #650); the kind stays
  // until the web drops it.
  proposal: "Pull request proposal",
  change: "Proposed change",
  pr_tick: "Open pull request",
  github: "On GitHub",
};

/** Where it came from, in words. */
function fromWords(from: QueueEntry["from"]): string {
  switch (from.kind) {
    case "chat":
      return `From the chat ${from.label}`;
    case "routine":
      return `From the routine ${from.label}`;
    case "child":
      return `From the helper ${from.label}`;
    case "automation":
      return `From the automation ${from.label}`;
  }
}

/**
 * The pill: a problem in flame, work already under way in sky, else lime (it waits on you). It is a
 * short state beside the title; a problem's sentence is a line of the body (`ProblemLine`), never
 * the pill: a sentence there takes the row's width and squeezes the title to a word (#386).
 */
function EntryState({ entry }: { entry: QueueEntry }) {
  if (entry.problem) return <StatusPill tone="failed">Stuck</StatusPill>;
  if (entry.state === "in_progress")
    return (
      <StatusPill tone="working">
        {entry.kind === "pr_tick" ? "Waiting for a merge" : "In progress"}
      </StatusPill>
    );
  if (entry.blocking)
    return (
      <StatusPill tone="needs" data-testid="review-blocking">
        {entry.from.kind === "automation" ? "Holding an automation" : "Holding a run"}
      </StatusPill>
    );
  return <StatusPill tone="needs">Needs you</StatusPill>;
}

/** What went wrong, in flame, on its own line above what the entry asks. */
function ProblemLine({ problem }: { problem: string | null }) {
  if (!problem) return null;
  return (
    <p className="review-item__problem">
      <Icon icon={WarningCircleIcon} size={16} />
      <span>{problem}</span>
    </p>
  );
}

/** A fact long enough to need lines of its own (a pull request's description, notes). */
const isLong = (value: string) => value.includes("\n") || value.length > 240;

/** Facts whose value is a page on GitHub: shown as a link out. */
const LINKED = new Set(["Pull request", "Fix pull request"]);

/** The entry's facts: hairline rows, a small label and the value. A long value scrolls in place. */
function Facts({ details }: { details: QueueEntry["details"] }) {
  if (details.length === 0) return null;
  return (
    <dl className="review-facts">
      {details.map((d) => {
        const href = LINKED.has(d.label) ? safeHref(d.value) : undefined;
        return (
          <div key={d.label}>
            <dt>{d.label}</dt>
            <dd>
              {href ? (
                <a className="review-link" href={href} target="_blank" rel="noreferrer">
                  {d.value}
                </a>
              ) : isLong(d.value) ? (
                <ScrollArea
                  maxHeight={220}
                  className="review-facts__long"
                  tabIndex={0}
                  role="region"
                  aria-label={d.label}
                >
                  {d.value}
                </ScrollArea>
              ) : (
                d.value
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

/**
 * One entry: what it is, where from, what yes does, its facts, its buttons. In the list it is
 * printed on the page; one by one (`focused`) it is the one thing waiting on a yes or a no, in the
 * consent card, with Skip beside its links.
 */
export function QueueItem({
  entry,
  onDecided,
  focused = false,
  onSkip,
}: {
  entry: QueueEntry;
  onDecided?: () => void;
  focused?: boolean;
  /** One by one: move on without deciding. Absent when nothing else waits. */
  onSkip?: () => void;
}) {
  const look = useAgentLook();
  const agent = entry.from.agentId ? look(entry.from.agentId) : null;
  const titleId = `review-${entry.id.replace(/[^a-zA-Z0-9-]/g, "-")}`;
  const classes = [
    "review-item",
    focused ? "review-item--focused" : "",
    entry.blocking ? "review-item--blocking" : "",
    entry.problem ? "review-item--problem" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const content = (
    <>
      <div className="review-item__head">
        {/* No character on an approval: it is a consent surface. */}
        {agent && entry.kind !== "approval" && entry.kind !== "change" ? (
          <AgentAvatar seed={agent.seed} size={focused ? 42 : 40} />
        ) : null}
        <div className="review-item__what">
          <p className="review-item__kind polvo-label">
            {KIND_WORDS[entry.kind]} · {relativeDay(entry.since)}
          </p>
          <h2 className="review-item__title" id={titleId}>
            {entry.title}
          </h2>
          <p className="review-item__by">
            {entry.kind === "change"
              ? `Proposed by ${agent?.name ?? "a deleted agent"}`
              : fromWords(entry.from)}
            {entry.expiresAt ? ` · answer by ${formatStamp(entry.expiresAt)}` : ""}
          </p>
        </div>
        <EntryState entry={entry} />
      </div>

      <div className="review-item__body">
        <ProblemLine problem={entry.problem} />
        <p className="review-item__asks">{entry.asks}</p>
        {entry.kind === "change" ? (
          <ChangeProposalEntry
            key={entry.sourceId}
            entry={entry}
            onDecided={onDecided}
            fallback={<Facts details={entry.details} />}
          />
        ) : entry.kind === "proposal" ? (
          <ProposalEntry
            entry={entry}
            onDecided={onDecided}
            fallback={<Facts details={entry.details} />}
          />
        ) : (
          <Facts details={entry.details} />
        )}
        <div className="review-item__links">
          <EntryLinks entry={entry} />
          {focused ? (
            <Button
              variant="ghost"
              size="sm"
              className="review-item__skip"
              trailingIcon={
                <kbd className="review-kbd" aria-hidden="true">
                  S
                </kbd>
              }
              disabled={!onSkip}
              onClick={onSkip}
            >
              Skip
            </Button>
          ) : null}
        </div>
        <Actions entry={entry} onDecided={onDecided} />
      </div>
    </>
  );
  return (
    <li
      className={classes}
      data-testid="review-entry"
      data-kind={entry.kind}
      aria-labelledby={titleId}
    >
      {focused ? (
        <Card variant="consent" className="review-item__card">
          {content}
        </Card>
      ) : (
        content
      )}
    </li>
  );
}

/**
 * Where the entry opens. A `github` entry opens its page on GitHub (the thread, the fix pull
 * request, the pull request), and its run in the app when it has one; anything else, its `link`.
 */
function EntryLinks({ entry }: { entry: QueueEntry }) {
  if (entry.kind === "change" && !entry.from.threadId) return null;
  const out = entry.kind === "github" ? safeHref(entry.url) : undefined;
  const run = entry.link.startsWith("/automations/");
  return (
    <>
      {out ? (
        <a className="review-link" href={out} target="_blank" rel="noreferrer">
          {githubWords(entry)} <Icon icon={ArrowUpRightIcon} size={14} />
        </a>
      ) : null}
      {entry.kind !== "github" || run ? (
        <Link className="review-link" to={entry.link}>
          {entry.kind === "github" ? "Open the run" : openWords(entry)}{" "}
          <Icon icon={ArrowUpRightIcon} size={14} />
        </Link>
      ) : null}
    </>
  );
}

/** What a `github` entry opens on GitHub, in words. */
function githubWords(entry: QueueEntry): string {
  if (entry.url?.includes("#discussion_r")) return "Open the thread on GitHub";
  if (entry.details.some((d) => d.label === "Fix pull request" && d.value === entry.url))
    return "Open the fix on GitHub";
  return "Open on GitHub";
}

/** Where `link` goes, in words. */
function openWords(entry: QueueEntry): string {
  if (entry.from.kind === "automation") return "Open the automation";
  if (entry.kind === "approval" || entry.kind === "change") return "Open the chat";
  return "Open the lead's chat";
}
