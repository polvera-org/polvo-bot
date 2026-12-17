import { ArrowLeftIcon } from "@phosphor-icons/react/dist/csr/ArrowLeft";
import { ArrowRightIcon } from "@phosphor-icons/react/dist/csr/ArrowRight";
import { ListChecksIcon } from "@phosphor-icons/react/dist/csr/ListChecks";
import { SpeakerHighIcon } from "@phosphor-icons/react/dist/csr/SpeakerHigh";
import { SpeakerSlashIcon } from "@phosphor-icons/react/dist/csr/SpeakerSlash";
import { Button, EmptyState, FilterChip, Icon, SegmentedControl } from "@polvo/ui";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";

import { useReview, type QueueEntry, type ReviewDecisionAction } from "../../api";
import { PageScaffold } from "../../components/PageScaffold";
import { QueryView } from "../../components/QueryView";
import { useActiveSpaceId } from "../../state/activeSpace";
import { QueueItem } from "./Entry";
import { useDecisionLog, type DecisionText } from "./history";
import {
  filterCounts,
  matches,
  nextAfterDecision,
  skipTarget,
  splitQueue,
  type QueueFilter,
} from "./queue";
import { Rhythm } from "./Rhythm";
import { playTone, primeSound, setSoundOn, useSoundOn } from "./sound";

import "./review.css";

/**
 * Route `/review`: the one queue of everything that waits on the owner (design 2.9). An agent's
 * or an automation's approval, a child's merge past a limit, a lead's child that finished with
 * changes, an independent child's pull request, a pull request to tick off, and what the GitHub
 * plugin's review loop leaves on GitHub (a question in its thread, a pull request ready to
 * merge, a fix to merge or that failed its checks; read-only, they link out). Each entry says what
 * it is, where it came from, what yes does, and carries its own decisions; they go to the route of
 * its kind. The server orders it: what holds a run first.
 *
 * Above the queue, the owner's rhythm (`Rhythm`): a streak, 16 weeks of decisions as a matrix and
 * this visit's progress, from the decisions taken on this page, kept in the space's database
 * (`history.ts`). A decision plays a short sound, and emptying the queue a chime (`sound.ts`),
 * unless muted.
 *
 * Two ways to go through it: the list, and one by one (`?focus=<entry id>`), where deciding an
 * entry moves on to the next, Previous / Next (or the arrow keys, j / k) step through, and Skip
 * (or S) moves on without deciding. Filter chips narrow either view to one kind. Both walk only
 * what waits on the owner (`waitsOnOwner`, the rule behind `count`); what is decided and being
 * carried out is listed after the queue, under "Under way".
 */
export function ReviewPage() {
  const review = useReview();
  const on = useSoundOn();
  // When this visit to the page began: its progress counts decisions from here.
  const [visitStart] = useState(() => Date.now());
  return (
    <PageScaffold
      title="Review"
      description="Everything that waits on you: approvals, merges and pull requests. Nothing here goes ahead until you say so."
      actions={
        <Button
          variant="ghost"
          size="sm"
          className="review-sound"
          aria-pressed={on}
          title="A short sound when you decide, and a chime when nothing is left"
          leadingIcon={<Icon icon={on ? SpeakerHighIcon : SpeakerSlashIcon} size={16} />}
          onClick={() => {
            setSoundOn(!on);
            if (!on) {
              primeSound();
              playTone("skip");
            }
          }}
        >
          <span className="review-sound__label">Sound</span>
        </Button>
      }
    >
      {/* Any touch of the page lets the sounds play later, when the server has answered. A click
          too: on a touch screen the pointer going down does not count as a gesture, the tap does. */}
      <div
        className="review-page"
        onPointerDownCapture={primeSound}
        onClickCapture={primeSound}
        onKeyDownCapture={primeSound}
      >
        {/* Never "empty" here: the rhythm stays on top, and `ReviewBody` says when nothing waits. */}
        <QueryView
          query={review}
          label="the review queue"
          isEmpty={() => false}
          empty={{ title: "Nothing waits on you" }}
        >
          {(d) => <ReviewBody entries={d.entries} visitStart={visitStart} />}
        </QueryView>
      </div>
    </PageScaffold>
  );
}

/** How long after a decision an emptied queue still earns its chime. */
const CHIME_WINDOW_MS = 15_000;

/**
 * The rhythm on top, then the queue, or the empty state once nothing waits on the owner; then what
 * is under way. Everything on the page counts the same entries: those that wait on the owner.
 */
function ReviewBody({ entries, visitStart }: { entries: QueueEntry[]; visitStart: number }) {
  const spaceId = useActiveSpaceId();
  const { log, status, retry, record } = useDecisionLog(spaceId);
  const [pulse, setPulse] = useState(0);
  const thisVisit = log.filter((d) => d.at >= visitStart).length;
  const { queue, underWay } = splitQueue(entries);
  const waiting = queue.length;
  // Pull requests whose review today's limit for their repo held back (#451): under way, and
  // reviewed after midnight by themselves, so they are only counted here.
  const capped = entries.filter((e) => e.dailyCap).length;

  // The chime: when the queue empties after a decision taken here. Played as the count goes to
  // none, so two quick decisions cannot miss it, and never on the first read of the page.
  const decidedAt = useRef(0);
  const before = useRef(waiting);
  useEffect(() => {
    const was = before.current;
    before.current = waiting;
    if (was > 0 && waiting === 0 && Date.now() - decidedAt.current < CHIME_WINDOW_MS)
      playTone("zero");
  }, [waiting]);

  const decided = (entry: QueueEntry, action: ReviewDecisionAction, text?: DecisionText) => {
    decidedAt.current = Date.now();
    record(entry, action, text);
    setPulse((p) => p + 1);
    // The last one gets the chime instead, once the queue is read again.
    if (waiting > 1) playTone("decided");
  };

  return (
    <div className="review-body">
      <Rhythm
        log={log}
        status={status}
        onRetry={retry}
        count={waiting}
        decidedThisVisit={thisVisit}
        pulse={pulse}
      />
      {capped > 0 ? (
        <p className="review-capped" data-testid="review-daily-cap">
          {capped === 1 ? "1 pull request waits" : `${capped} pull requests wait`} on today's review
          limit for {capped === 1 ? "its" : "their"} repo. Polvo reviews{" "}
          {capped === 1 ? "it" : "them"} after midnight; to review more a day, raise Reviews a day
          in Settings › GitHub.
        </p>
      ) : null}
      {waiting === 0 ? (
        <EmptyState
          icon={<Icon icon={ListChecksIcon} size={40} />}
          title="Nothing waits on you"
          description={
            <>
              {thisVisit > 0
                ? `You decided ${thisVisit === 1 ? "1 thing" : `${thisVisit} things`} on this visit. What comes next waits here.`
                : "An agent's or an automation's request for your OK, a helper's merge that is past a limit or touches a sensitive file, a helper that finished with changes, and a pull request to open or tick off all wait here for you."}
              {underWay.length > 0 ? (
                <>
                  {" "}
                  <span data-testid="review-underway-count">
                    {underWay.length} under way, listed below.
                  </span>
                </>
              ) : null}
            </>
          }
          action={
            thisVisit > 0 ? (
              <Link className="review-link" to="/office">
                Back to Home
              </Link>
            ) : undefined
          }
        />
      ) : (
        <Queue entries={queue} onDecided={decided} />
      )}
      {underWay.length > 0 ? (
        <section className="review-underway" aria-labelledby="review-underway-title">
          <h2 className="review-underway__title polvo-label" id="review-underway-title">
            Under way
          </h2>
          <ol className="review-list">
            {underWay.map((e) => (
              <QueueItem key={e.id} entry={e} />
            ))}
          </ol>
        </section>
      ) : null}
    </div>
  );
}

/**
 * Typing in a field or answering a dialog: the keys are theirs. In a set of options (the view
 * switch, a GitHub answer's choices) and in the matrix the arrow keys move the choice, so only
 * they are left alone.
 */
function keysBusy(target: EventTarget | null, key: string): boolean {
  if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return true;
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) ||
    (key.startsWith("Arrow") &&
      target.closest('[role="radiogroup"], .review-matrix__grid') !== null)
  );
}

/** The queue: only entries that wait on the owner come in here. */
function Queue({
  entries: all,
  onDecided,
}: {
  entries: QueueEntry[];
  onDecided: (entry: QueueEntry, action: ReviewDecisionAction, text?: DecisionText) => void;
}) {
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
  const [filter, setFilter] = useState<QueueFilter | null>(null);
  // An address that comes to point at an entry the filter hides: show every entry again. Only
  // when the address changes: picking a filter moves the address itself, a moment later.
  const [seen, setSeen] = useState(focus);
  if (seen !== focus) {
    setSeen(focus);
    if (filter !== null && focus !== null && all.some((e) => e.id === focus && !matches(e, filter)))
      setFilter(null);
  }
  const entries = all.filter((e) => matches(e, filter));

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

  const first = (list: readonly QueueEntry[]) => list[0]?.id ?? null;
  const step = (by: 1 | -1) => {
    const next = entries[at + by];
    if (next) setFocus(next.id);
  };
  const skip = () => {
    const next = skipTarget(entries, at);
    if (!next) return;
    playTone("skip");
    setFocus(next.id);
  };
  // After a decision: the next entry still waiting on the owner, after this one first.
  const advance = (decided: string) => {
    const next = nextAfterDecision(entries, decided);
    if (next) setFocus(next.id);
  };
  const pickFilter = (next: QueueFilter | null) => {
    setFilter(next);
    if (one) {
      const id = first(all.filter((e) => matches(e, next)));
      if (id) setFocus(id);
    }
  };

  // One by one: the arrow keys (and j / k) step through, S skips.
  useEffect(() => {
    if (!one) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || keysBusy(event.target, event.key))
        return;
      if (event.key === "s" || event.key === "S") {
        event.preventDefault();
        primeSound();
        skip();
        return;
      }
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

  const chips = filterCounts(all);
  return (
    <div className="review-queue">
      <div className="review-queue__bar">
        {chips.length > 0 ? (
          <div className="review-filters" role="group" aria-label="Show only">
            {chips.map((c) => (
              <FilterChip
                key={c.value}
                selected={filter === c.value}
                count={c.count}
                onSelectedChange={(on) => pickFilter(on ? c.value : null)}
              >
                {c.label}
              </FilterChip>
            ))}
          </div>
        ) : null}
        <SegmentedControl
          aria-label="View"
          size="sm"
          className="review-queue__view"
          value={one ? "one" : "list"}
          onValueChange={(v) => setFocus(v === "one" ? first(entries) : null)}
          options={[
            { value: "one", label: "One by one" },
            { value: "list", label: "List" },
          ]}
        />
      </div>

      {entries.length === 0 ? (
        <p className="review-queue__none">
          Nothing of this kind waits.{" "}
          <Button variant="ghost" size="sm" onClick={() => pickFilter(null)}>
            Show all {all.length}
          </Button>
        </p>
      ) : one && current ? (
        <OneByOne
          entries={entries}
          at={at}
          onPick={setFocus}
          onStep={step}
          onSkip={entries.length > 1 ? skip : undefined}
          onDecided={(action, text) => {
            onDecided(current, action, text);
            advance(current.id);
          }}
        />
      ) : (
        <ol className="review-list" aria-label="Waiting for your decision">
          {entries.map((e) => (
            <QueueItem key={e.id} entry={e} onDecided={(action, text) => onDecided(e, action, text)} />
          ))}
        </ol>
      )}
    </div>
  );
}

/** One by one: the entries as numbered pips, where you are, the steps either way, the entry. */
function OneByOne({
  entries,
  at,
  onPick,
  onStep,
  onSkip,
  onDecided,
}: {
  entries: QueueEntry[];
  at: number;
  onPick: (id: string) => void;
  onStep: (by: 1 | -1) => void;
  onSkip?: () => void;
  onDecided: (action: ReviewDecisionAction, text?: DecisionText) => void;
}) {
  const current = entries[at]!;
  return (
    <section className="review-one" aria-label="One by one">
      <div className="review-one__nav">
        <div className="review-one__pips" role="group" aria-label="Entries">
          {entries.map((e, i) => (
            <Button
              key={e.id}
              variant="ghost"
              size="sm"
              className={`review-pip${i === at ? " review-pip--current" : ""}`}
              aria-current={i === at ? "true" : undefined}
              aria-label={`${i + 1}: ${e.title}${e.blocking ? ", holding a run" : ""}`}
              onClick={() => onPick(e.id)}
            >
              {e.blocking ? <span className="review-pip__dot" aria-hidden="true" /> : null}
              {i + 1}
            </Button>
          ))}
        </div>
        <span className="review-one__where" aria-live="polite">
          {at + 1} of {entries.length}
        </span>
        <div className="review-one__steps">
          <Button
            variant="secondary"
            size="sm"
            leadingIcon={<Icon icon={ArrowLeftIcon} size={14} />}
            disabled={at === 0}
            onClick={() => onStep(-1)}
          >
            Previous
          </Button>
          <Button
            variant="secondary"
            size="sm"
            trailingIcon={<Icon icon={ArrowRightIcon} size={14} />}
            disabled={at >= entries.length - 1}
            onClick={() => onStep(1)}
          >
            Next
          </Button>
        </div>
      </div>
      <p className="review-one__keys" aria-hidden="true">
        <kbd className="review-kbd">←</kbd>
        <kbd className="review-kbd">→</kbd> step <kbd className="review-kbd">S</kbd> skip
      </p>
      <ol className="review-list" aria-label="Waiting for your decision">
        <QueueItem key={current.id} entry={current} focused onSkip={onSkip} onDecided={onDecided} />
      </ol>
    </section>
  );
}
