// The instructions editor stores markdown: what it reads must come back as written. Every bundled
// agent's instructions and skill body (the generated mirror of packages/bundles/content) goes
// through the editor's parse and serialize, and a hand-made sample covers what they do not.
// What may change is listed in src/lib/markdownEditor.ts; anything else fails here.
import { Editor } from "@tiptap/core";
import { Marked, type Token } from "marked";
import { describe, expect, it } from "vitest";

import { escapeMarkdownText, markdownExtensions } from "../src/lib/markdownEditor";
import { CORE_SOURCE } from "../src/mock/fixtures/market";

function roundTrip(markdown: string): string {
  const editor = new Editor({
    extensions: markdownExtensions(),
    content: markdown,
    contentType: "markdown",
  });
  try {
    return editor.getMarkdown();
  } finally {
    editor.destroy();
  }
}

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

/**
 * What a markdown document means, by a reference parser (a plain marked, GFM): its blocks and
 * inline marks, with text whitespace collapsed. List looseness and reference definitions are
 * spelling, not meaning, and are left out.
 */
function meaning(markdown: string): unknown[] {
  return shape(new Marked({ gfm: true }).lexer(markdown));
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
    switch (t.type) {
      case "space":
      case "def":
        break;
      case "text":
        if (kids.length > 0) out.push(["p", ...kids]);
        else text(decode(String(t.text)));
        break;
      case "escape":
        text(String(t.text));
        break;
      case "paragraph":
        out.push(["p", ...kids]);
        break;
      case "heading":
        out.push([`h${t.depth}`, ...kids]);
        break;
      case "code":
        out.push(["code", t.lang ?? "", t.text]);
        break;
      case "codespan":
        out.push(["codespan", t.text]);
        break;
      case "list":
        out.push([t.ordered ? `ol${t.start || 1}` : "ul", ...shape(t.items as Token[])]);
        break;
      case "list_item":
        out.push(["li", ...kids]);
        break;
      case "link":
        out.push(["a", t.href, t.title ?? "", ...kids]);
        break;
      case "image":
        out.push(["img", t.href, t.title ?? "", t.text]);
        break;
      case "html":
        // The editor treats raw HTML as the text it is (instructions are read as text).
        if (t.block) out.push(["html", t.raw.trim()]);
        else text(t.raw);
        break;
      case "table":
        out.push(["table", t.raw.trim()]);
        break;
      default:
        out.push([t.type, ...kids]);
    }
  }
  return out.map((o) => (typeof o === "string" ? o.replace(/\s+/g, " ") : o));
}

/** The lines that hold text, in order: everything but blank lines. */
const textLines = (markdown: string) => markdown.split("\n").filter((l) => l.trim() !== "");

const bundled = CORE_SOURCE.flatMap((s) =>
  [
    ["instructions", s.instructions],
    ["body", s.body],
  ]
    .filter((pair): pair is [string, string] => typeof pair[1] === "string" && pair[1] !== "")
    .map(([field, markdown]) => ({ name: `${s.key} ${field}`, markdown })),
);

describe("markdown editor round trip: the bundled instructions and skills", () => {
  it("has every bundled agent and skill to check", () => {
    expect(bundled.filter((b) => b.name.endsWith(" instructions")).length).toBeGreaterThanOrEqual(
      9,
    );
    expect(bundled.filter((b) => b.name.endsWith(" body")).length).toBeGreaterThanOrEqual(17);
  });

  it.each(bundled)("$name keeps every line of text as written", ({ markdown }) => {
    const out = roundTrip(markdown);
    // Only blank lines may move (a list right after a paragraph gets one; a loose list's go).
    expect(textLines(out)).toEqual(textLines(markdown));
    expect(meaning(out)).toEqual(meaning(markdown));
    // A second save changes nothing.
    expect(roundTrip(out)).toBe(out);
  });
});

/** Everything the bundled text does not exercise, with the accepted normalisations. */
const SAMPLE = `# Title

Setext heading
--------------

Text with **bold**, *italic*, _under_, __strong__, ~~gone~~, \`code\` and a [link](https://example.com "Example").

* star item
* second, with \`snake_case\` and a_b_c
  + nested plus
  + another

1. One
2. Two, then a fence:

   \`\`\`ts
   const x = 1;

   // a blank line above
   \`\`\`

   And a paragraph after it.
3. Three

A list may start anywhere:

5. Starts at five
6. Six

- [ ] a task
- [x] a done task

| Name | Role |
| --- | --- |
| Ori | lead |

> A quote with **bold**.

---

    indented code

Images stay: ![the logo](https://example.com/logo.png "Logo").

Keep <placeholder>, Array<string>, a < b > c, AT&T and &copy;. Entities like &lt;tag&gt; decode.

Literal marks stay literal: \\*not em\\*, \\_not em\\_, 5 * 3 = 15, 2 ~ 3, \\[not a link\\](x).

1\\. not a list
\\# not a heading
\\- not a bullet
\\> not a quote

A URL stays as typed: https://example.com/a_b and <https://example.com>.

Use {{variable}} and [square brackets] and [a reference][ref].

Line with a hard break
and the next line.

[ref]: https://example.com/ref
`;

const SAMPLE_OUT = `# Title

## Setext heading

Text with **bold**, *italic*, *under*, **strong**, ~~gone~~, \`code\` and a [link](https://example.com "Example").

- star item
- second, with \`snake_case\` and a_b_c
  - nested plus
  - another

1. One
2. Two, then a fence:
   \`\`\`ts
   const x = 1;
\x20\x20\x20
   // a blank line above
   \`\`\`

   And a paragraph after it.
3. Three

A list may start anywhere:

5. Starts at five
6. Six

- [ ] a task
- [x] a done task

| Name | Role |
| --- | --- |
| Ori | lead |

> A quote with **bold**.

---

\`\`\`
indented code
\`\`\`

Images stay: ![the logo](https://example.com/logo.png "Logo").

Keep <placeholder>, Array<string>, a < b > c, AT&T and &copy;. Entities like <tag> decode.

Literal marks stay literal: \\*not em\\*, \\_not em\\_, 5 * 3 = 15, 2 ~ 3, [not a link\\](x).

1\\. not a list
\\# not a heading
\\- not a bullet
\\> not a quote

A URL stays as typed: https://example.com/a_b and <https://example.com>.

Use {{variable}} and [square brackets] and [a reference](https://example.com/ref).

Line with a hard break
and the next line.`;

describe("markdown editor round trip: a sample of everything else", () => {
  it("keeps what it means and changes only the accepted spellings", () => {
    const out = roundTrip(SAMPLE);
    expect(out).toBe(SAMPLE_OUT);
    expect(meaning(out)).toEqual(meaning(SAMPLE));
    expect(roundTrip(out)).toBe(out);
  });

  it("reads an empty value as empty", () => {
    expect(roundTrip("")).toBe("");
  });

  it("ends where the text ends, whatever the last block is", () => {
    expect(roundTrip("Rules:\n- one")).toBe("Rules:\n\n- one");
    expect(roundTrip("1. one\n2. two\n")).toBe("1. one\n2. two");
    expect(roundTrip("> quoted\n\n")).toBe("> quoted");
    expect(roundTrip("```\ncode\n```\n")).toBe("```\ncode\n```");
  });
});

describe("escapeMarkdownText", () => {
  it("leaves plain prose, snake_case, placeholders and spaced operators alone", () => {
    for (const s of [
      "page_deploy",
      "Use <name> & AT&T",
      "5 * 3 and 2 ~ 3",
      "C:\\path",
      "[x] and [y]",
    ]) {
      expect(escapeMarkdownText(s, { closesBlock: true })).toBe(s);
    }
  });

  it("escapes what would turn into a mark, a link or code", () => {
    expect(escapeMarkdownText("*a*")).toBe("\\*a\\*");
    expect(escapeMarkdownText("_a_")).toBe("\\_a\\_");
    expect(escapeMarkdownText("~a~")).toBe("\\~a\\~");
    expect(escapeMarkdownText("`a`")).toBe("\\`a\\`");
    expect(escapeMarkdownText("[a](b)")).toBe("[a\\](b)");
    expect(escapeMarkdownText("\\*")).toBe("\\\\\\*");
    expect(escapeMarkdownText("&lt; and &#169;")).toBe("\\&lt; and \\&#169;");
    // Before a mark or a link the next character is unknown: a closing bracket is escaped.
    expect(escapeMarkdownText("see [x]")).toBe("see [x\\]");
    expect(escapeMarkdownText("see [x]", { closesBlock: true })).toBe("see [x]");
  });

  it("escapes a block marker only where it opens a line", () => {
    expect(escapeMarkdownText("# a", { opensLine: true })).toBe("\\# a");
    expect(escapeMarkdownText("# a")).toBe("# a");
    expect(escapeMarkdownText("x\n- b\n> c\n12. d\n[r]: u\n===")).toBe(
      "x\n\\- b\n\\> c\n12\\. d\n\\[r\\]: u\n\\===",
    );
  });

  it("keeps a heading's last hash from reading as a closing sequence", () => {
    expect(escapeMarkdownText("Learn C#", { inHeading: true, closesBlock: true })).toBe("Learn C#");
    expect(escapeMarkdownText("Issue #", { inHeading: true, closesBlock: true })).toBe("Issue \\#");
  });
});

describe("markdown editor round trip: code fences", () => {
  it.each([
    ["a tilde fence around a backtick one", "~~~md\nAnswer like:\n```json\n{}\n```\n~~~"],
    ["a longer backtick fence around a short one", "````\n```\nx\n```\n````"],
    [
      "a long fence in a tight numbered list",
      "1. Run:\n   ````md\n   ```\n   y\n   ```\n   ````\n2. Done",
    ],
  ])("keeps %s as written, save after save", (_name, markdown) => {
    const out = roundTrip(markdown);
    expect(out).toBe(markdown);
    expect(roundTrip(out)).toBe(out);
  });

  it("opens a fence longer than any it holds, never shorter than three", () => {
    expect(roundTrip("```\nplain\n```")).toBe("```\nplain\n```");
    expect(roundTrip("~~~\n`````\n~~~")).toBe("~~~\n`````\n~~~");
    expect(roundTrip("```\n~~~~\n```")).toBe("```\n~~~~\n```");
    expect(roundTrip("    indented\n    ```\n")).toBe("````\nindented\n```\n````");
  });
});
