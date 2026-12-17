import type { Element, ElementContent, Root } from "hast";
import css from "highlight.js/lib/languages/css";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import { createLowlight } from "lowlight";

/** The languages a diff is coloured in. TSX is `typescript`, JSX and MJS are `javascript`. */
export type DiffLang = "typescript" | "javascript" | "sql" | "markdown" | "json" | "css" | "yaml";

/** What a piece of code is, each read in its `--polvo-code-*` colour. */
export type CodeTokenKind =
  "comment" | "keyword" | "string" | "number" | "fn" | "attr" | "variable";

/** One run of a line's text; `kind` null is plain text in the line's own colour. */
export interface CodeToken {
  kind: CodeTokenKind | null;
  text: string;
}

/**
 * highlight.js class (without `hljs-`) → kind. Markdown.css colours fenced code by the same
 * table (a test holds the two together). null: the class resets to plain text, as the code inside
 * a template literal's `${}` does.
 */
export const HLJS_KINDS: Readonly<Record<string, CodeTokenKind | null>> = {
  comment: "comment",
  quote: "comment",
  meta: "comment",
  keyword: "keyword",
  "selector-tag": "keyword",
  doctag: "keyword",
  literal: "keyword",
  built_in: "keyword",
  string: "string",
  regexp: "string",
  addition: "string",
  symbol: "string",
  code: "string",
  number: "number",
  bullet: "number",
  title: "fn",
  section: "fn",
  "selector-id": "fn",
  "selector-class": "fn",
  attr: "attr",
  attribute: "attr",
  type: "attr",
  class: "attr",
  variable: "variable",
  "template-variable": "variable",
  name: "variable",
  tag: "variable",
  deletion: "variable",
  subst: null,
};

/**
 * Above this many characters in one block the lines are plain text. Highlighting runs while the
 * diff renders and cannot be interrupted, and highlight.js is quadratic on some shapes (Markdown
 * `[` repeated: 0.8 s at 20 000 characters, 9 s at 64 000), so the cap keeps the worst case short.
 */
export const HIGHLIGHT_MAX_CHARS = 16_000;

const GRAMMARS = { css, javascript, json, markdown, sql, typescript, yaml } as const;
// xml is not a diff language of its own: TSX and JSX tags, and HTML inside Markdown, are written
// in it, and a grammar can only hand off to a registered one
const lowlight = createLowlight({ ...GRAMMARS, xml });

const EXTENSIONS: Readonly<Record<string, DiffLang>> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  sql: "sql",
  md: "markdown",
  markdown: "markdown",
  json: "json",
  jsonc: "json",
  css: "css",
  yaml: "yaml",
  yml: "yaml",
};

/** The language of a file by its extension (any case, `/` or `\` folders), or undefined. */
export function languageForPath(path: string): DiffLang | undefined {
  const name = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
  const dot = name.lastIndexOf(".");
  if (dot < 0) return undefined;
  return EXTENSIONS[name.slice(dot + 1).toLowerCase()];
}

const plain = (lines: readonly string[]): CodeToken[][] =>
  lines.map((text) => (text === "" ? [] : [{ kind: null, text }]));

/**
 * Colours `lines` as one block, so a comment or string over several lines stays right, then splits
 * the result back into one token list per line (same count, same text). Plain text for no or an
 * unknown language, past `HIGHLIGHT_MAX_CHARS`, or if anything fails: it never throws, whatever the
 * input. It runs synchronously and a slow call cannot be interrupted, hence the size cap. Tokens
 * are data, never markup: render each as a text node.
 */
export function highlightLines(
  lines: readonly string[],
  lang: DiffLang | undefined,
): CodeToken[][] {
  if (lines.length === 0) return [];
  const source = lines.join("\n");
  if (!lang || !Object.hasOwn(GRAMMARS, lang) || source.length > HIGHLIGHT_MAX_CHARS) {
    return plain(lines);
  }
  // Any failure past this point (a grammar error, a tree too deep, anything unforeseen) falls
  // back to plain text: the input is untrusted and a throw would blank the screen drawing it.
  try {
    const out = tokenLines(lowlight.highlight(lang, source));
    // the grammar never adds or drops a newline; if it ever did, the lines would not match
    return out.length === lines.length ? out : plain(lines);
  } catch {
    return plain(lines);
  }
}

type Children = readonly (ElementContent | Root["children"][number])[];

/**
 * The tree's text as one token list per line. Iterative, with its own stack: highlight.js nests a
 * span per `${` or bracket, and a few KB of input can nest thousands deep.
 */
function tokenLines(tree: Root): CodeToken[][] {
  const out: CodeToken[][] = [[]];
  const push = (text: string, kind: CodeTokenKind | null) => {
    const parts = text.split("\n");
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) out.push([]);
      const part = parts[i]!;
      if (part === "") continue;
      const line = out[out.length - 1]!;
      const last = line[line.length - 1];
      if (last && last.kind === kind) last.text += part;
      else line.push({ kind, text: part });
    }
  };
  const stack: { nodes: Children; at: number; kind: CodeTokenKind | null }[] = [
    { nodes: tree.children, at: 0, kind: null },
  ];
  while (stack.length > 0) {
    const top = stack[stack.length - 1]!;
    if (top.at >= top.nodes.length) {
      stack.pop();
      continue;
    }
    const node = top.nodes[top.at++]!;
    if (node.type === "text") push(node.value, top.kind);
    else if (node.type === "element") {
      stack.push({ nodes: node.children, at: 0, kind: kindOf(node, top.kind) });
    }
  }
  return out;
}

/** The kind an element sets for its text: its first known hljs class, else its parent's. */
function kindOf(node: Element, inherited: CodeTokenKind | null): CodeTokenKind | null {
  const names = node.properties.className;
  if (!Array.isArray(names)) return inherited;
  for (const name of names) {
    if (typeof name !== "string" || !name.startsWith("hljs-")) continue;
    const cls = name.slice(5);
    if (Object.hasOwn(HLJS_KINDS, cls)) return HLJS_KINDS[cls] ?? null;
  }
  return inherited;
}
