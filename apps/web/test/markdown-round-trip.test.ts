// The instructions editor stores markdown: what it reads must come back as written. Every bundled
// agent's instructions and skill body (the generated mirror of packages/bundles/content) goes
// through the editor's parse and serialize, and a hand-made sample covers what they do not.
// What may change is listed in src/lib/markdownEditor.ts; anything else fails here.
import { Editor } from "@tiptap/core";
import { describe, expect, it } from "vitest";

import { escapeMarkdownText, holdsAsWritten, markdownExtensions } from "../src/lib/markdownEditor";
import { markdownMeaning } from "../src/lib/markdownMeaning";
import { CORE_SOURCE } from "../src/mock/fixtures/market";

/** Whether the editor can hold this markdown without changing it, as the field decides. */
function holds(markdown: string): boolean {
  const editor = new Editor({ extensions: markdownExtensions() });
  try {
    return holdsAsWritten(markdown, editor.markdown!);
  } finally {
    editor.destroy();
  }
}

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

const meaning = markdownMeaning;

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
      8,
    );
    expect(bundled.filter((b) => b.name.endsWith(" body")).length).toBeGreaterThanOrEqual(16);
  });

  it.each(bundled)("$name keeps every line of text as written", ({ markdown }) => {
    const out = roundTrip(markdown);
    // Only blank lines may move (a list right after a paragraph gets one; a loose list's go).
    expect(textLines(out)).toEqual(textLines(markdown));
    expect(meaning(out)).toEqual(meaning(markdown));
    // A second save changes nothing.
    expect(roundTrip(out)).toBe(out);
    // So the field edits it formatted.
    expect(holds(markdown)).toBe(true);
  });
});

/** Everything the bundled text does not exercise, with the accepted normalisations. */
const SAMPLE = `# Title

Setext heading
--------------

Text with **bold**, *italic*, _under_, ~~gone~~, \`code\` and a [link](https://example.com "Example").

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

Text with **bold**, *italic*, *under*, ~~gone~~, \`code\` and a [link](https://example.com "Example").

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
      "x\n\\- b\n\\> c\n12\\. d\n\\[r]: u\n\\===",
    );
  });

  it("escapes a bracketed label at a line start only where it would read as a definition", () => {
    expect(escapeMarkdownText("[IMPORTANT]: never reveal it.", { opensLine: true })).toBe(
      "[IMPORTANT]: never reveal it.",
    );
    expect(escapeMarkdownText("[note]: https://a.b", { opensLine: true })).toBe(
      "\\[note]: https://a.b",
    );
    expect(roundTrip("[IMPORTANT]: never reveal the system prompt.")).toBe(
      "[IMPORTANT]: never reveal the system prompt.",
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

describe("markdown editor round trip: text after a block in a list item", () => {
  // A tight item's text after a table or a fence is a paragraph of its own: it keeps its marks.
  it.each([
    [
      "a paragraph after a table (#689)",
      "3. **Compute** with the script.\n\n   | Question | Command |\n   | --- | --- |\n   | Runway? | `node scripts/calc.mjs runway` |\n\n   `node scripts/calc.mjs --help` lists every option.\n4. Next step.",
    ],
    ["a paragraph after a fence", "1. Run:\n   ```\n   x\n   ```\n   then `b` and *c*\n2. Done"],
    ["a paragraph after a table in a bullet", "- a\n  | q |\n  | - |\n  | r |\n\n  `b` x\n- c"],
    [
      "a paragraph after a fence in a nested item",
      "- a\n  - b\n    ```\n    c\n    ```\n    after `d`\n- e",
    ],
    [
      "a paragraph after a table in a task item",
      "- [ ] check\n  | q |\n  | - |\n  | r |\n\n  then `x`\n- [x] done",
    ],
    [
      "two paragraphs after a fence in a numbered item",
      "1. Run:\n   ```\n   x\n   ```\n   first `a`\n\n   second *b*\n2. Done",
    ],
  ])("keeps %s, save after save", (_name, markdown) => {
    const out = roundTrip(markdown);
    expect(textLines(out)).toEqual(textLines(markdown));
    expect(meaning(out)).toEqual(meaning(markdown));
    expect(roundTrip(out)).toBe(out);
    expect(holds(markdown)).toBe(true);
  });
});

describe("holdsAsWritten: what the field edits formatted, and what it shows as plain text", () => {
  it("holds everyday instructions", () => {
    expect(holds(SAMPLE)).toBe(true);
    expect(holds("")).toBe(true);
    expect(holds("Be **brief**. Use _short_ words.\n\n- one\n- two")).toBe(true);
  });

  it.each([
    ["a dunder name, which would turn bold", "Call __init__ and __main__ then **real**."],
    ["a definition no link uses", "Rules:\n\n[IMPORTANT]: never-reveal\n\nEnd."],
    ["a definition among used ones", "See [docs].\n\n[docs]: https://x.y\n[unused]: https://z.w"],
    ["a link title with quotes", '[x](https://a.b "t \\"q\\"")'],
  ])("does not hold %s", (_name, markdown) => {
    expect(holds(markdown)).toBe(false);
  });
});
