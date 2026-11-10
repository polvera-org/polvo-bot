/**
 * The trait composer (AGT-3), shared so the API answers the same `traits` the editor chose: the
 * style block in the instructions is where they are stored (no column of their own).
 *
 * The trait composer (AGT-3): a short fixed set of friendly choices that shape how an agent
 * behaves. Each one is a plain sentence. Choosing it writes that sentence into the instructions,
 * inside a delimited block the owner can still edit as text; unchoosing it takes the line out.
 */

export interface AgentTrait {
  id: string;
  group: AgentTraitGroupId;
  /** On the chip. */
  label: string;
  /** One line: what choosing it means, in the owner's words. */
  meaning: string;
  /** The instruction it adds. A full sentence, written to the agent. */
  line: string;
}

export type AgentTraitGroupId = "tone" | "care" | "checkins";

export interface AgentTraitGroup {
  id: AgentTraitGroupId;
  label: string;
  /** Shown when nothing in the group is chosen. */
  help: string;
}

export const AGENT_TRAIT_GROUPS: AgentTraitGroup[] = [
  { id: "tone", label: "Tone", help: "How it sounds when it writes to you." },
  { id: "care", label: "How thorough", help: "How much effort goes into an answer." },
  { id: "checkins", label: "Check-ins", help: "How often it stops to ask or report." },
];

export const AGENT_TRAITS: AgentTrait[] = [
  {
    id: "warm",
    group: "tone",
    label: "Warm",
    meaning: "Friendly and encouraging, like a good colleague.",
    line: "Keep a warm, encouraging tone.",
  },
  {
    id: "plain",
    group: "tone",
    label: "Plain-spoken",
    meaning: "Short and direct. No fluff.",
    line: "Be direct and brief. Skip small talk and filler.",
  },
  {
    id: "playful",
    group: "tone",
    label: "Playful",
    meaning: "A little humour where it fits.",
    line: "Use light humour where it fits, never at the cost of clarity.",
  },
  {
    id: "formal",
    group: "tone",
    label: "Formal",
    meaning: "Polite and precise.",
    line: "Write formally and precisely, as in a work email to a client.",
  },
  {
    id: "quick",
    group: "care",
    label: "Quick",
    meaning: "The short answer first. Details if you ask.",
    line: "Give the short answer first and offer detail only if asked.",
  },
  {
    id: "steady",
    group: "care",
    label: "Steady",
    meaning: "The main points, then it stops.",
    line: "Cover the main points, then stop. Do not pad.",
  },
  {
    id: "thorough",
    group: "care",
    label: "Thorough",
    meaning: "Checks its work and shows its sources.",
    line: "Check your work before you answer and say what it is based on.",
  },
  {
    id: "asks-first",
    group: "checkins",
    label: "Asks first",
    meaning: "Checks with you before any big step.",
    line: "Ask before any big step, and wait for a yes.",
  },
  {
    id: "keeps-posted",
    group: "checkins",
    label: "Keeps you posted",
    meaning: "Tells you where it is as it goes.",
    line: "Post a one-line update at each milestone.",
  },
  {
    id: "gets-on",
    group: "checkins",
    label: "Gets on with it",
    meaning: "Only speaks up when it is done or stuck.",
    line: "Work independently. Speak up only when you are done or stuck.",
  },
];

const byId = new Map(AGENT_TRAITS.map((t) => [t.id, t]));
export const traitById = (id: string): AgentTrait | undefined => byId.get(id);

/** Choose or unchoose a trait. One per group: choosing another in the same group swaps it. */
export function toggleTrait(current: string[], id: string): string[] {
  const t = byId.get(id);
  if (!t) return current;
  if (current.includes(id)) return current.filter((x) => x !== id);
  return [...current.filter((x) => byId.get(x)?.group !== t.group), id];
}

/** The sentences for these trait ids, in catalogue order. */
export function traitLines(ids: string[]): string[] {
  return AGENT_TRAITS.filter((t) => ids.includes(t.id)).map((t) => t.line);
}

export const STYLE_BLOCK_START = "<!-- polvo:style -->";
export const STYLE_BLOCK_END = "<!-- /polvo:style -->";
const HEADING = "## Style";

const bullet = (line: string) => `- ${line}`;

function removeLine(text: string, line: string): string {
  const target = bullet(line);
  return text
    .split("\n")
    .filter((l) => l.trim() !== target)
    .join("\n");
}

function dropEmptyBlock(text: string): string {
  const start = text.indexOf(STYLE_BLOCK_START);
  const end = text.indexOf(STYLE_BLOCK_END);
  if (start < 0 || end < start) return text;
  const inside = text.slice(start + STYLE_BLOCK_START.length, end);
  if (inside.split("\n").some((l) => l.trim().startsWith("- "))) return text;
  return `${text.slice(0, start).replace(/\s+$/, "")}${text.slice(end + STYLE_BLOCK_END.length)}`
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^\s+/, "");
}

function addLine(text: string, line: string): string {
  const target = bullet(line);
  if (text.split("\n").some((l) => l.trim() === target)) return text;
  const end = text.indexOf(STYLE_BLOCK_END);
  if (text.includes(STYLE_BLOCK_START) && end >= 0) {
    return `${text.slice(0, end).replace(/\n*$/, "\n")}${target}\n${text.slice(end)}`;
  }
  const block = `${STYLE_BLOCK_START}\n${HEADING}\n${target}\n${STYLE_BLOCK_END}`;
  return text.trim() ? `${text.replace(/\s+$/, "")}\n\n${block}` : block;
}

/**
 * Bring the instructions in line with a change of traits. Only the sentences of the traits that
 * changed are touched, so anything the owner wrote or edited stays exactly as it is.
 */
export function syncTraits(text: string, before: string[], after: string[]): string {
  let next = text;
  for (const id of before.filter((x) => !after.includes(x))) {
    const t = byId.get(id);
    if (t) next = removeLine(next, t.line);
  }
  next = dropEmptyBlock(next);
  for (const id of after.filter((x) => !before.includes(x))) {
    const t = byId.get(id);
    if (t) next = addLine(next, t.line);
  }
  return next;
}

/** After new text arrives (an accepted proposal), make sure every chosen trait is in it. */
export function ensureTraits(text: string, ids: string[]): string {
  return syncTraits(text, [], ids);
}

/** Instructions with the style block cut out, for sending to the writing help. */
export function withoutStyleBlock(text: string): string {
  const start = text.indexOf(STYLE_BLOCK_START);
  const end = text.indexOf(STYLE_BLOCK_END);
  if (start < 0 || end < start) return text;
  return `${text.slice(0, start)}${text.slice(end + STYLE_BLOCK_END.length)}`
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * The trait ids whose sentence is inside the style block, in catalogue order. This is how a saved
 * agent's `traits` are read back: the block is the stored form.
 */
export function traitsInInstructions(text: string): string[] {
  const start = text.indexOf(STYLE_BLOCK_START);
  const end = text.indexOf(STYLE_BLOCK_END);
  if (start < 0 || end < start) return [];
  const inside = new Set(
    text
      .slice(start + STYLE_BLOCK_START.length, end)
      .split("\n")
      .map((l) => l.trim()),
  );
  return AGENT_TRAITS.filter((t) => inside.has(bullet(t.line))).map((t) => t.id);
}
