import type { StarterAgent } from "../../api";

/**
 * The main agent first run sets up: the one the owner talks to, which hands work to its team.
 * Pure data and helpers; `Welcome.tsx` draws them. In code it is the "lead"; on screen it is
 * "your main agent".
 */

export interface Personality {
  id: string;
  label: string;
  /** One line under the label. */
  line: string;
  /** The agent editor's trait ids (`AGENT_TRAITS` in `@polvo/shared`), one per group. */
  traits: string[];
  /** What it sounds like, for the preview. */
  sample: string;
}

export const PERSONALITIES: Personality[] = [
  {
    id: "warm",
    label: "Warm & encouraging",
    line: "Friendly, cheers you on, and keeps you posted.",
    traits: ["warm", "steady", "keeps-posted"],
    sample:
      "Love it! Let's start small. I'll get a first draft going with the team and keep you posted.",
  },
  {
    id: "calm",
    label: "Calm & thorough",
    line: "Takes a moment, checks its work, asks before big steps.",
    traits: ["plain", "thorough", "asks-first"],
    sample:
      "Got it. Let me check a couple of things first, then I'll come back with a short plan for you to approve.",
  },
  {
    id: "direct",
    label: "Quick & direct",
    line: "Short answers. Gets on with it and speaks up when it's done.",
    traits: ["plain", "quick", "gets-on"],
    sample: "On it. I'll hand this to the right teammate and ping you when it's done.",
  },
  {
    id: "playful",
    label: "Playful",
    line: "A little humour, never at the cost of being clear.",
    traits: ["playful", "steady", "keeps-posted"],
    sample: "Ooh, a new project! Rolling up all eight sleeves. First stop: a quick plan.",
  },
  {
    id: "polished",
    label: "Polished & precise",
    line: "Polite and exact, like a good assistant at work.",
    traits: ["formal", "thorough", "keeps-posted"],
    sample:
      "Understood. I'll outline the steps, confirm them with you, and report back on each one.",
  },
];

export const DEFAULT_PERSONALITY = "warm";

export const personalityById = (id: string): Personality =>
  PERSONALITIES.find((p) => p.id === id) ?? PERSONALITIES[0]!;

/** Friendly names to suggest. None is a ready-made agent's name. */
export const NAME_IDEAS = [
  "Otto",
  "Mara",
  "Theo",
  "Iris",
  "Milo",
  "Lina",
  "Remy",
  "Tess",
  "Ollie",
  "Nia",
];

/** The next idea after `current` that isn't taken (by a ready-made agent's name). */
export function nextName(current: string, taken: string[] = []): string {
  const no = new Set(taken.map((t) => t.toLowerCase()));
  const ideas = NAME_IDEAS.filter((n) => !no.has(n.toLowerCase()));
  const at = ideas.findIndex((n) => n.toLowerCase() === current.trim().toLowerCase());
  return ideas[(at + 1) % ideas.length] ?? current;
}

export const FACE_COUNT = 6;

/** The faces offered first: the template's own, then a few fixed ones (stable across reloads). */
export function initialFaces(templateSeed: string, chosen: string | null): string[] {
  const fixed = ["lead-sky", "lead-moss", "lead-plum", "lead-sun", "lead-reef", "lead-ink"];
  return unique([chosen, templateSeed, ...fixed]).slice(0, FACE_COUNT);
}

/** Shuffle: keep the chosen face first, and offer new ones next to it. */
export function shuffledFaces(chosen: string, random: () => number = Math.random): string[] {
  const fresh = Array.from(
    { length: FACE_COUNT * 2 },
    () => `face-${Math.floor(random() * 36 ** 6).toString(36)}`,
  );
  return unique([chosen, ...fresh]).slice(0, FACE_COUNT);
}

const unique = (xs: (string | null)[]) =>
  xs.filter((x, i): x is string => !!x && xs.indexOf(x) === i);

/** The template's first message, addressed to the name the owner chose ("Hi." -> "Hi Mara."). */
export const leadMessage = (template: string, name: string): string =>
  name.trim() ? template.replace(/^Hi\b/, `Hi ${name.trim()}`) : template;

/** The team as picked; null = not chosen yet, which means everyone (the default). */
export function chosenTeam(starters: StarterAgent[], team: string[] | null): StarterAgent[] {
  if (team === null) return starters;
  return starters.filter((s) => team.includes(s.id));
}

/** "Pixel", "Pixel and Scout", "Pixel, Juno and Scout". */
export function listNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
