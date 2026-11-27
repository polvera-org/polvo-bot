// The system instructions every agent gets: the text of `packages/engine/instructions/system.md`,
// appended to the system prompt of every normal run after the agent's own instructions and the
// run's host lines (`runInstructions`). One markdown file, edited as text; its header comment
// says how to add an instruction and is not sent. Read once when the module loads, so every run
// of the process gets the same bytes.
import { readFileSync } from "node:fs";

/** The file, from `src/runs/` or `dist/runs/` alike: two folders up is the package. */
const FILE = new URL("../../instructions/system.md", import.meta.url);

/** The file's text without its leading comment, trimmed. */
export function systemInstructionsOf(source: string): string {
  return source.replace(/^\s*<!--[\s\S]*?-->/, "").trim();
}

export const SYSTEM_INSTRUCTIONS = systemInstructionsOf(readFileSync(FILE, "utf8"));
