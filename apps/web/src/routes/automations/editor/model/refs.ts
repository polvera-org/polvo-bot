// A text field that holds references reads them as chips: the stored text keeps the real
// reference (`{{nodes.ask.output.text}}`), the field shows a token with its plain name
// (`⟨Scout's answer⟩`) drawn as a chip, and typing around it never breaks it.
import { findTemplates } from "@polvo/shared";

export const OPEN = "⟨";
export const CLOSE = "⟩";
const TOKEN_RE = /⟨([^⟨⟩\n]+)⟩/g;

/** Stored text → what the field shows. References with no known name stay as written. */
export function toDisplay(stored: string, nameOf: (raw: string) => string | undefined): string {
  let out = "";
  let at = 0;
  for (const part of findTemplates(stored)) {
    out += stored.slice(at, part.index);
    const name = nameOf(part.raw);
    out += name ? `${OPEN}${name}${CLOSE}` : part.raw;
    at = part.index + part.raw.length;
  }
  return out + stored.slice(at);
}

/** What the field shows → stored text. A token whose name is unknown stays plain text. */
export function toStored(display: string, rawOf: (name: string) => string | undefined): string {
  return display.replace(TOKEN_RE, (whole, name: string) => rawOf(name) ?? whole);
}

export interface Segment {
  text: string;
  /** Set for a token that is a known reference. */
  chip?: boolean;
}

/** The shown text cut into plain runs and chips, for drawing the chips behind the field. */
export function segments(display: string, known: (name: string) => boolean): Segment[] {
  const out: Segment[] = [];
  let at = 0;
  for (const m of display.matchAll(TOKEN_RE)) {
    if (!known(m[1]!)) continue;
    if (m.index > at) out.push({ text: display.slice(at, m.index) });
    out.push({ text: m[0], chip: true });
    at = m.index + m[0].length;
  }
  if (at < display.length) out.push({ text: display.slice(at) });
  return out;
}

/** The token that ends exactly at `pos`, or starts there, for deleting a chip in one key press. */
export function tokenAt(
  display: string,
  pos: number,
  side: "before" | "after",
): { start: number; end: number } | null {
  for (const m of display.matchAll(TOKEN_RE)) {
    const start = m.index;
    const end = start + m[0].length;
    if (side === "before" && end === pos) return { start, end };
    if (side === "after" && start === pos) return { start, end };
  }
  return null;
}

/** Inserts a token at the caret, with a space on either side where words would touch. */
export function insertToken(
  display: string,
  selStart: number,
  selEnd: number,
  name: string,
): { text: string; caret: number } {
  const before = display.slice(0, selStart);
  const after = display.slice(selEnd);
  const lead = before && !/\s$/.test(before) ? " " : "";
  const trail = after && !/^[\s.,;:!?)]/.test(after) ? " " : "";
  const token = `${lead}${OPEN}${name}${CLOSE}${trail}`;
  return { text: before + token + after, caret: before.length + token.length };
}
