import { FlameIcon } from "@phosphor-icons/react/dist/csr/Flame";
import { Button, Icon, ScrollArea } from "@polvo/ui";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";

import { formatDate } from "../../lib/dates";
import {
  averageWait,
  buildMatrix,
  dayKey,
  formatWait,
  levelOf,
  recentCounts,
  streakOf,
  type Decision,
  type DecisionLogStatus,
  type MatrixDay,
} from "./history";
import { progress } from "./queue";

const WEEKDAYS = ["", "M", "", "W", "", "F", ""];

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * What waits on the owner, in words, beside the streak. At none it stays short: the empty state
 * below says the rest.
 */
export function waitingWords(count: number): string {
  if (count === 0) return "All clear";
  return count === 1 ? "1 waits on you" : `${count} wait on you`;
}

/**
 * Today's day key, kept current: it changes at local midnight, so a page left open moves "today"
 * on (the matrix, today's count, the streak) without a reload.
 */
function useToday(): string {
  const [today, setToday] = useState(() => dayKey(new Date()));
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const arm = () => {
      const now = new Date();
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
      // A little past midnight; set again each time, so a timer that fired early still catches it.
      timer = setTimeout(() => {
        setToday(dayKey(new Date()));
        arm();
      }, midnight - now.getTime() + 1000);
    };
    arm();
    return () => clearTimeout(timer);
  }, []);
  return today;
}

/** What the rhythm says while the log is not known: no number, which would read as real. */
const UNKNOWN_WORDS: Record<Exclude<DecisionLogStatus, "ready">, { line: string; matrix: string }> = {
  loading: { line: "Reading your decisions…", matrix: "Your decisions are being read." },
  error: { line: "Couldn't read your decisions.", matrix: "Your decisions could not be read." },
};

/**
 * The top of the Review page: the streak and the week's numbers, 16 weeks of decisions as a
 * matrix, and how far this visit has come. Everything counts decisions taken on this page, kept in
 * the space's database and the same on every device (`history.ts`); the matrix's caption says so.
 * Until the log is read (`status`), or when it could not be, no streak or count is shown and the
 * matrix stays blank: zeros would read as real. What waits now, and this visit's progress, are
 * shown either way.
 */
export function Rhythm({
  log,
  status = "ready",
  onRetry,
  count,
  decidedThisVisit,
  pulse,
}: {
  log: readonly Decision[];
  /** Whether the server's log is known (`useDecisionLog`). */
  status?: DecisionLogStatus;
  /** Reads the log again, after it could not be read. */
  onRetry?: () => void;
  /** What waits on the owner now (the server's `count`). */
  count: number;
  decidedThisVisit: number;
  /** Changes on each decision: the today square pops once. */
  pulse: number;
}) {
  const today = useToday();
  // `today` is a dependency so the last square moves on after midnight.
  const days = useMemo(() => buildMatrix(log), [log, today]);
  const { today: decidedToday, week } = recentCounts(log);
  const streak = streakOf(log);
  const wait = averageWait(log);
  const rail = progress(decidedThisVisit, count);
  const unknown = status === "ready" ? null : UNKNOWN_WORDS[status];

  return (
    <section className="review-rhythm" aria-label="Your review rhythm">
      <div className="review-rhythm__top">
        <div className="review-rhythm__cluster">
          {unknown ? (
            <p className="review-streak review-streak--unknown" role="status">
              {unknown.line}
              {status === "error" && onRetry ? (
                <Button variant="ghost" size="sm" onClick={onRetry}>
                  Try again
                </Button>
              ) : null}
            </p>
          ) : (
            <>
          <p className="review-streak">
            <span
              className={`review-streak__icon${rail.complete ? " review-streak__icon--hot" : ""}`}
              aria-hidden="true"
            >
              <Icon icon={FlameIcon} size={16} />
            </span>
            {streak === 0 ? "No streak yet" : `${plural(streak, "day")} in a row`}
          </p>
          <p className="review-kpis">
            <span>
              Today <strong>{decidedToday} decided</strong>
            </span>
            <span>
              This week <strong>{week} decided</strong>
            </span>
            {wait !== null ? (
              <span>
                Avg wait <strong>{formatWait(wait)}</strong>
              </span>
            ) : null}
          </p>
            </>
          )}
        </div>
        <p className="review-rhythm__waiting polvo-label" data-testid="review-count">
          {waitingWords(count)}
        </p>
      </div>

      <Matrix days={days} cleared={rail.complete} pulse={pulse} unknown={unknown} />

      {rail.total > 0 ? (
        <div className="review-rail">
          <div className="review-rail__top">
            <span id="review-rail-label">
              This visit ·{" "}
              <strong>
                {rail.done} of {rail.total} decided
              </strong>
            </span>
            <span className="review-rail__pct">{rail.pct}%</span>
          </div>
          <div
            className="review-rail__track"
            role="progressbar"
            aria-labelledby="review-rail-label"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={rail.pct}
          >
            <div
              className={`review-rail__fill${rail.complete ? " review-rail__fill--complete" : ""}`}
              style={{ width: `${rail.pct}%` }}
            />
          </div>
        </div>
      ) : null}
    </section>
  );
}

/** "Nov 22 · 3 decided" (today says so). */
function dayWords(d: MatrixDay): string {
  const when = formatDate(d.date, { month: "short", day: "numeric" });
  return `${when}${d.isToday ? " (today)" : ""} · ${d.count} decided`;
}

/** Where an arrow key takes the matrix's caption: a week sideways, a day up or down. */
const MATRIX_KEYS: Record<string, number> = {
  ArrowLeft: -7,
  ArrowRight: 7,
  ArrowUp: -1,
  ArrowDown: 1,
  Home: -Infinity,
  End: Infinity,
};

/**
 * Weeks as columns, weekdays as rows, darker for more decisions. Pointing at (or tapping) a square
 * reads its day out in the caption line; so do the arrow keys once the matrix has the focus (one
 * tab stop, starting on today). One image for a screen reader, with a summary; the caption is
 * read out as it changes.
 */
function Matrix({
  days,
  cleared,
  pulse,
  unknown,
}: {
  days: MatrixDay[];
  cleared: boolean;
  pulse: number;
  /** The log is not known: every square blank, and no day is read out. */
  unknown: { line: string; matrix: string } | null;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const hintId = useId();
  // On a narrow screen the matrix scrolls: start at its end, where today is.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, []);

  const weeks = Math.ceil(days.length / 7);
  const months: string[] = [];
  let last = "";
  for (let w = 0; w < weeks; w++) {
    const first = days[w * 7];
    const m = first ? formatDate(first.date, { month: "short" }) : "";
    months.push(m !== last ? m : "");
    last = m;
  }
  // A month label is about three columns wide: when the next label starts sooner (a partial
  // first week, then the next month), the earlier one would print over it, so it is left out.
  for (let i = months.length - 1, next = Infinity; i >= 0; i--) {
    if (!months[i]) continue;
    if (next - i < 3) months[i] = "";
    else next = i;
  }
  const total = days.reduce((s, d) => s + d.count, 0);
  const active = days.filter((d) => d.count > 0).length;
  const shown = hover !== null ? days[hover] : undefined;

  const pick = (target: EventTarget) => {
    const idx = target instanceof HTMLElement ? target.dataset.idx : undefined;
    if (idx !== undefined) setHover(Number(idx));
  };
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const by = MATRIX_KEYS[event.key];
    if (by === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const end = days.length - 1;
    const next = Math.max(0, Math.min(end, (hover ?? end) + by));
    setHover(next);
    // On a narrow screen the matrix scrolls: keep the day being read in view.
    event.currentTarget.children[next]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };

  return (
    <div className={`review-matrix${unknown ? " review-matrix--unknown" : ""}`}>
      <ScrollArea ref={scroller} className="review-matrix__scroll">
        <div className="review-matrix__inner">
          <div className="review-matrix__months" aria-hidden="true">
            {months.map((m, i) => (
              <span key={i}>{m}</span>
            ))}
          </div>
          <div className="review-matrix__body">
            <div className="review-matrix__days" aria-hidden="true">
              {WEEKDAYS.map((d, i) => (
                <span key={i}>{d}</span>
              ))}
            </div>
            <div
              className="review-matrix__grid"
              role="img"
              aria-label={
                unknown
                  ? unknown.matrix
                  : `Last ${weeks} weeks: ${plural(total, "decision")} on ${plural(active, "day")}.`
              }
              aria-describedby={hintId}
              tabIndex={0}
              onPointerOver={(e) => pick(e.target)}
              onPointerDown={(e) => pick(e.target)}
              // A finger leaves as soon as it lifts: only a mouse moving away clears the caption.
              onPointerLeave={(e) => {
                if (e.pointerType === "mouse") setHover(null);
              }}
              onFocus={() => setHover((h) => h ?? days.length - 1)}
              onBlur={() => setHover(null)}
              onKeyDown={onKey}
            >
              {days.map((d, i) => (
                <span
                  // The today square remounts on each decision: its pop runs again.
                  key={d.isToday ? `${d.key}:${pulse}` : d.key}
                  data-idx={i}
                  data-level={unknown ? undefined : levelOf(d.count)}
                  className={[
                    "review-matrix__cell",
                    d.isToday ? "review-matrix__cell--today" : "",
                    d.isToday && cleared ? "review-matrix__cell--cleared" : "",
                    d.isToday && pulse > 0 ? "review-matrix__cell--pulse" : "",
                    hover === i ? "review-matrix__cell--hover" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                />
              ))}
            </div>
          </div>
        </div>
      </ScrollArea>
      <span id={hintId} className="polvo-sr-only">
        Use the arrow keys to read each day.
      </span>
      <div className="review-matrix__foot">
        <span role="status" data-testid="review-matrix-caption">
          {shown && !unknown ? dayWords(shown) : `${weeks} weeks of your decisions on this page`}
        </span>
        <span className="review-matrix__legend" aria-hidden="true">
          <span>Less</span>
          {[0, 1, 2, 3, 4].map((lv) => (
            <i key={lv} data-level={lv} />
          ))}
          <span>More</span>
        </span>
      </div>
    </div>
  );
}
