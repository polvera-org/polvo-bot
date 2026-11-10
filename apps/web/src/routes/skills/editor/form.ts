import { SKILL_BODY_MAX } from "@polvo/shared";

import type { Skill } from "../../../api";
import { hasChanges, lineDiff } from "../../../lib/diff";
import { skillSlug, skillTitle } from "../../../lib/skills";

/** Everything the owner can change on this screen. Name and description come after the writing. */
export interface SkillForm {
  body: string;
  /** The name in plain words ("Fact check"). It is stored as `skillSlug(name)`. */
  name: string;
  /** The name follows the title of the writing until the owner types one of their own. */
  nameTouched: boolean;
  description: string;
  /** Agents that have this skill. */
  agents: string[];
}

export const blankForm = (): SkillForm => ({
  body: "",
  name: "",
  nameTouched: false,
  description: "",
  agents: [],
});

export const formFromSkill = (skill: Skill, agentIds: string[]): SkillForm => ({
  body: skill.body,
  name: skillTitle(skill.name),
  nameTouched: true,
  description: skill.description,
  agents: [...agentIds].sort(),
});

const sameSet = (a: string[], b: string[]) =>
  a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);

/** Compared on what is saved. `nameTouched` is only about how the name gets filled in. */
export const sameForm = (a: SkillForm, b: SkillForm): boolean =>
  a.body === b.body &&
  a.name === b.name &&
  a.description === b.description &&
  sameSet(a.agents, b.agents);

// ---- reading the writing --------------------------------------------------------------------

const plain = (line: string) =>
  line
    .replace(/^#{1,6}\s+/, "")
    .replace(/[*_`>]/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .trim();

/** The title of the page: its first `# heading`, else its first line. Empty when there is no text. */
export function titleOf(body: string): string {
  const lines = body.split("\n");
  const h = lines.find((l) => /^#{1,3}\s+\S/.test(l));
  const line = h ?? lines.find((l) => l.trim() !== "") ?? "";
  return plain(line).slice(0, 80);
}

/** The first plain sentence after the title, without list marks. */
export function firstSentence(body: string): string {
  const para = body
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l !== "" && !/^(#|[-*>]|\d+[.)]|```|<!--)/.test(l));
  if (!para) return "";
  const s = plain(para);
  const cut = s.match(/^.*?[.!?](\s|$)/)?.[0] ?? s;
  return cut.trim().slice(0, 160);
}

/** "Fact check!" → "fact-check": what SKILL.md wants for a name. */
export function slugName(text: string): string {
  const words = text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .slice(0, 5);
  return words.join("-").slice(0, 64);
}

/** A name from the title of the writing, in plain words: "# Fact check!" → "Fact check". */
export const suggestName = (body: string): string => skillTitle(slugName(titleOf(body)));

const VERBS =
  /^(build|write|make|create|review|check|draft|summari[sz]e|turn|plan|outline|fix|add|use|run|explain|answer|reply|find|research|design|prepare|edit|translate|test|clean|organi[sz]e|publish|set up|answer)\b/i;

/** A starting "use this when…" line from the writing. The owner edits it; an agent reads it. */
export function suggestDescription(body: string): string {
  const title = titleOf(body).replace(/[.!?:\s]+$/, "");
  if (!title) return "";
  const t = title[0]!.toLowerCase() + title.slice(1);
  const lead = VERBS.test(t)
    ? `Use this when asked to ${t}`
    : `Use this when the task is about ${t}`;
  const more = firstSentence(body);
  const out = more && more.toLowerCase() !== title.toLowerCase() ? `${lead}. ${more}` : `${lead}.`;
  return out.slice(0, 300);
}

// ---- checking -------------------------------------------------------------------------------

export interface FormErrors {
  body?: string;
  name?: string;
  description?: string;
}

/**
 * What is wrong with a name, if anything. The owner types plain words; `taken` holds the stored
 * names of the other skills, so two names that would be stored alike count as the same.
 */
export function nameProblem(name: string, taken: string[]): string | undefined {
  const n = name.trim();
  if (!n) return "Give it a short name, like Fact check.";
  if (n.length > 64) return "Keep the name under 64 characters.";
  const stored = skillSlug(n);
  if (!stored) return "Use letters or numbers in the name, like Fact check.";
  if (taken.includes(stored)) return "You already have a skill with that name. Try another.";
  return undefined;
}

export function validate(form: SkillForm, taken: string[]): FormErrors {
  const e: FormErrors = {};
  if (!form.body.trim()) e.body = "Write a few lines first: what the agent should do, and how.";
  else if (form.body.length > SKILL_BODY_MAX)
    e.body = "That is too long for one skill. Split it in two.";
  const n = nameProblem(form.name, taken);
  if (n) e.name = n;
  const d = form.description.trim();
  if (!d)
    e.description =
      'Say when to use it, starting "Use this when…". "Suggest one" can start you off.';
  else if (d.length > 1024)
    e.description = "Keep this under 1,000 characters. One or two sentences is plenty.";
  return e;
}

// ---- what changed ---------------------------------------------------------------------------

export interface Change {
  key: string;
  title: string;
  /** Before and after as short text, or a line diff for the writing. */
  before?: string;
  after?: string;
  diff?: ReturnType<typeof lineDiff>;
}

export function changeList(
  base: SkillForm,
  form: SkillForm,
  agentName: (id: string) => string,
): Change[] {
  const out: Change[] = [];
  if (base.body !== form.body) {
    const diff = lineDiff(base.body, form.body);
    if (hasChanges(diff)) out.push({ key: "body", title: "The writing", diff });
  }
  if (base.name !== form.name)
    out.push({ key: "name", title: "Name", before: base.name, after: form.name });
  if (base.description !== form.description)
    out.push({
      key: "description",
      title: "When to use it",
      before: base.description,
      after: form.description,
    });
  const added = form.agents.filter((a) => !base.agents.includes(a));
  const removed = base.agents.filter((a) => !form.agents.includes(a));
  if (added.length)
    out.push({ key: "added", title: "Given to", after: added.map(agentName).join(", ") });
  if (removed.length)
    out.push({
      key: "removed",
      title: "Taken away from",
      after: removed.map(agentName).join(", "),
    });
  return out;
}

// ---- a plain outline for when the helper is off --------------------------------------------

export interface WizardAnswers {
  purpose: string;
  goodResult: string;
  rules: string;
  example: string;
}
export const blankAnswers = (): WizardAnswers => ({
  purpose: "",
  goodResult: "",
  rules: "",
  example: "",
});

const cap = (t: string) => {
  const x = t.trim().replace(/[.\s]+$/, "");
  return x ? x[0]!.toUpperCase() + x.slice(1) : x;
};

/** A sensible outline to fill in by hand, shaped by whatever the owner has answered. */
export function outlineFrom(a: WizardAnswers): { name: string; description: string; body: string } {
  const purpose = cap(a.purpose);
  const title = purpose ? purpose.split(/\s+/).slice(0, 5).join(" ") : "Name of the skill";
  const lines = [
    `# ${title}`,
    "",
    purpose ? `${purpose}.` : "One line on what the agent should be able to do.",
    "",
    "## Steps",
    "1. First, …",
    "2. Then, …",
    "3. Finally, …",
    "",
    "## A good result",
    a.goodResult.trim()
      ? `- ${cap(a.goodResult)}.`
      : "- What the owner should see when it is done.",
    "",
    "## Rules",
    a.rules.trim() ? `- ${cap(a.rules)}.` : "- Things to always do, and things to never do.",
  ];
  if (a.example.trim()) lines.push("", "## Example", "", a.example.trim());
  const body = lines.join("\n") + "\n";
  return {
    name: purpose ? skillTitle(slugName(title)) : "",
    description: purpose ? suggestDescription(body) : "",
    body,
  };
}
