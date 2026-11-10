/**
 * First messages to offer in a thread nobody has written in yet. They come from what the agent is
 * for, so the first tap already asks for real work.
 */

export interface StarterInput {
  name: string;
  /** One line: what the agent is for. */
  job: string;
  /** Names of the skills it has. */
  skills: readonly string[];
  /** The folder it works in, as the owner named it. Null: none. */
  workspace: string | null;
  /** It may hand work to other agents. */
  canAsk: boolean;
}

const lowerFirst = (s: string) => (s === "" ? s : s[0]!.toLowerCase() + s.slice(1));
const noStop = (s: string) => s.trim().replace(/[.。!]+$/, "");

/** Two or three short first messages, the most specific first. Never more than three. */
export function startersFor(a: StarterInput): string[] {
  const out: string[] = [];
  const job = noStop(a.job);
  if (a.workspace) out.push(`Have a look around ${a.workspace} and tell me what you see`);
  const skill = a.skills[0];
  if (skill) out.push(`Show me what you can do with ${lowerFirst(noStop(skill))}`);
  if (job !== "") out.push(`What would you start with today?`);
  if (a.canAsk && out.length < 3) out.push("Who can you ask for help, and with what?");
  out.push("What can you help me with?");
  return [...new Set(out)].slice(0, 3);
}
