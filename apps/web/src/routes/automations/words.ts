// The owner's words for automations, runs and what went wrong. Pure functions, no React: the list,
// the detail and the run page all say the same thing because they all call these.
import type { AutomationDto, AutomationNode, AutomationRunDto, NodeRunDto } from "@polvo/shared";
import type { StatusTone } from "@polvo/ui";

import { markdownToPlain } from "../../lib/plainText";
import { humanSchedule } from "./editor/model/schedule";

const pad = (n: number) => String(n).padStart(2, "0");
const DAY = 24 * 60 * 60 * 1000;

/** The wall clock of an instant: in `timeZone` when given (a schedule's zone), else the browser's. */
function wall(d: Date, timeZone?: string) {
  if (timeZone) {
    try {
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone,
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "numeric",
        minute: "numeric",
        hourCycle: "h23",
      }).formatToParts(d);
      const n = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
      return { y: n("year"), m: n("month") - 1, day: n("day"), h: n("hour"), min: n("minute") };
    } catch {
      /* an unknown zone: the browser's below */
    }
  }
  return {
    y: d.getFullYear(),
    m: d.getMonth(),
    day: d.getDate(),
    h: d.getHours(),
    min: d.getMinutes(),
  };
}

/** "Today at 07:04", "Yesterday at 07:04", "Monday at 07:04", "Oct 25 at 07:04". Past or future. */
export function whenWords(iso: string, now: Date = new Date(), timeZone?: string): string {
  const w = wall(new Date(iso), timeZone);
  const t = wall(now, timeZone);
  // Calendar days between the two wall dates (UTC arithmetic: no daylight-saving drift).
  const days = Math.round((Date.UTC(w.y, w.m, w.day) - Date.UTC(t.y, t.m, t.day)) / DAY);
  const at = `${pad(w.h)}:${pad(w.min)}`;
  if (days === 0) return `Today at ${at}`;
  if (days === 1) return `Tomorrow at ${at}`;
  if (days === -1) return `Yesterday at ${at}`;
  const date = new Date(Date.UTC(w.y, w.m, w.day, 12));
  if (Math.abs(days) < 7)
    return `${new Intl.DateTimeFormat(undefined, { weekday: "long", timeZone: "UTC" }).format(date)} at ${at}`;
  const dm = new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
    ...(w.y !== t.y ? { year: "numeric" } : {}),
  }).format(date);
  return `${dm} at ${at}`;
}

/** "São Paulo" from "America/Sao_Paulo": how a schedule's time zone is named on screen. */
export function zoneWords(timeZone: string | undefined): string {
  if (!timeZone) return "your";
  const city = timeZone.split("/").pop() ?? timeZone;
  return city.replace(/_/g, " ").replace(/^Sao Paulo$/, "São Paulo");
}

/** The browser is somewhere else than the schedule's time zone. */
export function zoneDiffers(timeZone: string | undefined): boolean {
  if (!timeZone) return false;
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone !== timeZone;
  } catch {
    return false;
  }
}

/** The same, lower-case in the middle of a sentence: "ran today at 07:04". */
export const inSentence = (iso: string, now?: Date) => {
  const text = whenWords(iso, now);
  return text.charAt(0).toLowerCase() + text.slice(1);
};

/** "29 s", "1 min 14 s", "2 h 3 min". Null when it has not ended or has no length. */
export function durationWords(
  startedAt: string | null | undefined,
  finishedAt: string | null | undefined,
): string | null {
  if (!startedAt || !finishedAt) return null;
  const ms = new Date(finishedAt).getTime() - new Date(startedAt).getTime();
  if (!Number.isFinite(ms) || ms < 0) return null;
  const s = Math.round(ms / 1000);
  if (s < 1) return "under a second";
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 === 0 ? `${m} min` : `${m} min ${s % 60} s`;
  const h = Math.floor(m / 60);
  return m % 60 === 0 ? `${h} h` : `${h} h ${m % 60} min`;
}

/** "$0.04", "under 1 cent". Null when nothing was spent or nothing is known. */
export function costWords(microusd: number | null | undefined): string | null {
  if (!microusd || microusd <= 0) return null;
  const usd = microusd / 1_000_000;
  if (usd < 0.01) return "under 1 cent";
  return new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" }).format(usd);
}

// ---------- the sentence: "when this, do that" ----------

/** "Every weekday at 07:00": what starts it, the way the editor says it. */
export function triggerWords(a: Pick<AutomationDto, "nodes" | "triggerSummary">): string {
  const trigger = a.nodes.find((n) => n.kind === "trigger");
  if (!trigger) return a.triggerSummary || "No start yet";
  const c = trigger.config;
  switch (trigger.type) {
    case "core.schedule":
      return typeof c.at === "string" && c.at ? humanSchedule(c.at) : "At a time you pick";
    case "core.manual":
      return "When you press Run it now";
    case "slack.message":
      return a.triggerSummary || "When a Slack message arrives";
    default:
      return a.triggerSummary || "When something happens";
  }
}

/** Does it start on a clock (so "next run" means something)? */
export const isScheduled = (a: Pick<AutomationDto, "nodes">) =>
  a.nodes.some((n) => n.type === "core.schedule");

/** The line about the next time it runs, or why there is none. In the schedule's own time zone. */
export function nextWords(a: AutomationDto, now?: Date): string {
  if (!isScheduled(a)) {
    return a.nodes.some((n) => n.type === "core.manual")
      ? "Only when you run it"
      : "When it is triggered";
  }
  if (!a.enabled) return "Not while it is off";
  if (!a.nextRunAt) return "Not scheduled yet";
  const when = whenWords(a.nextRunAt, now, a.timeZone);
  return zoneDiffers(a.timeZone) ? `${when}, ${zoneWords(a.timeZone)} time` : when;
}

// ---------- how a run went ----------

export type Tone = "success" | "danger" | "warning" | "accent" | "neutral";

/** The kit's StatusPill tone for a run tone: your turn, it broke, working, done, nothing to say. */
export const STATUS_TONE: Record<Tone, StatusTone> = {
  warning: "needs",
  danger: "failed",
  accent: "working",
  success: "done",
  neutral: "quiet",
};

export interface RunLook {
  /** One or two words: "Done", "Didn't work". */
  label: string;
  tone: Tone;
  /** `waiting`, `going`, `done`, `failed`, `stopped`, `missed`, `declined`. */
  kind: "waiting" | "going" | "done" | "failed" | "stopped" | "missed" | "declined";
}

/** A step that waits for the owner's yes or no right now. */
export const asksOwner = (n: NodeRunDto) => n.status === "waiting" && n.waitingFor === "approval";

export const isWaiting = (run: Pick<AutomationRunDto, "status" | "nodes">) =>
  run.status === "running" && run.nodes.some(asksOwner);

export const isGoing = (run: Pick<AutomationRunDto, "status">) =>
  run.status === "running" || run.status === "queued";

/** A run that ended because the owner said no is not a failure: nothing broke. */
export const wasDeclined = (run: Pick<AutomationRunDto, "status" | "nodes">) =>
  run.status === "failed" && run.nodes.some((n) => n.reason === "denied");

export function runLook(
  run: Pick<AutomationRunDto, "status" | "nodes" | "missedReason" | "skipReason" | "partial">,
): RunLook {
  if (run.missedReason)
    return {
      label: run.skipReason && run.skipReason !== "missed" ? "Skipped" : "Missed",
      tone: "warning",
      kind: "missed",
    };
  if (isWaiting(run)) return { label: "Needs your OK", tone: "warning", kind: "waiting" };
  switch (run.status) {
    case "queued":
      return { label: "Starting", tone: "accent", kind: "going" };
    case "running":
      return { label: "Running", tone: "accent", kind: "going" };
    case "succeeded":
      return run.partial
        ? { label: "Done, partly", tone: "warning", kind: "done" }
        : { label: "Done", tone: "success", kind: "done" };
    case "canceled":
      return { label: "Stopped", tone: "neutral", kind: "stopped" };
    case "failed":
      return wasDeclined(run)
        ? { label: "You said no", tone: "neutral", kind: "declined" }
        : { label: "Didn't work", tone: "danger", kind: "failed" };
  }
}

/** The same for the list's "last run" status, which has no steps to look at. */
export function lastRunLook(
  a: Pick<AutomationDto, "lastRunStatus" | "waitingRunId">,
): RunLook | null {
  if (a.waitingRunId) return { label: "Needs your OK", tone: "warning", kind: "waiting" };
  switch (a.lastRunStatus) {
    case null:
    case undefined:
      return null;
    case "queued":
    case "running":
      return { label: "Running", tone: "accent", kind: "going" };
    case "succeeded":
      return { label: "Done", tone: "success", kind: "done" };
    case "canceled":
      return { label: "Stopped", tone: "neutral", kind: "stopped" };
    case "failed":
      return { label: "Didn't work", tone: "danger", kind: "failed" };
  }
}

/** One step's state in words. */
export function stepStateWords(n: NodeRunDto): string {
  switch (n.status) {
    case "pending":
      return "Not yet";
    case "running":
      return "Running";
    case "waiting":
      return n.waitingFor === "approval" ? "Waiting for your OK" : "Working";
    case "succeeded":
      return "Done";
    case "skipped":
      return "Skipped";
    case "failed":
      return n.reason === "denied"
        ? "You said no"
        : n.reason === "expired"
          ? "Nobody answered"
          : n.reason === "stopped"
            ? "Stopped"
            : "Didn't work";
  }
}

// ---------- what went wrong, and what to do next ----------

export interface Trouble {
  /** What happened, in a sentence. */
  what: string;
  /** What to do next. */
  next: string;
}

/**
 * The failed step in plain words, and a next step. The engine's own sentence (`error`) is kept
 * as the "what happened" when it has one; the advice depends on why (`reason`) and on the kind
 * of step.
 */
export function troubleOf(
  step: NodeRunDto,
  node: Pick<AutomationNode, "type" | "label"> | undefined,
): Trouble {
  const label = node?.label || "A step";
  const said = step.error?.trim();
  switch (step.reason) {
    case "budget":
      return {
        what: said || `${label} stopped because the spending limit was reached.`,
        next: "Raise the limit in Settings, under Spending, or wait for it to reset. Then run it again.",
      };
    case "restart":
      return {
        what: said || `polvo was closed while ${label} was working.`,
        next: "Run it again. Nothing was lost.",
      };
    case "timeout":
      return {
        what: said || `${label} took too long and was stopped.`,
        next: "Run it again. If it keeps happening, open it and give that step a simpler task.",
      };
    case "denied":
      return {
        what: said || "You said no, so the run ended there.",
        next: "Nothing was done. Run it again whenever you like.",
      };
    case "expired":
      return {
        what: said || `${label} waited for your OK, but nobody answered in time.`,
        next: "Nothing was done after that. Run it again when you can answer.",
      };
    case "stopped":
      return { what: said || "You stopped this run.", next: "Run it again whenever you like." };
    default:
      break;
  }
  const type = node?.type ?? "";
  const what = said || `${label} didn't work.`;
  if (type.startsWith("research."))
    return {
      what,
      next: "Run it again. If it keeps failing, open the Research plugin in Settings and check its sources and keys.",
    };
  if (type.startsWith("slack."))
    return {
      what,
      next: "Check that Slack is still connected in Settings, under Plugins. Then run it again.",
    };
  if (type === "core.prompt_agent")
    return {
      what,
      next: "Open the agent's chat to see what it said, fix the question in this step if it was unclear, then run it again.",
    };
  return { what, next: "Run it again. If it fails the same way, open it and check that step." };
}

/** Is this step's failure the kind that is not a fault (the owner said no, or stopped it)? */
export const isChoice = (step: NodeRunDto) => step.reason === "denied" || step.reason === "stopped";

// ---------- the owner's results ----------

/** A step result as something readable. Text first; plain facts next; nothing technical. */
export interface ReadableOutput {
  text: string | null;
  facts: { label: string; value: string }[];
  /** The raw result for the curious. */
  raw: string | null;
}

const HIDE = new Set([
  "sessionId",
  "runId",
  "state",
  "costMicrousd",
  "messageId",
  "externalId",
  "researchRunId",
  "firedAt",
  "manual",
]);

const humanKey = (k: string) => {
  const t = k
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .toLowerCase();
  return t.charAt(0).toUpperCase() + t.slice(1);
};

const factValue = (v: unknown): string | null => {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return null;
};

export function readOutput(output: unknown): ReadableOutput {
  if (output === undefined || output === null) return { text: null, facts: [], raw: null };
  if (typeof output === "string") return { text: output, facts: [], raw: null };
  const raw = JSON.stringify(output, null, 2);
  if (typeof output !== "object" || Array.isArray(output)) return { text: null, facts: [], raw };
  const o = output as Record<string, unknown>;
  const text = typeof o.text === "string" ? o.text : null;
  const facts: ReadableOutput["facts"] = [];
  for (const [k, v] of Object.entries(o)) {
    if (k === "text" || HIDE.has(k)) continue;
    if (k === "counts" && v && typeof v === "object") {
      for (const [ck, cv] of Object.entries(v as Record<string, unknown>))
        facts.push({ label: humanKey(ck), value: String(cv) });
      continue;
    }
    const value = factValue(v);
    if (value !== null) facts.push({ label: humanKey(k), value });
  }
  return { text, facts, raw };
}

// ---------- one line per run, for lists ----------

const cut = (text: string, max = 100) => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

/** One line on a run: why it did not happen, where it stopped, or what it came to. */
export function runLine(
  run: AutomationRunDto,
  nodeOf: (id: string) => Pick<AutomationNode, "type" | "label"> | undefined,
): string | null {
  if (run.missedReason) return run.missedReason;
  if (isWaiting(run)) return "Waiting for your OK";
  if (isGoing(run)) return "Working on it";
  const failed = run.nodes.find((n) => n.status === "failed");
  if (failed) {
    if (isChoice(failed)) return troubleOf(failed, nodeOf(failed.nodeId)).what;
    const label = nodeOf(failed.nodeId)?.label;
    return cut(
      label ? `${label}: ${troubleOf(failed, nodeOf(failed.nodeId)).what}` : (failed.error ?? ""),
    );
  }
  const done = [...run.nodes].reverse().filter((n) => n.status === "succeeded");
  const summary = done.find((n) => n.summary)?.summary;
  if (summary) return cut(markdownToPlain(summary));
  const text = done
    .map((n) => readOutput(n.output).text)
    .find((t): t is string => typeof t === "string" && t !== "");
  return text ? cut(markdownToPlain(text.split("\n")[0] ?? text)) : null;
}

/** What a whole run cost: the sum of its steps. Null when nothing was spent. */
export const runCost = (run: Pick<AutomationRunDto, "nodes">): number =>
  run.nodes.reduce((sum, n) => sum + (n.costMicrousd ?? 0), 0);

/** Capitalised plugin name from its id ("research" → "Research"). */
export const pluginWords = (id: string) => id.charAt(0).toUpperCase() + id.slice(1);
