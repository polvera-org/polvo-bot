import type { SetupStatus } from "../../api";
import { DEFAULT_PERSONALITY, PERSONALITIES } from "./lead";

/**
 * The first run's steps before the account exists, their order, what each needs before you may
 * leave it, and the draft that survives a reload. Pure: the screen in `Welcome.tsx` draws it.
 * After the account, `/start` (`startFlow.ts`) connects a program and sends the first message.
 */

export type StepId = "you" | "lead";

export interface Answers {
  name: string;
  email: string;
  /** Never stored: kept in memory only, so a reload asks for it again. */
  password: string;
  /** Never stored either. Prefilled from the installer's link (`#code=…`) when it has one. */
  setupCode: string;
  /** The main agent's name. Filled with the template's name when the flow opens. */
  leadName: string;
  /** The main agent's avatar seed; null = the template's own. */
  leadSeed: string | null;
  /** A `PERSONALITIES` id. */
  personality: string;
  /** Starter ids on the main agent's team; null = not chosen, which means all of them. */
  team: string[] | null;
  /** The first message, once the owner has edited it; null = the suggestion. */
  message: string | null;
}

export const emptyAnswers = (): Answers => ({
  name: "",
  email: "",
  password: "",
  setupCode: "",
  leadName: "",
  leadSeed: null,
  personality: DEFAULT_PERSONALITY,
  team: null,
  message: null,
});

/**
 * The steps this install shows, in order: who you are, then the main agent (with its team one
 * "Change" away). Without a main agent in the catalog, `lead` is the team checklist; with neither,
 * only `you`. The setup code is a field on `you`, not a step.
 */
export function stepsFor(
  status: Pick<SetupStatus, "starters"> & Partial<Pick<SetupStatus, "lead">>,
): StepId[] {
  return status.lead || status.starters.length > 0 ? ["you", "lead"] : ["you"];
}

/** The first space's name: the owner's, as a messenger names a chat. Renamed in General. */
export const defaultSpaceName = (name: string): string => {
  const first = firstName(name);
  return first ? `${first}'s space` : "My space";
};

export const MIN_PASSWORD = 8;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type FieldErrors = Partial<
  Record<"name" | "email" | "password" | "setupCode" | "leadName", string>
>;

/**
 * What is missing on a step, in words that say what to do. Empty = the step is done. `taken`:
 * names the main agent may not have (the ready-made agents', so a hand-off finds the right one).
 * `codeRequired`: the server asks for the setup code. `lead`: the catalog has a main agent (else
 * the step is the team checklist, which asks nothing).
 */
export function problems(
  step: StepId,
  a: Answers,
  o: { taken?: string[]; codeRequired?: boolean; lead?: boolean } = {},
): FieldErrors {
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
    if (o.codeRequired && a.setupCode.trim() === "")
      e.setupCode = "Paste the setup code from the install.";
  }
  if (step === "lead" && o.lead !== false) {
    const name = a.leadName.trim();
    const clash = (o.taken ?? []).find((t) => t.toLowerCase() === name.toLowerCase());
    if (name === "") e.leadName = "Give your main agent a name. You can change it later.";
    else if (clash)
      e.leadName = `${clash} is a ready-made agent's name. Pick another, so the two don't get mixed up.`;
  }
  return e;
}

type ProblemOptions = Parameters<typeof problems>[2];

export const isDone = (step: StepId, a: Answers, o?: ProblemOptions) =>
  Object.keys(problems(step, a, o)).length === 0;

/** The first step that still needs an answer, or the last one when all are done. */
export function firstOpenStep(steps: StepId[], a: Answers, o?: ProblemOptions): StepId {
  return steps.find((s) => !isDone(s, a, o)) ?? steps[steps.length - 1]!;
}

/**
 * Where a requested step may actually open: never past a step that still needs an answer (a
 * deep link, a reload without the password, an old address such as `?step=space`).
 */
export function resolveStep(
  steps: StepId[],
  requested: string | null,
  a: Answers,
  o?: ProblemOptions,
): StepId {
  const want = steps.find((s) => s === requested) ?? "you";
  const open = firstOpenStep(steps, a, o);
  return steps.indexOf(want) <= steps.indexOf(open) ? want : open;
}

/**
 * The setup code in the installer's link: `/welcome#code=…`. After `#`, so the browser never
 * sends it to a server or a proxy log; the page reads it, then takes it out of the address.
 */
export function codeFromHash(hash: string): string {
  try {
    return new URLSearchParams(hash.replace(/^#/, "")).get("code")?.trim() ?? "";
  } catch {
    return "";
  }
}

/** "Sam Rivera" -> "Sam". */
export const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? "";

/* ---- the draft: answers kept for this tab, so a reload picks up where you were ---- */

const KEY = "polvo.welcome.v3";
/** The draft of the eight-step setup, read once for what still applies, then removed. */
const OLD_KEY = "polvo.welcome.v2";

type Stored = Pick<
  Answers,
  "name" | "email" | "leadName" | "leadSeed" | "personality" | "team" | "message"
> & {
  /** The furthest step reached, so a reload that asks for the password again can jump back. */
  furthest: StepId | null;
};

const str = (v: unknown) => (typeof v === "string" ? v : "");
const strOrNull = (v: unknown) => (typeof v === "string" ? v : null);
const STEP_IDS: StepId[] = ["you", "lead"];

/** Anything stored may be stale or hand-edited: take only what has the right shape. */
function parse(raw: string, old: boolean): Stored {
  const o = JSON.parse(raw) as Record<string, unknown>;
  const personality =
    PERSONALITIES.find((p) => p.id === o.personality)?.id ?? DEFAULT_PERSONALITY;
  const team =
    Array.isArray(o.team) && o.team.every((x) => typeof x === "string") ? o.team : null;
  return {
    name: str(o.name),
    email: str(o.email),
    leadName: str(o.leadName),
    leadSeed: strOrNull(o.leadSeed),
    personality,
    team,
    message: strOrNull(o.message),
    // The old steps' names mean nothing now: an old draft starts again on "you".
    furthest: old ? null : (STEP_IDS.find((s) => s === o.furthest) ?? null),
  };
}

/**
 * This tab's draft. A draft from the older setup (v2) is read once, for the name, the email, the
 * main agent, its team and the message (its space name and step are dropped), then removed.
 */
export function readDraft(storage: Storage | null = session()): Stored | null {
  try {
    const raw = storage?.getItem(KEY);
    if (raw) return parse(raw, false);
    const old = storage?.getItem(OLD_KEY);
    if (!old) return null;
    const draft = parse(old, true);
    storage?.removeItem(OLD_KEY);
    storage?.setItem(KEY, JSON.stringify(draft));
    return draft;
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
    storage?.removeItem(OLD_KEY);
  } catch {
    /* nothing to do */
  }
}

export function session(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}
