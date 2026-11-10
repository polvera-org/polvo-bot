import type { SetupStatus } from "../../api";
import { DEFAULT_PERSONALITY, PERSONALITIES } from "./lead";

/**
 * The first run's steps, their order, what each needs before you may leave it, and the draft that
 * survives a reload. Pure: the screen in `Welcome.tsx` draws it.
 */

export type StepId = "hello" | "you" | "lead" | "team" | "space" | "code" | "check" | "ready";

export interface Answers {
  name: string;
  email: string;
  /** Never stored: kept in memory only, so a reload asks for it again. */
  password: string;
  spaceName: string;
  /** Never stored either. */
  setupCode: string;
  /** The main agent's name. Filled with the template's name when the flow opens. */
  leadName: string;
  /** The main agent's avatar seed; null = the template's own. */
  leadSeed: string | null;
  /** A `PERSONALITIES` id. */
  personality: string;
  /** Starter ids on the main agent's team; null = not chosen yet, which means all of them. */
  team: string[] | null;
  /** The first message, once the owner has edited it; null = the suggestion. */
  message: string | null;
}

export const emptyAnswers = (): Answers => ({
  name: "",
  email: "",
  password: "",
  spaceName: "",
  setupCode: "",
  leadName: "",
  leadSeed: null,
  personality: DEFAULT_PERSONALITY,
  team: null,
  message: null,
});

/**
 * The steps this install shows, in order: the main agent when the catalog has one, its team when
 * there are starters, the code only when asked for.
 */
export function stepsFor(
  status: Pick<SetupStatus, "tokenRequired" | "starters"> & Partial<Pick<SetupStatus, "lead">>,
): StepId[] {
  const out: StepId[] = ["hello", "you"];
  if (status.lead) out.push("lead");
  if (status.starters.length > 0) out.push("team");
  out.push("space");
  if (status.tokenRequired) out.push("code");
  out.push("check", "ready");
  return out;
}

export const MIN_PASSWORD = 8;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type FieldErrors = Partial<
  Record<"name" | "email" | "password" | "spaceName" | "setupCode" | "leadName", string>
>;

/**
 * What is missing on a step, in words that say what to do. Empty = the step is done. `taken`:
 * names the main agent may not have (the ready-made agents', so a hand-off finds the right one).
 */
export function problems(step: StepId, a: Answers, o: { taken?: string[] } = {}): FieldErrors {
  const e: FieldErrors = {};
  if (step === "you") {
    if (a.name.trim() === "") e.name = "Type the name your agents should call you.";
    if (a.email.trim() === "") e.email = "Type your email. It's what you'll sign in with.";
    else if (!EMAIL.test(a.email.trim()))
      e.email = "That doesn't look like an email. Try one like sam@example.com.";
    if (a.password.length === 0) e.password = "Choose a password.";
    else if (a.password.length < MIN_PASSWORD) {
      const left = MIN_PASSWORD - a.password.length;
      e.password = `Use at least ${MIN_PASSWORD} characters: ${left} more to go.`;
    }
  }
  if (step === "lead") {
    const name = a.leadName.trim();
    const clash = (o.taken ?? []).find((t) => t.toLowerCase() === name.toLowerCase());
    if (name === "") e.leadName = "Give your main agent a name. You can change it later.";
    else if (clash)
      e.leadName = `${clash} is a ready-made agent's name. Pick another, so the two don't get mixed up.`;
  }
  if (step === "space" && a.spaceName.trim() === "")
    e.spaceName = "Give it a name, even a short one. You can rename it later.";
  if (step === "code" && a.setupCode.trim() === "")
    e.setupCode = "Paste the setup code to continue.";
  return e;
}

export const isDone = (step: StepId, a: Answers) => Object.keys(problems(step, a)).length === 0;

/** The first step that still needs an answer, or the last one when all are done. */
export function firstOpenStep(steps: StepId[], a: Answers): StepId {
  return steps.find((s) => !isDone(s, a)) ?? steps[steps.length - 1]!;
}

/**
 * Where a requested step may actually open: never past a step that still needs an answer (a
 * deep link, a reload without the password, a step that no longer exists).
 */
export function resolveStep(steps: StepId[], requested: string | null, a: Answers): StepId {
  const want = steps.find((s) => s === requested) ?? "hello";
  const open = firstOpenStep(steps, a);
  return steps.indexOf(want) <= steps.indexOf(open) ? want : open;
}

/** "Sam Rivera" -> "Sam". */
export const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? "";

/** A few names for the first space, made from what the owner already told us. */
export function spaceSuggestions(name: string): string[] {
  const first = firstName(name);
  return [first ? `${first}'s company` : "My company", "Side project", "Home"];
}

/* ---- the draft: answers kept for this tab, so a reload picks up where you were ---- */

const KEY = "polvo.welcome.v2";

type Stored = Pick<
  Answers,
  "name" | "email" | "spaceName" | "leadName" | "leadSeed" | "personality" | "team" | "message"
> & {
  /** The furthest step reached, so a reload that asks for the password again can jump back. */
  furthest: StepId | null;
};

const str = (v: unknown) => (typeof v === "string" ? v : "");
const strOrNull = (v: unknown) => (typeof v === "string" ? v : null);
const STEP_IDS: StepId[] = ["hello", "you", "lead", "team", "space", "code", "check", "ready"];

/** Anything stored may be stale or hand-edited: take only what has the right shape. */
export function readDraft(storage: Storage | null = session()): Stored | null {
  try {
    const raw = storage?.getItem(KEY);
    if (!raw) return null;
    const o = JSON.parse(raw) as Record<string, unknown>;
    const furthest = STEP_IDS.find((s) => s === o.furthest) ?? null;
    const personality =
      PERSONALITIES.find((p) => p.id === o.personality)?.id ?? DEFAULT_PERSONALITY;
    const team =
      Array.isArray(o.team) && o.team.every((x) => typeof x === "string") ? o.team : null;
    return {
      name: str(o.name),
      email: str(o.email),
      spaceName: str(o.spaceName),
      leadName: str(o.leadName),
      leadSeed: strOrNull(o.leadSeed),
      personality,
      team,
      message: strOrNull(o.message),
      furthest,
    };
  } catch {
    return null;
  }
}

/** Saves everything except the password and the setup code. */
export function writeDraft(
  a: Answers,
  furthest: StepId | null,
  storage: Storage | null = session(),
) {
  const stored: Stored = {
    name: a.name,
    email: a.email,
    spaceName: a.spaceName,
    leadName: a.leadName,
    leadSeed: a.leadSeed,
    personality: a.personality,
    team: a.team,
    message: a.message,
    furthest,
  };
  try {
    storage?.setItem(KEY, JSON.stringify(stored));
  } catch {
    /* storage full or blocked: the flow still works, it just won't survive a reload */
  }
}

export function clearDraft(storage: Storage | null = session()) {
  try {
    storage?.removeItem(KEY);
  } catch {
    /* nothing to do */
  }
}

function session(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/** Which of the harness programs can run an agent now. */
export const readyHarnesses = (status: Pick<SetupStatus, "harnesses">) =>
  status.harnesses.filter((h) => h.ready);
