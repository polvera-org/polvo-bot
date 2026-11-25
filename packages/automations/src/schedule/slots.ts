// Schedule slot maths, ported from `cib:apps/agentd/src/scheduler.ts` (`parseAt`, `slotsBetween`,
// `nextSlot`, `dayStart`) and extended with `every Nh`. No cron library and no cron syntax
// (architecture 9.5). Everything is computed in the space's IANA time zone with `Intl` only.
import { AutomationError } from "../errors.js";

const DAY_MS = 86_400_000;
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const DAY_LIST = "(?:mon|tue|wed|thu|fri|sat|sun)";
const AT_RE = new RegExp(`^(daily|${DAY_LIST}(?:,${DAY_LIST})*) ([01]\\d|2[0-3]):([0-5]\\d)$`);
const EVERY_RE = /^every ([1-9]|1\d|2[0-4])h$/;

export interface ParsedAt {
  /** 0 = Sunday. Sorted, unique. */
  days: number[];
  /** Local wall-clock times on each of those days, ascending. */
  times: { hour: number; minute: number }[];
}

export const SCHEDULE_HELP =
  'Use "daily 08:00", "mon,wed 08:00" (days from mon to sun, 24-hour time) or "every 6h" (1 to 24 hours, counted from midnight).';

/**
 * `daily 08:00` | `mon 08:00` | `mon,wed 08:00` | `every 6h`. Throws an `AutomationError` that
 * names the bad value and shows the accepted forms.
 */
export function parseAt(at: string): ParsedAt {
  const text = String(at).trim().toLowerCase().replace(/\s+/g, " ");
  const every = EVERY_RE.exec(text);
  if (every) {
    const n = Number(every[1]);
    const times: ParsedAt["times"] = [];
    for (let hour = 0; hour < 24; hour += n) times.push({ hour, minute: 0 });
    return { days: [0, 1, 2, 3, 4, 5, 6], times };
  }
  const m = AT_RE.exec(text);
  if (!m) throw new AutomationError("invalid_input", `"${at}" is not a schedule. ${SCHEDULE_HELP}`);
  const days =
    m[1] === "daily"
      ? [0, 1, 2, 3, 4, 5, 6]
      : [...new Set(m[1]!.split(",").map((d) => DAYS.indexOf(d)))].sort((a, b) => a - b);
  return { days, times: [{ hour: Number(m[2]), minute: Number(m[3]) }] };
}

/** True for a string `parseAt` accepts. */
export function isSchedule(at: string): boolean {
  try {
    parseAt(at);
    return true;
  } catch {
    // ignore: the answer is "not a schedule"
    return false;
  }
}

/** True for an IANA zone this runtime knows. */
export function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    // ignore: the answer is "not a known zone"
    return false;
  }
}

// ---------- time zone maths ----------

/** Offset (ms, local minus UTC) of `tz` at the instant `date`. */
function tzOffsetMs(date: Date, tz: string): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    })
      .formatToParts(date)
      .map((x) => [x.type, Number(x.value)]),
  ) as Record<Intl.DateTimeFormatPartTypes, number>;
  return (
    Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) -
    Math.floor(date.getTime() / 1000) * 1000
  );
}

/** Wall-clock date of `date` in `tz`. */
function localDate(date: Date, tz: string): { y: number; m: number; d: number } {
  const wall = new Date(date.getTime() + tzOffsetMs(date, tz));
  return { y: wall.getUTCFullYear(), m: wall.getUTCMonth() + 1, d: wall.getUTCDate() };
}

/** The UTC instant at which wall-clock y-m-d h:min happens in `tz`. */
function wallToInstant(
  y: number,
  m: number,
  d: number,
  hour: number,
  minute: number,
  tz: string,
): Date {
  const wall = Date.UTC(y, m - 1, d, hour, minute);
  let instant = wall - tzOffsetMs(new Date(wall), tz);
  instant = wall - tzOffsetMs(new Date(instant), tz); // the offset may differ across a DST edge
  return new Date(instant);
}

/** Start (00:00) of the local day containing `date`. */
export function dayStart(date: Date, tz: string): Date {
  const { y, m, d } = localDate(date, tz);
  return wallToInstant(y, m, d, 0, 0, tz);
}

/** Slot instants of the schedule `at` in [from, to], ascending, without duplicates. */
export function slotsBetween(at: string, from: Date, to: Date, tz: string): Date[] {
  const { days, times } = parseAt(at);
  if (to.getTime() < from.getTime()) return [];
  const first = localDate(from, tz);
  const spanDays = Math.ceil((to.getTime() - from.getTime()) / DAY_MS) + 2;
  const seen = new Set<number>();
  for (let k = -1; k <= spanDays; k++) {
    // Calendar arithmetic only, no instants: the weekday follows the local calendar.
    const day = new Date(Date.UTC(first.y, first.m - 1, first.d + k));
    if (!days.includes(day.getUTCDay())) continue;
    for (const t of times) {
      const slot = wallToInstant(
        day.getUTCFullYear(),
        day.getUTCMonth() + 1,
        day.getUTCDate(),
        t.hour,
        t.minute,
        tz,
      );
      if (slot >= from && slot <= to) seen.add(slot.getTime());
    }
  }
  return [...seen].sort((a, b) => a - b).map((ms) => new Date(ms));
}

/** The next slot strictly after `now` (within 8 days), or null. */
export function nextSlot(at: string, now: Date, tz: string): Date | null {
  return (
    slotsBetween(at, new Date(now.getTime() + 1), new Date(now.getTime() + 8 * DAY_MS), tz)[0] ??
    null
  );
}

/** One line for lists: "Every day at 08:00", "Mon, Wed at 08:00", "Every 6 hours". */
export function describeSchedule(at: string): string {
  const text = String(at).trim().toLowerCase().replace(/\s+/g, " ");
  const every = EVERY_RE.exec(text);
  if (every) return every[1] === "1" ? "Every hour" : `Every ${every[1]} hours`;
  const m = AT_RE.exec(text);
  if (!m) return "Not scheduled yet";
  const time = `${m[2]}:${m[3]}`;
  if (m[1] === "daily") return `Every day at ${time}`;
  const names = m[1]!.split(",").map((d) => d[0]!.toUpperCase() + d.slice(1));
  return `${[...new Set(names)].join(", ")} at ${time}`;
}
