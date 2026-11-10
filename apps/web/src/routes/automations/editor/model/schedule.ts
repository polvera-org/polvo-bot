// The schedule builder's model: what the owner picks (days and a time, or every few hours) to and
// from the schedule grammar of @polvo/automations (`daily 08:00`, `mon,wed 08:00`, `every 6h`).
import { parseSchedule } from "@polvo/shared";

export type ScheduleMode = "days" | "hours";

export interface ScheduleState {
  mode: ScheduleMode;
  /** 0 = Sunday … 6 = Saturday. */
  days: number[];
  hour: number;
  minute: number;
  everyHours: number;
}

export const WEEKDAYS = [1, 2, 3, 4, 5];
export const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
/** Monday first, the way people read a week. */
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];
const CODES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const SHORT_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export const DEFAULT_SCHEDULE: ScheduleState = {
  mode: "days",
  days: WEEKDAYS,
  hour: 8,
  minute: 0,
  everyHours: 6,
};

const pad = (n: number) => String(n).padStart(2, "0");
export const timeText = (hour: number, minute: number) => `${pad(hour)}:${pad(minute)}`;

/** Reads a schedule; null when the text is not one. */
export function fromGrammar(at: string): ScheduleState | null {
  const parsed = parseSchedule(at);
  if (!parsed) return null;
  if (parsed.everyHours !== undefined)
    return { ...DEFAULT_SCHEDULE, mode: "hours", everyHours: parsed.everyHours };
  const t = parsed.times[0]!;
  return { ...DEFAULT_SCHEDULE, mode: "days", days: parsed.days, hour: t.hour, minute: t.minute };
}

/** Writes the grammar. No days picked is not a schedule: it reads as "" (validation asks). */
export function toGrammar(s: ScheduleState): string {
  if (s.mode === "hours") return `every ${s.everyHours}h`;
  const days = [...new Set(s.days)].sort((a, b) => a - b);
  if (days.length === 0) return "";
  const time = timeText(s.hour, s.minute);
  if (days.length === 7) return `daily ${time}`;
  return `${WEEK_ORDER.filter((d) => days.includes(d))
    .map((d) => CODES[d])
    .join(",")} ${time}`;
}

const sameDays = (a: number[], b: number[]) =>
  a.length === b.length && [...a].sort().every((d, i) => d === [...b].sort()[i]);

const list = (words: string[]) =>
  words.length <= 1
    ? (words[0] ?? "")
    : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;

/** How the owner would say it: "Every weekday at 08:00", "Mondays and Thursdays at 09:30". */
export function humanFromState(s: ScheduleState): string {
  if (s.mode === "hours")
    return s.everyHours === 1
      ? "Every hour"
      : s.everyHours === 24
        ? "Every day at midnight"
        : `Every ${s.everyHours} hours`;
  const time = timeText(s.hour, s.minute);
  const days = [...new Set(s.days)];
  if (days.length === 0) return "No days picked";
  if (days.length === 7) return `Every day at ${time}`;
  if (sameDays(days, WEEKDAYS)) return `Every weekday at ${time}`;
  if (sameDays(days, [0, 6])) return `Weekends at ${time}`;
  if (days.length === 1) return `Every ${NAMES[days[0]!]} at ${time}`;
  return `${list(WEEK_ORDER.filter((d) => days.includes(d)).map((d) => `${NAMES[d]}s`))} at ${time}`;
}

/** The grammar in plain words; the text itself when it cannot be read. */
export function humanSchedule(at: string): string {
  const s = fromGrammar(at);
  return s ? humanFromState(s) : at || "No time picked";
}

/** The time zone schedules run in: the space's (from the catalog), else the browser's. */
export function timeZoneName(timeZone?: string): string {
  let zone = timeZone;
  if (!zone)
    try {
      zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      zone = undefined;
    }
  if (!zone) return "your time zone";
  // "America/Sao_Paulo" reads "São Paulo".
  const city = (zone.split("/").pop() ?? zone).replace(/_/g, " ");
  return city === "Sao Paulo" ? "São Paulo" : city;
}

/** For "every N hours": the counts the grammar allows that divide a day evenly, plus `n`. */
export function hourChoices(current: number): number[] {
  const nice = [1, 2, 3, 4, 6, 8, 12, 24];
  return nice.includes(current) ? nice : [...nice, current].sort((a, b) => a - b);
}
