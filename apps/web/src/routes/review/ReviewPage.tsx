import { ArrowLeftIcon } from "@phosphor-icons/react/dist/csr/ArrowLeft";
import { ArrowRightIcon } from "@phosphor-icons/react/dist/csr/ArrowRight";
import { ArrowUpRightIcon } from "@phosphor-icons/react/dist/csr/ArrowUpRight";
import { ListChecksIcon } from "@phosphor-icons/react/dist/csr/ListChecks";
import { waitsOnOwner } from "@polvo/shared";
import { AgentAvatar, Button, Icon, ScrollArea, SegmentedControl, StatusPill } from "@polvo/ui";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";

import { useReview, type QueueEntry, type QueueKind } from "../../api";
import { PageScaffold } from "../../components/PageScaffold";
import { QueryView } from "../../components/QueryView";
import { useAgentLook } from "../../lib/agents";
import { formatStamp, relativeDay } from "../../lib/dates";
import { safeHref } from "../../lib/links";
import { Actions, ProposalEntry } from "./actions";

import "./review.css";

/**
 * Route `/review`: the one queue of everything that waits on the owner (design 2.9). An agent's
 * or an automation's approval, a child's merge past a limit, a lead's child that finished with
 * changes, an independent child's pull request, a pull request proposal (with the same card and
 * buttons as in its lead's chat), a pull request to tick off, and what the GitHub plugin's review
 * loop leaves on GitHub (a question in its thread, a pull request ready to merge, a fix to merge or
 * that failed its checks; read-only, they link out). Each entry says what it is, where it came
 * from, what yes does, and carries its own decisions; they go to the route of its kind. The server
 * orders it: what holds a run first.
 *
 * Two ways to go through it: the list, and one by one (`?focus=<entry id>`), where deciding an
 * entry moves on to the next and Previous / Next (or the arrow keys) step through.
 */
export function ReviewPage() {
  const review = useReview();
  return (
    <PageScaffold
      title="Review"
      description="Everything that waits on you: approvals, merges and pull requests. Nothing here goes ahead until you say so."
    >
      <QueryView
        query={review}
        label="the review queue"
        isEmpty={(d) => d.entries.length === 0}
        empty={{
          icon: <Icon icon={ListChecksIcon} size={40} />,
          title: "Nothing waits on you",
          description:
            "An agent's or an automation's request for your OK, a helper's merge that is past a limit or touches a sensitive file, a helper that finished with changes, and a pull request to open or tick off all wait here for you.",
        }}
      >
        {(d) => <Queue entries={d.entries} count={d.count} />}
      </QueryView>
    </PageScaffold>
  );
}

/** Waits on the owner (what `count` counts): something to decide, or to settle on GitHub. */
const decidable = (e: QueueEntry) => waitsOnOwner(e);

/** Typing in a field or answering a dialog: the arrow keys are theirs. */
function keysBusy(target: EventTarget | null): boolean {
  if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return true;
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) ||
    target.closest('[role="radiogroup"]') !== null
  );
}

function Queue({ entries, count }: { entries: QueueEntry[]; count: number }) {
  const [params, setParams] = useSearchParams();
  const focus = params.get("focus");
  const setFocus = (id: string | null) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        if (id) next.set("focus", id);
        else next.delete("focus");
        return next;
      },
      { replace: true },
    );
  // Where the focused entry was. Once it leaves the queue (decided here or elsewhere), the entry
  // that moved up into its place is the next one, and the address follows it.
  const [last, setLast] = useState(0);
  const found = focus === null ? -1 : entries.findIndex((e) => e.id === focus);
  if (found >= 0 && found !== last) setLast(found);
  const at = found >= 0 ? found : Math.max(0, Math.min(last, entries.length - 1));
  const one = focus !== null;
  const current = one ? entries[at] : undefined;
  const moved = one && found < 0 && current ? current.id : null;
  useEffect(() => {
    if (moved) setFocus(moved);
  });

  const step = (by: 1 | -1) => {
    const next = entries[at + by];
    if (next) setFocus(next.id);
  };
  // After a decision: the next entry still waiting on the owner, after this one first.
  const advance = (decided: string) => {
    const i = entries.findIndex((e) => e.id === decided);
    const rest = [...entries.slice(i + 1), ...entries.slice(0, Math.max(0, i))];
    const next = rest.find(decidable) ?? rest[0];
    if (next) setFocus(next.id);
  };

  // The arrow keys (and j / k) step through, one by one only.
  useEffect(() => {
    if (!one) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || keysBusy(event.target)) return;
      const by = ({ ArrowRight: 1, j: 1, ArrowLeft: -1, k: -1 } as const)[
        event.key as "ArrowRight" | "j" | "ArrowLeft" | "k"
      ];
      if (by === undefined) return;
      event.preventDefault();
      step(by);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div className="review-queue">
      <div className="review-queue__bar">
        <p className="review-queue__count" data-testid="review-count">
          {count === 0
            ? "Nothing waits on you"
            : count === 1
              ? "1 waits on you"
              : `${count} wait on you`}
        </p>
        <SegmentedControl
          aria-label="View"
          size="sm"
          value={one ? "one" : "list"}
          onValueChange={(v) =>
            setFocus(v === "one" ? ((entries.find(decidable) ?? entries[0])?.id ?? null) : null)
          }
          options={[
            { value: "list", label: "List" },
            { value: "one", label: "One by one" },
          ]}
        />
      </div>

      {one && current ? (
        <section className="review-one" aria-label="One by one">
          <div className="review-one__nav">
            <span className="review-one__where" aria-live="polite">
              {at + 1} of {entries.length}
            </span>
            <Button
              variant="secondary"
              size="sm"
              leadingIcon={<Icon icon={ArrowLeftIcon} size={14} />}
              disabled={at === 0}
              onClick={() => step(-1)}
            >
              Previous
            </Button>
            <Button
              variant="secondary"
              size="sm"
              trailingIcon={<Icon icon={ArrowRightIcon} size={14} />}
              disabled={at >= entries.length - 1}
              onClick={() => step(1)}
            >
              Next
            </Button>
          </div>
          <ol className="review-list" aria-label="Waiting for your decision">
            <QueueItem key={current.id} entry={current} onDecided={() => advance(current.id)} />
          </ol>
        </section>
      ) : (
        <ol className="review-list" aria-label="Waiting for your decision">
          {entries.map((e) => (
            <QueueItem key={e.id} entry={e} />
          ))}
        </ol>
      )}
    </div>
  );
}

/** What kind of thing it is, as the entry's first line says it. */
const KIND_WORDS: Record<QueueKind, string> = {
  approval: "Needs your OK",
  merge: "Merge past a limit",
  ready_child: "Ready to merge",
  child_pr: "Ready for a pull request",
  proposal: "Pull request proposal",
  pr_tick: "Pull request to tick off",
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

/** The pill: a problem in flame, work already under way in sky, else lime (it waits on you). */
function EntryState({ entry }: { entry: QueueEntry }) {
  if (entry.problem) return <StatusPill tone="failed">{entry.problem}</StatusPill>;
  if (entry.state === "in_progress") return <StatusPill tone="working">In progress</StatusPill>;
  if (entry.blocking)
    return (
      <StatusPill tone="needs" data-testid="review-blocking">
        {entry.from.kind === "automation" ? "Holding an automation" : "Holding a run"}
      </StatusPill>
    );
  return <StatusPill tone="needs">Needs you</StatusPill>;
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

/** One entry, printed on the page: what it is, where from, what yes does, its facts, its buttons. */
function QueueItem({ entry, onDecided }: { entry: QueueEntry; onDecided?: () => void }) {
  const look = useAgentLook();
  const agent = entry.from.agentId ? look(entry.from.agentId) : null;
  const titleId = `review-${entry.id.replace(/[^a-zA-Z0-9-]/g, "-")}`;
  const classes = [
    "review-item",
    entry.blocking ? "review-item--blocking" : "",
    entry.problem ? "review-item--problem" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <li
      className={classes}
      data-testid="review-entry"
      data-kind={entry.kind}
      aria-labelledby={titleId}
    >
      <div className="review-item__head">
        {/* No character on an approval: it is a consent surface. */}
        {agent && entry.kind !== "approval" ? <AgentAvatar seed={agent.seed} size={40} /> : null}
        <div className="review-item__what">
          <p className="review-item__kind polvo-label">
            {KIND_WORDS[entry.kind]} · {relativeDay(entry.since)}
          </p>
          <h2 className="review-item__title" id={titleId}>
            {entry.title}
          </h2>
          <p className="review-item__by">
            {fromWords(entry.from)}
            {entry.expiresAt ? ` · answer by ${formatStamp(entry.expiresAt)}` : ""}
          </p>
        </div>
        <EntryState entry={entry} />
      </div>

      <div className="review-item__body">
        <p className="review-item__asks">{entry.asks}</p>
        {entry.kind === "proposal" ? (
          <ProposalEntry
            entry={entry}
            onDecided={onDecided}
            fallback={<Facts details={entry.details} />}
          />
        ) : (
          <Facts details={entry.details} />
        )}
        <p className="review-item__links">
          <EntryLinks entry={entry} />
        </p>
        <Actions entry={entry} onDecided={onDecided} />
      </div>
    </li>
  );
}

/**
 * Where the entry opens. A `github` entry opens its page on GitHub (the thread, the fix pull
 * request, the pull request), and its run in the app when it has one; anything else, its `link`.
 */
function EntryLinks({ entry }: { entry: QueueEntry }) {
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
          {entry.kind === "github" ? "Open the run" : openWords(entry)} <Icon icon={ArrowUpRightIcon} size={14} />
        </Link>
      ) : null}
    </>
  );
}

/** What a `github` entry opens on GitHub, in words. */
function githubWords(entry: QueueEntry): string {
  if (entry.url?.includes("#discussion_r")) return "Open the thread on GitHub";
  if (entry.details.some((d) => d.label === "Fix pull request" && d.value === entry.url)) return "Open the fix on GitHub";
  return "Open on GitHub";
}

/** Where `link` goes, in words. */
function openWords(entry: QueueEntry): string {
  if (entry.from.kind === "automation") return "Open the automation";
  if (entry.kind === "approval") return "Open the chat";
  return "Open the lead's chat";
}
