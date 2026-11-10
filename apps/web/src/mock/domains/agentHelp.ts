/**
 * Stand-in for the real writing helper (AGT-4): plausible text from the same inputs, no model.
 * The real helper needs a key the owner may not have set; `setHelperAvailable(false)` plays that.
 */
let available = true;

export const setHelperAvailable = (on: boolean): void => {
  available = on;
};
export const isHelperAvailable = (): boolean => available;

/** "A sentence about a job" → the verb phrase, without a trailing full stop. */
const phrase = (job: string) => job.trim().replace(/[.\s]+$/, "");
const lower = (s: string) => (s ? s[0]!.toLowerCase() + s.slice(1) : s);

export function draftInstructions(name: string, job: string, traitLines: string[]): string {
  const j = phrase(job);
  const lines = [
    `You are ${name}, who ${lower(j)}.`,
    "",
    "## How you work",
    "- Start by making sure you understand what is being asked. If it is unclear, ask one short question before you begin.",
    "- Do the work in small steps and say what you did, in plain words.",
    "- When you are unsure, say so and say why. Never present a guess as a fact.",
    ...traitLines.map((l) => `- ${l}`),
    "",
    "## Ground rules",
    "- Stay inside your job. If a request belongs to someone else on the team, say who and offer to hand it over.",
    "- Ask before you do anything that cannot be undone.",
    "- End with what you finished and what is left, if anything.",
  ];
  return lines.join("\n");
}

export function reviseInstructions(
  name: string,
  instructions: string,
  request: string,
): { instructions: string; summary: string } {
  const ask = request.toLowerCase();
  if (/short|tight|trim|cut|brief|less/.test(ask)) {
    const kept = instructions
      .split("\n")
      .filter(
        (l, i, all) =>
          !l.startsWith("- ") || all.slice(0, i).filter((x) => x.startsWith("- ")).length < 4,
      );
    return { instructions: kept.join("\n").trim(), summary: "Cut it down to the main rules." };
  }
  if (/tone|voice|polite|friendly|formal/.test(ask)) {
    return {
      instructions: `${instructions.trim()}\n\n## Tone\n- Speak to one person, plainly and kindly. No exclamation marks, no filler.`,
      summary: "Added a short rule about tone.",
    };
  }
  const rule = request
    .trim()
    .replace(/^(please\s+)?(add|include)\s+(a\s+)?(rule\s+)?(about|that|to)?\s*/i, "");
  return {
    instructions: `${instructions.trim()}\n\n## Also\n- ${rule.charAt(0).toUpperCase()}${rule.slice(1).replace(/[.\s]+$/, "")}. (${name})`,
    summary: "Added what you asked for at the end.",
  };
}
