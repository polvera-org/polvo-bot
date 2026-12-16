import {
  mergeAttributes,
  Node,
  type AnyExtension,
  type JSONContent,
  type MarkdownToken,
} from "@tiptap/core";
import { CodeBlock } from "@tiptap/extension-code-block";
import { ListItem, OrderedList } from "@tiptap/extension-list";
import { Markdown, type MarkdownManager } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import { Marked, Tokenizer, type marked, type Tokens } from "marked";

import { sameMeaning } from "./markdownMeaning";

/*
 * The markdown the editor reads and writes. The stored value is the markdown string (agent
 * instructions, which a model reads as plain text), so a round trip must keep the text as written,
 * not only what it renders to. Tiptap's own markdown (pinned, 3.32.0) loses or rewrites some of it;
 * each fix below names what it keeps. `apps/web/test/markdown-round-trip.test.ts` runs the bundled
 * instructions and skills through parse and serialize and fails on any drift.
 *
 * Accepted normalisations (same meaning, a different spelling):
 * - bullets `*` and `+` become `-`; `_em_` becomes `*em*`;
 * - a setext heading becomes `#`; an indented code block becomes a fenced one;
 * - blank lines: a paragraph directly followed by a list gets one, a loose list's go (it becomes
 *   tight), a paragraph after a table or a fence in a list item gets one, and a blank line
 *   inside a fence in a list item carries the item's indent;
 * - reference links become inline links, `<https://…>` stays literal text;
 * - `&lt;`, `&gt;`, `&amp;`, `&quot;` and numeric references become the character;
 * - the trailing newline goes; an empty paragraph made in the editor is written as blank lines,
 *   which read back as none;
 * - a code fence is written with its own character (``` or ~~~), one longer than any run of it
 *   that starts a line inside, and never shorter than three.
 *
 * Whatever else a value holds that the editor would rewrite (a `__dunder__`, a definition no
 * link uses, an unstable link title) fails `holdsAsWritten`, and the field shows that value as
 * plain text instead of rewriting it.
 */

/** The parser: GFM without raw HTML, bare-URL links or checkboxes, all kept as the text they are. */
function createMarked(): typeof marked {
  const instance = new Marked({ gfm: true });
  instance.use({
    tokenizer: {
      // `<placeholder>` in instructions is text, not a tag to drop.
      html: () => undefined,
      tag: () => undefined,
      // A URL stays as typed instead of becoming `[url](url)`.
      url: () => undefined,
      autolink: () => undefined,
      // `- [ ] step` keeps its brackets as text: no checkbox control in the editor, nothing lost.
      list(this: Tokenizer, src: string): Tokens.List | undefined {
        const plain = Object.create(this, {
          options: { value: { ...this.options, gfm: false } },
        }) as Tokenizer;
        return Tokenizer.prototype.list.call(plain, src);
      },
    },
  });
  // Tiptap reads `Lexer`, `defaults`, `use` and `setOptions`, which an instance has; it types the
  // option as the `marked` function only because that is its default.
  return instance as unknown as typeof marked;
}

/**
 * A GFM table, kept as its source: StarterKit has no table, and dropping one loses the owner's
 * text. It edits as plain text, like a code block.
 */
const RawMarkdownBlock = Node.create({
  name: "rawMarkdownBlock",
  group: "block",
  content: "text*",
  marks: "",
  code: true,
  defining: true,
  markdownTokenName: "table",
  parseHTML: () => [{ tag: "pre[data-raw-markdown]", preserveWhitespace: "full" }],
  renderHTML: ({ HTMLAttributes }) => [
    "pre",
    mergeAttributes(HTMLAttributes, { "data-raw-markdown": "", class: "md-editor__raw" }),
    0,
  ],
  parseMarkdown: (token) => {
    const raw = (token.raw ?? "").replace(/\n+$/, "");
    return { type: "rawMarkdownBlock", content: raw ? [{ type: "text", text: raw }] : [] };
  },
  renderMarkdown: (node: JSONContent) => (node.content ?? []).map((c) => c.text ?? "").join(""),
});

/** An image, kept as its source (`![alt](src)`): shown as that text, deleted as one piece. */
const RawMarkdownInline = Node.create({
  name: "rawMarkdownInline",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  markdownTokenName: "image",
  addAttributes: () => ({ raw: { default: "" } }),
  parseHTML: () => [
    {
      tag: "code[data-raw-markdown]",
      getAttrs: (el) => ({ raw: el.textContent ?? "" }),
    },
  ],
  renderHTML: ({ node }) => [
    "code",
    { "data-raw-markdown": "", class: "md-editor__raw-inline" },
    String(node.attrs.raw),
  ],
  parseMarkdown: (token) => ({ type: "rawMarkdownInline", attrs: { raw: token.raw ?? "" } }),
  renderMarkdown: (node: JSONContent) => String(node.attrs?.raw ?? ""),
});

/**
 * Ordered lists through marked's own list tokenizer. Tiptap's replacement strips `indent + marker
 * + 1` columns from an item's continuation lines, one short of `1. `, so a fence or paragraph
 * inside a numbered step gains a space on every save. Still the case in 3.35.1.
 *
 * Its items then go through the list item's own parser, as bullet items do: the ordered list's
 * parser reads a tight item's text without its inline marks, so `**bold**` would come back
 * escaped.
 */
const MarkedOrderedList = OrderedList.extend({
  markdownTokenizer: {
    name: "orderedList",
    level: "block",
    start: () => -1,
    tokenize: () => undefined,
  },
  parseMarkdown: (token, helpers) => {
    if (token.type !== "list" || !token.ordered) return [];
    const start = typeof token.start === "number" ? token.start : 1;
    return {
      type: "orderedList",
      ...(start !== 1 ? { attrs: { start } } : {}),
      content: token.items ? helpers.parseChildren(token.items) : [],
    };
  },
});

/**
 * List items whose every line of text is a paragraph. In a tight item marked gives a run of text
 * as a `text` token, not a paragraph; Tiptap's parser makes only the first one a paragraph, and a
 * later one (text after a table or a fence) lands in the item as bare text: its marks are lost,
 * and on save its backticks and stars are escaped. A table also takes the blank line after it, so
 * marked reads an item with text after a table as tight, whatever the blank lines say (#689).
 */
const ParagraphListItem = ListItem.extend({
  parseMarkdown(token, helpers) {
    const asParagraph = (t: MarkdownToken): MarkdownToken =>
      t.type === "text" && Array.isArray(t.tokens) ? { ...t, type: "paragraph" } : t;
    const tokens = token.type === "list_item" ? token.tokens : undefined;
    const read = this.parent?.(
      tokens ? { ...token, tokens: tokens.map(asParagraph) } : token,
      helpers,
    );
    return read ?? [];
  },
});

/** The longest run of `char` that starts a line of `text` (after up to three spaces). */
function longestLeadingRun(text: string, char: "`" | "~"): number {
  const run = char === "`" ? /^ {0,3}(`+)/gm : /^ {0,3}(~+)/gm;
  let longest = 0;
  for (const m of text.matchAll(run)) longest = Math.max(longest, m[1]!.length);
  return longest;
}

/**
 * Code blocks with a fence that holds them. Tiptap writes three backticks whatever the code
 * holds, so a ```json example inside a ~~~ or ```` block closes it early, and the block comes
 * apart a little more on every save. The source's fence character is kept; its length is one
 * more than any run of it that opens a line inside, three at least.
 */
const FencedCodeBlock = CodeBlock.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      fence: { default: null, rendered: false, keepOnSplit: true },
    };
  },
  parseMarkdown: (token, helpers) => {
    const fence = /^ {0,3}(~{3,}|`{3,})/.exec(token.raw ?? "")?.[1]?.[0] ?? null;
    if (fence === null && token.codeBlockStyle !== "indented") return [];
    return helpers.createNode(
      "codeBlock",
      {
        language: typeof token.lang === "string" && token.lang !== "" ? token.lang : null,
        fence: fence === "~" ? "~" : null,
      },
      token.text ? [helpers.createTextNode(token.text)] : [],
    );
  },
  renderMarkdown: (node, h) => {
    const char = node.attrs?.fence === "~" ? "~" : "`";
    const code = node.content ? h.renderChildren(node.content) : "";
    const fence = char.repeat(Math.max(3, longestLeadingRun(code, char) + 1));
    const language = typeof node.attrs?.language === "string" ? node.attrs.language : "";
    return code === "" ? `${fence}${language}\n${fence}` : `${fence}${language}\n${code}\n${fence}`;
  },
});

const isSpace = (c: string | undefined) => c === undefined || /\s/.test(c);
const isWord = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c);
const PUNCTUATION = /[!-/:-@[-`{-~]/;
/** The references Tiptap decodes on the way in: written as text, they must stay text. */
const DECODED_REFERENCE = /^&(?:#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|lt|gt|quot|amp);/;

/** What starts a block when it opens a line: a heading, quote, list item, fence or underline. */
const LINE_START =
  /^( {0,3})(?:(#{1,6})(?=[ \t]|$)|(>)|([-+*])(?=[ \t]|$)|(\d{1,9})([.)])(?=[ \t]|$)|(=+|-+)(?=[ \t]*$)|(\[)(?=[^\]\n]*\]:))/;

/** A plain parser, to ask whether a line would read as a link reference definition. */
const definitionCheck = new Marked({ gfm: true });
const readsAsDefinition = (line: string) =>
  Object.keys(definitionCheck.lexer(line).links).length > 0;

function escapeLineStart(line: string): string {
  const m = LINE_START.exec(line);
  if (!m) return line;
  // `[label]: words` is text unless it parses as a definition (`[label]: url "title"`): only then
  // does its `[` need escaping.
  if (m[8] !== undefined && !readsAsDefinition(line)) return line;
  const lead = m[1]!;
  const rest = line.slice(lead.length);
  // An ordered marker escapes its dot (`1\.`); everything else its first character.
  if (m[5] !== undefined) return `${lead}${m[5]}\\${rest.slice(m[5].length)}`;
  return `${lead}\\${rest}`;
}

export interface TextPlace {
  /** The text opens a line of a paragraph, where `# `, `- `, `1. ` and `> ` would start a block. */
  opensLine?: boolean;
  /** Nothing follows the text in its block, so its last character has no neighbour to join. */
  closesBlock?: boolean;
  /** The text is a heading's, where a closing ` #` would be dropped. */
  inHeading?: boolean;
}

/** Whether `c`, between `prev` and `next`, must be escaped to stay the character it is. */
function needsEscape(
  c: string,
  prev: string | undefined,
  next: string | undefined,
  rest: string,
  closesBlock: boolean,
): boolean {
  switch (c) {
    case "\\":
      return next === undefined ? !closesBlock : PUNCTUATION.test(next);
    case "`":
      return true;
    case "*":
    case "~":
      // Between spaces it can neither open nor close emphasis. At the text's edge the
      // neighbour is unknown (a mark may sit there), so escape.
      return !(prev !== undefined && next !== undefined && isSpace(prev) && isSpace(next));
    case "_":
      return !(
        (isWord(prev) && isWord(next)) ||
        (prev !== undefined && next !== undefined && isSpace(prev) && isSpace(next))
      );
    case "]":
      return next === undefined ? !closesBlock : next === "(" || next === "[";
    case "&":
      return DECODED_REFERENCE.test(rest);
    default:
      return false;
  }
}

/**
 * Text as markdown that reads back as the same text. Only what would change the meaning is
 * escaped (Tiptap escapes every `_`, `*`, `[`, `]`, `~` and turns `<` into `&lt;`), so
 * `snake_case`, `<placeholder>` and `5 * 3` stay as written.
 */
export function escapeMarkdownText(text: string, place: TextPlace = {}): string {
  const { opensLine = false, closesBlock = false, inHeading = false } = place;
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    const prev = i > 0 ? text[i - 1] : undefined;
    const next = i + 1 < text.length ? text[i + 1] : undefined;
    out += needsEscape(c, prev, next, text.slice(i), closesBlock) ? `\\${c}` : c;
  }
  if (inHeading && closesBlock) out = out.replace(/([ \t])(#+[ \t]*)$/, "$1\\$2");
  return out
    .split("\n")
    .map((line, i) => (i > 0 || opensLine ? escapeLineStart(line) : line))
    .join("\n");
}

/** Where a text node sits in its block (see `TextPlace`). */
function placeOf(node: JSONContent, parent: JSONContent | undefined): TextPlace {
  const siblings = parent?.content ?? [];
  const at = siblings.indexOf(node);
  return {
    // First in its paragraph, or right after a hard break.
    opensLine: parent?.type === "paragraph" && (at === 0 || siblings[at - 1]?.type === "hardBreak"),
    closesBlock: at === siblings.length - 1,
    inHeading: parent?.type === "heading",
  };
}

/** The two members of `MarkdownManager` the text encoder needs; both private in its types. */
interface ManagerText {
  codeTypes: Set<string>;
  encodeTextForMarkdown(text: string, node: JSONContent, parentNode?: JSONContent): string;
}

/**
 * Swap Tiptap's text encoder for `escapeMarkdownText`. A private method of the pinned version: the
 * round-trip tests fail if an upgrade renames it, since every `<` would then come back `&lt;`.
 */
function swapTextEncoder(manager: MarkdownManager): void {
  const m = manager as unknown as ManagerText;
  if (typeof m.encodeTextForMarkdown !== "function" || !(m.codeTypes instanceof Set)) {
    throw new Error("@tiptap/markdown changed: the editor's text encoder no longer fits it");
  }
  m.encodeTextForMarkdown = (text, node, parent) => {
    const inCode =
      (parent?.type != null && m.codeTypes.has(parent.type)) ||
      (node.marks ?? []).some((mark) => m.codeTypes.has(mark.type));
    return inCode ? text : escapeMarkdownText(text, placeOf(node, parent));
  };
}

/** The markdown ends where the text does: a closing quote or list would leave blank lines. */
function endAtTheText(manager: MarkdownManager): void {
  const serialize = manager.serialize.bind(manager);
  manager.serialize = (doc) => serialize(doc).replace(/\n+$/, "");
}

const InstructionsMarkdown = Markdown.extend({
  onBeforeCreate(event) {
    this.parent?.(event);
    swapTextEncoder(this.storage.manager);
    endAtTheText(this.storage.manager);
  },
});

/**
 * The editor's extensions, fresh for each editor: Tiptap registers its tokenizers on the marked
 * instance it is given, so a shared one would collect them again at every mount.
 */
export function markdownExtensions(): AnyExtension[] {
  return [
    StarterKit.configure({
      orderedList: false,
      listItem: false,
      // `<u>` has no markdown; Tiptap writes it as `++text++`, which a model reads literally.
      underline: false,
      // It adds an empty paragraph after a closing list or code block at the first click, a
      // change nobody made (the form turns dirty). Enter twice leaves a list; ArrowDown a code block.
      trailingNode: false,
      codeBlock: false,
      link: { openOnClick: false, autolink: false, linkOnPaste: true },
    }),
    MarkedOrderedList,
    ParagraphListItem,
    FencedCodeBlock,
    RawMarkdownBlock,
    RawMarkdownInline,
    InstructionsMarkdown.configure({ marked: createMarked() }),
  ];
}

/** Parse and write markdown: what `holdsAsWritten` needs of the editor's `MarkdownManager`. */
type MarkdownCodec = Pick<MarkdownManager, "parse" | "serialize">;

/**
 * Whether the editor can hold this markdown without changing what it says: its rewriting means
 * the same (`sameMeaning`) and a second save writes it the same again. One edit writes the whole
 * document back, so a value that fails is shown as plain text, and stays exactly as written.
 */
export function holdsAsWritten(markdown: string, codec: MarkdownCodec): boolean {
  const once = codec.serialize(codec.parse(markdown));
  const twice = codec.serialize(codec.parse(once));
  return once === twice && sameMeaning(markdown, once);
}
