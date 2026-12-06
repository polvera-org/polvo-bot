/**
 * The agent's skills after "/" in the composer. Unlike the app's own commands (`commands.ts`),
 * a skill is not run by the app: "/review-pr look at #12" is sent to the agent as it was typed,
 * and the agent's program takes it from there. The app only offers the names and marks one typed
 * at the start of the box.
 *
 * An app command wins over a skill of the same name (`parseCommand` runs first on send), so such
 * a skill is never offered or marked. So does the retired `/new`: typed alone it shows the hint
 * (`isRetiredNew`) and is never sent.
 */
import { COMMANDS } from "./commands";

export interface SkillCommand {
  name: string;
  description: string;
}

const APP_NAMES = new Set([
  ...COMMANDS.flatMap((c) => [c.name, ...(c.aliases ?? [])]).map((n) => n.slice(1)),
  "new",
]);

const offered = (s: SkillCommand) => !APP_NAMES.has(s.name);

/**
 * Skills to offer for what is in the box: only while it is a single word starting with "/".
 * Names starting with the typed letters come first; from two letters on, also skills with a
 * word of the name or the description starting with them ("/week" finds "plan-week").
 */
export function matchSkills(input: string, skills: readonly SkillCommand[]): SkillCommand[] {
  if (!/^\/[a-z0-9-]*$/i.test(input)) return [];
  const q = input.slice(1).toLowerCase();
  const all = skills.filter(offered);
  if (q === "") return all;
  const starts = all.filter((s) => s.name.startsWith(q));
  if (q.length < 2) return starts;
  const words = (s: SkillCommand) => [...s.name.split("-"), ...s.description.toLowerCase().split(/[^a-z0-9]+/)];
  const byWord = all.filter((s) => !starts.includes(s) && words(s).some((w) => w.startsWith(q)));
  return [...starts, ...byWord];
}

/**
 * The skill typed at the very start of the box ("/review-pr", alone or followed by a space or a
 * new line), for the composer to mark; null when there is none.
 */
export function skillToken(
  text: string,
  skills: readonly SkillCommand[],
): { name: string; length: number } | null {
  const m = /^\/([a-z0-9-]+)(?=\s|$)/.exec(text);
  if (!m) return null;
  const name = m[1]!;
  const known = skills.some((s) => s.name === name && offered(s));
  return known ? { name, length: m[0].length } : null;
}
