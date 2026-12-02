import { GITHUB_BUNDLE_KEYS } from "@polvo/shared";
import { agentAvatarSpec } from "@polvo/ui";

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
    line: "Friendly. Keeps you posted.",
    traits: ["warm", "steady", "keeps-posted"],
    sample:
      "Love it! Let's start small. I'll get a first draft going with the team and keep you posted.",
  },
  {
    id: "calm",
    label: "Calm & thorough",
    line: "Checks first. Asks before big steps.",
    traits: ["plain", "thorough", "asks-first"],
    sample:
      "Got it. Let me check a couple of things first, then I'll come back with a short plan for you to approve.",
  },
  {
    id: "direct",
    label: "Quick & direct",
    line: "Short answers. Gets on with it.",
    traits: ["plain", "quick", "gets-on"],
    sample: "On it. I'll hand this to the right teammate and ping you when it's done.",
  },
  {
    id: "playful",
    label: "Playful",
    line: "A little humour. Always clear.",
    traits: ["playful", "steady", "keeps-posted"],
    sample: "Ooh, a new project! Rolling up all eight sleeves. First stop: a quick plan.",
  },
  {
    id: "polished",
    label: "Polished & precise",
    line: "Polite and exact.",
    traits: ["formal", "thorough", "keeps-posted"],
    sample:
      "Understood. I'll outline the steps, confirm them with you, and report back on each one.",
  },
];

export const DEFAULT_PERSONALITY = "warm";

export const personalityById = (id: string): Personality =>
  PERSONALITIES.find((p) => p.id === id) ?? PERSONALITIES[0]!;

/** Friendly names to suggest: Ori first (the catalog's main agent), then names no ready-made agent has. */
export const NAME_IDEAS = [
  "Ori",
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

/*
 * Looks. An agent's look is what the character engine draws for its avatar seed: one crayon, one
 * head, at most one accessory (`agentAvatarSpec`). Setup saves the seed, so the look picked here
 * is the same drawing on every screen.
 */

export const LOOK_COUNT = 6;

/**
 * The looks offered first, after the template's own (Polvo: sky, no accessory). Fixed seeds, so
 * a reload offers the same ones; each draws a different crayon with a different accessory, and
 * none is a crayon the ready-made team wears:
 * coral + sprout, moss + beret, sand + pencil, stone + glasses, lilac + cap.
 */
export const FIRST_LOOKS = [
  "lead-coral-3",
  "lead-moss-2",
  "lead-sand-4",
  "lead-stone-14",
  "lead-lilac",
];

/** The looks offered first: the chosen one, the template's own, then the fixed ones. */
export function initialLooks(templateSeed: string, chosen: string | null): string[] {
  return distinct([chosen, templateSeed, ...FIRST_LOOKS]);
}

/**
 * Shuffle: the chosen look stays first, the ones in `keep` stay on offer (the template's own, so
 * Polvo's look is never lost), and new ones are dealt beside them.
 */
export function shuffledLooks(
  chosen: string,
  random: () => number = Math.random,
  keep: string[] = [],
): string[] {
  const fresh = Array.from(
    { length: LOOK_COUNT * 6 },
    () => `look-${Math.floor(random() * 36 ** 6).toString(36)}`,
  );
  return distinct([chosen, ...keep, ...fresh]);
}

/**
 * The first `LOOK_COUNT` seeds, one per crayon while there are enough to choose from: two
 * octopuses in the same colour read as the same one.
 */
function distinct(seeds: (string | null)[]): string[] {
  const all = seeds.filter((s, i): s is string => !!s && seeds.indexOf(s) === i);
  const colors = new Set<string>();
  const out = all.filter((seed) => {
    const { color } = agentAvatarSpec(seed);
    if (colors.has(color) || colors.size >= LOOK_COUNT) return false;
    colors.add(color);
    return true;
  });
  for (const seed of all) if (out.length < LOOK_COUNT && !out.includes(seed)) out.push(seed);
  return out;
}

const ACCESSORY_WORDS: Record<string, string> = {
  glasses: "glasses",
  cap: "a cap",
  beret: "a beret",
  visor: "a visor",
  headset: "a headset",
  pencil: "a pencil",
  sprout: "a sprout",
};

/** A look in words, for a screen reader: "Polvo's own", "moss with a beret", "sand". */
export function lookName(seed: string): string {
  const { color, accessory } = agentAvatarSpec(seed);
  const wears = ACCESSORY_WORDS[accessory];
  if (color === "sky" && !wears) return "Polvo's own";
  return wears ? `${color} with ${wears}` : color;
}

/** True when the seed draws Polvo itself: sky, no accessory. */
export const isPolvoLook = (seed: string): boolean => lookName(seed) === "Polvo's own";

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

/**
 * Wren and Bram are also the GitHub plugin's reviewer and fixer: its automations ask the same two
 * agents, so picking them here and connecting GitHub later makes no second pair. One line under
 * the team says so, for whichever of the two is picked; null when neither is.
 */
export function githubNote(team: StarterAgent[]): string | null {
  const wren = team.find((s) => s.id === GITHUB_BUNDLE_KEYS.reviewer)?.name;
  const bram = team.find((s) => s.id === GITHUB_BUNDLE_KEYS.fixer)?.name;
  if (wren && bram)
    return `Once GitHub is connected, ${wren} can review your pull requests and ${bram} can fix what the review found.`;
  if (wren) return `Once GitHub is connected, ${wren} can review your pull requests.`;
  if (bram) return `Once GitHub is connected, ${bram} can fix what a pull request review found.`;
  return null;
}
