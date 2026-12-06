/*
 * The waitlist form, read from its definition (form.json, a copy of the forms server's canonical
 * forms/waitlist.json in polvo-cloud: change both together) so the page renders without fetching anything. No React here: which fields a step shows,
 * the order options are offered in, and what a step sends.
 */
import definition from "./form.json";

export interface FormOption {
  value: string;
  label: string;
}

/** `select` is one choice, `multi` several (`max`, `exclusive`). */
export type FieldType = "email" | "select" | "multi" | "text" | "textarea" | "checkbox";

export interface FormField {
  name: string;
  type: FieldType;
  label: string;
  step: number;
  required: boolean;
  help?: string;
  placeholder?: string;
  maxLength?: number;
  max?: number;
  options?: FormOption[];
  shuffle?: boolean;
  pinLast?: string[];
  exclusive?: string[];
  showIf?: { field: string; equals: string };
  default?: boolean;
}

export interface FormDefinition {
  slug: string;
  title: string;
  version: number;
  /** A field a person never sees; a bot that fills it is dropped by the server. */
  honeypot?: string;
  steps: { step: number; title: string }[];
  hidden: string[];
  fields: FormField[];
}

/** One answer: a choice, several, some text, a tick. `null` is skipped. */
export type Answer = string | string[] | boolean | null;
export type Answers = Readonly<Record<string, Answer>>;

export const FORM = definition as FormDefinition;

export const STEP_COUNT = FORM.steps.length;

export function stepTitle(step: number, form: FormDefinition = FORM): string {
  return form.steps.find((s) => s.step === step)?.title ?? "";
}

export function isVisible(field: FormField, answers: Answers): boolean {
  if (!field.showIf) return true;
  return answers[field.showIf.field] === field.showIf.equals;
}

/** The fields a step shows, given what has been answered so far. */
export function visibleFields(step: number, answers: Answers, form: FormDefinition = FORM) {
  return form.fields.filter((f) => f.step === step && isVisible(f, answers));
}

/**
 * The order options are offered in. A scale keeps its order; a list is shuffled once per visitor
 * (`random` is the source, so a test can fix it) with the honest exits (`pinLast`) kept last.
 */
export function orderOptions(field: FormField, random: () => number = Math.random): FormOption[] {
  const options = field.options ?? [];
  if (!field.shuffle) return [...options];
  const pinned = new Set(field.pinLast ?? []);
  const free = options.filter((o) => !pinned.has(o.value));
  for (let i = free.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [free[i], free[j]] = [free[j]!, free[i]!];
  }
  return [...free, ...options.filter((o) => pinned.has(o.value))];
}

/** Every field's options in the order this visitor sees them. */
export function orderAll(form: FormDefinition = FORM, random: () => number = Math.random) {
  return Object.fromEntries(
    form.fields.filter((f) => f.options).map((f) => [f.name, orderOptions(f, random)]),
  ) as Record<string, FormOption[]>;
}

/**
 * A tap on a multi-choice option. An exclusive option ("None yet") clears the rest and is cleared
 * by any other; at the cap (`max`) a further pick is ignored until one is taken off.
 */
export function toggleMulti(field: FormField, current: readonly string[], value: string): string[] {
  if (current.includes(value)) return current.filter((v) => v !== value);
  const exclusive = new Set(field.exclusive ?? []);
  if (exclusive.has(value)) return [value];
  const kept = current.filter((v) => !exclusive.has(v));
  if (field.max !== undefined && kept.length >= field.max) return kept;
  return [...kept, value];
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isEmail(value: string): boolean {
  return EMAIL.test(value.trim());
}

/** A label's "(https://...)" references, as links, and the label without them. */
export function splitLinks(label: string): { text: string; links: { href: string; url: string }[] } {
  const links: { href: string; url: string }[] = [];
  const text = label.replace(/ \((https?:\/\/[^)\s]+)\)/g, (_, url: string) => {
    /* the page lives on that site: link by path, so a preview links to its own copy */
    links.push({ href: new URL(url).pathname, url });
    return "";
  });
  return { text, links };
}

/** What one answer is stored as: empty and unanswered become `null`, never a default. */
function stored(field: FormField, value: Answer | undefined): Answer {
  if (field.type === "checkbox") return value === true;
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) return value.length > 0 ? value : null;
  if (typeof value === "string") {
    const text = value.trim();
    return text === "" ? null : text;
  }
  return value;
}

/**
 * What a step sends: every field of the step, including one hidden by its condition (as `null`,
 * so an answer left behind by changing "Yes" to "No" is cleared on the server too).
 */
export function stepAnswers(
  step: number,
  answers: Answers,
  form: FormDefinition = FORM,
): Record<string, Answer> {
  return Object.fromEntries(
    form.fields
      .filter((f) => f.step === step)
      .map((f) => [f.name, isVisible(f, answers) ? stored(f, answers[f.name]) : null]),
  );
}

/** A skipped step: every field `null` (a checkbox step is never skipped). */
export function skippedAnswers(step: number, form: FormDefinition = FORM) {
  return Object.fromEntries(
    form.fields.filter((f) => f.step === step).map((f) => [f.name, null]),
  ) as Record<string, Answer>;
}

/** The required fields of a step that are not filled in yet. */
export function missingRequired(step: number, answers: Answers, form: FormDefinition = FORM) {
  return visibleFields(step, answers, form).filter((f) => {
    if (!f.required) return false;
    const value = answers[f.name];
    if (f.type === "checkbox") return value !== true;
    if (f.type === "email") return typeof value !== "string" || !isEmail(value);
    return stored(f, value) === null;
  });
}
