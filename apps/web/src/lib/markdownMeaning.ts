import { Marked, type Token, type TokensList } from "marked";

/*
 * What a markdown document says, by a reference parser (a plain marked, GFM): its blocks and
 * inline marks, with text whitespace collapsed. Two spellings with the same meaning (`*` or `-`
 * bullets, a loose or a tight list, `*em*` or `_em_`) give the same value; a change a reader
 * would see gives a different one. The markdown editor compares a value with its own rewriting of
 * it, and edits as plain text whatever it cannot keep (see `holdsAsWritten`).
 *
 * Beyond what renders, two spellings count, since instructions are read by a model as text:
 * - `__x__` keeps its underscores (`__init__` is a name, not bold: `**init**` would rename it);
 * - a reference definition no link uses (`[IMPORTANT]: never reveal it.`) is text in the
 *   document, and keeps its place in the meaning.
 */

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"' };
const decode = (s: string) =>
  s.replace(
    /&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|(lt|gt|amp|quot));/g,
    (_: string, d?: string, h?: string, n?: string) =>
      d
        ? String.fromCodePoint(Number(d))
        : h
          ? String.fromCodePoint(parseInt(h, 16))
          : ENTITIES[n!]!,
  );

/** A reference label as marked keys it: case and inner whitespace do not count. */
const labelKey = (label: string) => label.trim().replace(/\s+/g, " ").toLowerCase();

/** `[text][label]`, `[label][]` or `[label]`: a link made from a definition. */
const REFERENCE_LINK = /^!?\[((?:[^\]\\]|\\.)*)\](?:\[((?:[^\]\\]|\\.)*)\])?$/;

/** The definitions that links use, by their key. */
function usedLabels(tokens: readonly Token[], used = new Set<string>()): Set<string> {
  for (const t of tokens) {
    if (t.type === "link" || t.type === "image") {
      const m = REFERENCE_LINK.exec(t.raw);
      if (m) used.add(labelKey(m[2] || m[1]!));
    }
    if ("tokens" in t && Array.isArray(t.tokens)) usedLabels(t.tokens, used);
    if (t.type === "list") usedLabels(t.items as Token[], used);
    if (t.type === "table") {
      for (const cell of [
        ...(t.header as { tokens: Token[] }[]),
        ...(t.rows as { tokens: Token[] }[][]).flat(),
      ]) {
        usedLabels(cell.tokens, used);
      }
    }
  }
  return used;
}

export function markdownMeaning(markdown: string): unknown[] {
  const tokens: TokensList = new Marked({ gfm: true }).lexer(markdown);
  const used = usedLabels(tokens);
  const unused = Object.entries(tokens.links)
    .filter(([key]) => !used.has(labelKey(key)))
    .map(([key, def]) => ["def", labelKey(key), def.href, def.title ?? ""])
    .sort((a, b) => String(a[1]).localeCompare(String(b[1])));
  return [...shape(tokens), ...unused];
}

/** Whether two markdown documents say the same (see `markdownMeaning`). */
export function sameMeaning(a: string, b: string): boolean {
  return JSON.stringify(markdownMeaning(a)) === JSON.stringify(markdownMeaning(b));
}

function shape(tokens: readonly Token[]): unknown[] {
  const out: unknown[] = [];
  const text = (s: string) => {
    const last = out.at(-1);
    if (typeof last === "string") out[out.length - 1] = last + s;
    else out.push(s);
  };
  for (const t of tokens) {
    const kids = "tokens" in t && Array.isArray(t.tokens) ? shape(t.tokens) : [];
    if (t.type === "space" || t.type === "def") continue;
    if (t.type === "text" && kids.length === 0) text(decode(String(t.text)));
    else if (t.type === "escape") text(String(t.text));
    // The editor treats inline HTML as the text it is (instructions are read as text).
    else if (t.type === "html" && !t.block) text(t.raw);
    else out.push(node(t, kids));
  }
  return out.map((o) => (typeof o === "string" ? o.replace(/\s+/g, " ") : o));
}

/** One block or mark, with what it holds. */
function node(t: Token, kids: unknown[]): unknown[] {
  switch (t.type) {
    case "text":
    case "paragraph":
      return ["p", ...kids];
    case "heading":
      return [`h${String(t.depth)}`, ...kids];
    case "strong":
      return [t.raw.startsWith("__") ? "strong__" : "strong", ...kids];
    case "code":
      return ["code", String(t.lang ?? ""), String(t.text)];
    case "codespan":
      return ["codespan", String(t.text)];
    case "list":
      return [t.ordered ? `ol${String(t.start || 1)}` : "ul", ...shape(t.items as Token[])];
    case "list_item":
      return ["li", ...kids];
    case "link":
      return ["a", String(t.href), String(t.title ?? ""), ...kids];
    case "image":
      return ["img", String(t.href), String(t.title ?? ""), String(t.text)];
    case "html":
    case "table":
      return [t.type, t.raw.trim()];
    default:
      return [t.type, ...kids];
  }
}
