import type { AgentProfileData } from "../../api/agentProfile";
import type { Thread } from "../../api";
import type { StatusTone } from "@polvo/ui";

/**
 * Turns the profile's raw facts into the sentences an owner reads. Pure, so a test can hold the
 * wording still.
 */

const READ_TOOLS = new Set(["read_file", "search"]);
const WRITE_TOOLS = new Set(["edit_file", "write_file"]);

/** "A", "A and B", "A, B and C". */
export function joinNames(names: string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** What the agent may touch, one sentence per kind of thing. Never empty. */
export function accessSentences(access: AgentProfileData["access"]): string[] {
  const out: string[] = [];
  const reads = access.tools.some((t) => READ_TOOLS.has(t.id));
  const writes = access.tools.some((t) => WRITE_TOOLS.has(t.id));
  const extra = (access.otherWorkspaces ?? []).map((w) => w.name);
  const place = access.workspace
    ? extra.length > 0
      ? joinNames([`${access.workspace.name} (where each chat starts)`, ...extra])
      : access.workspace.name
    : "its own private folder";
  if (reads || writes) {
    out.push(
      `Can ${writes ? "read and write" : "read"} files in ${place}.`,
    );
  } else if (access.workspace) {
    out.push(
      extra.length > 0
        ? `Works in ${place}, folders you gave it.`
        : `Works in ${access.workspace.name}, a folder you gave it.`,
    );
  }
  const others = access.tools.filter((t) => !READ_TOOLS.has(t.id) && !WRITE_TOOLS.has(t.id));
  const free = others.filter((t) => !t.asksFirst).map((t) => t.does);
  const asks = others.filter((t) => t.asksFirst).map((t) => t.does);
  if (free.length) out.push(`Can ${joinNames(free)}.`);
  if (asks.length) out.push(`Can ${joinNames(asks)}, after your OK.`);
  if (access.logins.length) {
    const names = access.logins.map((l) => l.name);
    out.push(
      `Can use ${names.length === 1 ? "the login" : "the logins"} ${joinNames(names)}.`,
    );
  }
  if (out.length === 0)
    out.push("It can only think and answer. It can't touch files or other tools.");
  return out;
}

const usd = (n: number) => `$${n.toFixed(2).replace(/\.00$/, "")}`;

/** "$3.40 of $10 this week" or "$3.40 this week, no limit". */
export function spendLine(spend: AgentProfileData["spend"]): string {
  const est = spend.estimated ? " (an estimate)" : "";
  if (spend.limitUsd === null) return `${usd(spend.weekUsd)} this week${est}. No limit applies.`;
  const whose = spend.limitFrom === "agent" ? "its limit" : "the space's share";
  return `${usd(spend.weekUsd)} of ${usd(spend.limitUsd)} this week${est}, against ${whose}.`;
}

/** 0..1 for the bar; null when there is no limit to measure against. */
export function spendShare(spend: AgentProfileData["spend"]): number | null {
  if (spend.limitUsd === null || spend.limitUsd <= 0) return null;
  return Math.min(1, spend.weekUsd / spend.limitUsd);
}

export const nearLimit = (spend: AgentProfileData["spend"]) => (spendShare(spend) ?? 0) >= 0.85;

/** The agent's state as its avatar draws it (`AgentAvatar`'s `state`): a face, a pose and a glyph. */
export type Presence = "idle" | "working" | "needs-you" | "failed" | "sleeping";

/** The kit's StatusPill tone for a presence: lime for your turn, flame for a failure. */
export const PRESENCE_TONE: Record<Presence, StatusTone> = {
  idle: "quiet",
  sleeping: "quiet",
  working: "working",
  "needs-you": "needs",
  failed: "failed",
};

/** What the avatar and the line under the name show, from the agent's thread and readiness. */
export function presenceOf(
  thread: Pick<Thread, "state"> | undefined,
  readiness: Pick<AgentProfileData["readiness"], "status"> | undefined,
): { avatar: Presence; line: string } {
  if (readiness?.status === "paused") return { avatar: "sleeping", line: "Paused" };
  if (readiness?.status === "blocked") return { avatar: "failed", line: "Can't start" };
  switch (thread?.state) {
    case "working":
      return { avatar: "working", line: "Working…" };
    case "waiting_approval":
      return { avatar: "needs-you", line: "Needs your OK" };
    case "error":
      return { avatar: "failed", line: "Couldn't finish its last task" };
    default:
      return { avatar: "idle", line: "Ready" };
  }
}

/** "Thinks with Claude Code · Sonnet", or the router's default. */
export function thinksWithLine(t: AgentProfileData["thinksWith"]): string {
  if (!t) return "Polvo picks the harness and model for each task.";
  // "Claude" + "Claude Opus" reads twice; the model's name already says the harness.
  if (t.modelName && t.modelName.toLowerCase().startsWith(t.harnessName.toLowerCase()))
    return `Thinks with ${t.modelName}.`;
  return `Thinks with ${t.harnessName}${t.modelName ? ` · ${t.modelName}` : ""}.`;
}

export const OUTCOME_WORDS: Record<AgentProfileData["recentWork"][number]["outcome"], string> = {
  done: "Done",
  failed: "Didn't finish",
  stopped: "Stopped",
  working: "In progress",
  waiting: "Needs your OK",
};

/** What the duplicate is called, given the names already taken. */
export function copyName(name: string, taken: string[]): string {
  const base = `${name} copy`;
  if (!taken.includes(base)) return base;
  for (let n = 2; n < 100; n++) if (!taken.includes(`${base} ${n}`)) return `${base} ${n}`;
  return `${base} ${Date.now()}`;
}
