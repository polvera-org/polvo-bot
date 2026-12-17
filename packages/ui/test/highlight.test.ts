import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  HIGHLIGHT_MAX_CHARS,
  HLJS_KINDS,
  highlightLines,
  languageForPath,
  type CodeToken,
  type CodeTokenKind,
} from "../src/index.js";

/** The text of every token of `kind` on a line. */
const of = (line: readonly CodeToken[], kind: CodeTokenKind) =>
  line.filter((t) => t.kind === kind).map((t) => t.text);
const text = (line: readonly CodeToken[]) => line.map((t) => t.text).join("");

describe("languageForPath", () => {
  it.each([
    ["src/lib/date.ts", "typescript"],
    ["apps/web/src/App.tsx", "typescript"],
    ["vite.config.mts", "typescript"],
    ["eslint.config.cjs", "javascript"],
    ["scripts/changelog.mjs", "javascript"],
    ["Button.jsx", "javascript"],
    ["index.js", "javascript"],
    ["migrations/0050_drop.sql", "sql"],
    ["README.md", "markdown"],
    ["docs/Guide.MARKDOWN", "markdown"],
    ["package.json", "json"],
    ["tsconfig.jsonc", "json"],
    ["src/theme/tokens.css", "css"],
    ["compose.yaml", "yaml"],
    [".github/workflows/ci.yml", "yaml"],
    ["C:\\work\\a.TS", "typescript"],
  ])("reads %s as %s", (path, lang) => {
    expect(languageForPath(path)).toBe(lang);
  });

  it.each(["Dockerfile", "logo.png", "notes.txt", ".env", "src/ts", "a.ts/", "archive.tar.gz"])(
    "knows no language for %s",
    (path) => {
      expect(languageForPath(path)).toBeUndefined();
    },
  );
});

describe("highlightLines", () => {
  it("colours TypeScript: keywords, strings, numbers, comments and a function's name", () => {
    const [line] = highlightLines(
      ['export const answer = add("a", 42); // the answer'],
      "typescript",
    );
    expect(of(line!, "keyword")).toEqual(["export", "const"]);
    expect(of(line!, "string")).toEqual(['"a"']);
    expect(of(line!, "number")).toEqual(["42"]);
    expect(of(line!, "comment")).toEqual(["// the answer"]);
    expect(text(line!)).toBe('export const answer = add("a", 42); // the answer');
    const [fn] = highlightLines(["function formatDay(iso: string) {"], "typescript");
    expect(of(fn!, "fn")).toEqual(["formatDay"]);
    expect(of(fn!, "keyword")).toContain("function");
  });

  it("colours TSX: a component's tag and its attribute", () => {
    const lines = highlightLines(
      ["export function App() {", '  return <Button kind="solid">Go</Button>;', "}"],
      "typescript",
    );
    expect(lines).toHaveLength(3);
    expect(of(lines[1]!, "string")).toEqual(['"solid"']);
    expect(lines[1]!.some((t) => t.kind !== null && t.text.includes("Button"))).toBe(true);
    expect(text(lines[1]!)).toBe('  return <Button kind="solid">Go</Button>;');
  });

  it("colours SQL, Markdown, JSON, CSS and YAML", () => {
    const [sql] = highlightLines(["SELECT id FROM runs WHERE n > 3 AND s = 'x';"], "sql");
    expect(of(sql!, "keyword")).toEqual(expect.arrayContaining(["SELECT", "FROM", "WHERE"]));
    expect(of(sql!, "number")).toEqual(["3"]);
    expect(of(sql!, "string")).toEqual(["'x'"]);

    const md = highlightLines(["# Title", "", "- a `code` item"], "markdown");
    expect(of(md[0]!, "fn")).toEqual(["# Title"]);
    expect(md[1]).toEqual([]);
    expect(of(md[2]!, "number")).toEqual(["-"]);
    expect(of(md[2]!, "string")).toEqual(["`code`"]);

    const [json] = highlightLines(['{ "name": "polvo", "n": 2, "ok": true }'], "json");
    expect(of(json!, "attr")).toEqual(['"name"', '"n"', '"ok"']);
    expect(of(json!, "string")).toEqual(['"polvo"']);
    expect(of(json!, "number")).toEqual(["2"]);
    expect(of(json!, "keyword")).toEqual(["true"]);

    const [css] = highlightLines([".polvo-diff { color: var(--polvo-text); margin: 4px; }"], "css");
    expect(of(css!, "fn")).toEqual([".polvo-diff"]);
    expect(of(css!, "attr")).toEqual(["color", "margin"]);
    expect(of(css!, "number")).toEqual(["4px"]);

    const yaml = highlightLines(["name: ci", "on: [push] # when", "retries: 3"], "yaml");
    expect(of(yaml[0]!, "attr")).toEqual(["name:"]);
    expect(of(yaml[1]!, "comment")).toEqual(["# when"]);
    expect(of(yaml[2]!, "number")).toEqual(["3"]);
  });

  it("highlights the block as one: a comment over several lines stays a comment on each", () => {
    const lines = highlightLines(
      ["/**", " * Says when.", ' * "not a string"', " */", "const n = 1;"],
      "typescript",
    );
    expect(lines).toHaveLength(5);
    for (const line of lines.slice(0, 4)) {
      expect(line.every((t) => t.kind === "comment" || t.kind === "keyword")).toBe(true);
      expect(of(line, "comment").length).toBeGreaterThan(0);
    }
    expect(of(lines[2]!, "string")).toEqual([]);
    expect(of(lines[4]!, "keyword")).toEqual(["const"]);
    // a template literal over two lines is a string on both
    const tpl = highlightLines(["const s = `one", "two`;"], "typescript");
    expect(of(tpl[1]!, "string")).toEqual(["two`"]);
  });

  it("keeps a part's colour through a class it does not colour, and resets inside ${}", () => {
    // bold inside a heading is still the heading; emphasis inside a quote is still the quote
    const md = highlightLines(["# A **b**", "> quote *em*"], "markdown");
    expect(md[0]).toEqual([{ kind: "fn", text: "# A **b**" }]);
    expect(md[1]).toEqual([{ kind: "comment", text: "> quote *em*" }]);
    // the code inside a template literal's ${} is code, not string
    const [tpl] = highlightLines(["const s = `a${b}c`;"], "typescript");
    expect(of(tpl!, "string")).toEqual(["`a", "c`"]);
    expect(tpl).toContainEqual({ kind: null, text: "${b}" });
  });

  it("keeps every line's text exactly, one token list per line", () => {
    const input = ["\tconst a = 1;  ", "", "   ", "}", "  // é ✓ 🐙"];
    const lines = highlightLines(input, "typescript");
    expect(lines.map(text)).toEqual(input);
    expect(lines[1]).toEqual([]);
    for (const line of lines) for (const t of line) expect(t.text).not.toBe("");
  });

  it("returns plain text for no language, an unknown one, empty input and too much input", () => {
    const plain = (lines: string[]) =>
      lines.map((l) => (l === "" ? [] : [{ kind: null, text: l }]));
    const ts = ["const a = 1;", ""];
    expect(highlightLines(ts, undefined)).toEqual(plain(ts));
    expect(highlightLines(ts, "cobol" as never)).toEqual(plain(ts));
    expect(highlightLines([], "typescript")).toEqual([]);
    expect(highlightLines([""], "typescript")).toEqual([[]]);
    const big = Array.from({ length: 3 }, () =>
      "const x = 1;".padEnd(HIGHLIGHT_MAX_CHARS / 2, " "),
    );
    expect(highlightLines(big, "typescript")).toEqual(plain(big));
    // under the limit the same lines are coloured
    expect(of(highlightLines(big.slice(0, 1), "typescript")[0]!, "keyword")).toEqual(["const"]);
  });

  it("returns markup as text, never as markup", () => {
    const evil = ['const s = "<img src=x onerror=alert(1)>"; // </span><script>x</script>'];
    const [line] = highlightLines(evil, "typescript");
    expect(text(line!)).toBe(evil[0]);
    expect(of(line!, "string")).toEqual(['"<img src=x onerror=alert(1)>"']);
    const [md] = highlightLines(["<b>bold</b> &amp; <script>alert(1)</script>"], "markdown");
    expect(text(md!)).toBe("<b>bold</b> &amp; <script>alert(1)</script>");
  });
});

describe("highlightLines on hostile input", () => {
  /** Valid tokens: one list per line, no empty runs, the text exactly the input's. */
  const holds = (input: string[], lang: Parameters<typeof highlightLines>[1]) => {
    let lines: CodeToken[][] = [];
    expect(() => {
      lines = highlightLines(input, lang);
    }).not.toThrow();
    expect(lines).toHaveLength(input.length);
    expect(lines.map(text)).toEqual(input);
    for (const line of lines) for (const t of line) expect(t.text).not.toBe("");
    return lines;
  };

  it.each([
    ["template substitutions 5000 deep", "typescript", ["`${".repeat(5000)]],
    ["template substitutions 5000 deep, JavaScript", "javascript", ["`${".repeat(5000)]],
    ["template substitutions closed again", "typescript", ["`${".repeat(3000) + "}`".repeat(3000)]],
    [
      "template substitutions over many lines",
      "typescript",
      Array.from({ length: 4000 }, () => "`${"),
    ],
    ["parentheses", "typescript", ["(".repeat(7900) + ")".repeat(7900)]],
    ["brackets", "javascript", ["[".repeat(15_900)]],
    ["braces", "typescript", ["{".repeat(15_900)]],
    ["JSON arrays and objects", "json", ['[{"a":'.repeat(2600)]],
    ["Markdown emphasis", "markdown", ["*_".repeat(3900) + "x" + "_*".repeat(3900)]],
    ["Markdown quotes and lists", "markdown", ["> - ".repeat(3900) + "x"]],
    ["CSS nested blocks", "css", ["a{".repeat(7900)]],
    ["YAML flow collections", "yaml", ["k: " + "[{".repeat(7900)]],
    ["SQL parentheses", "sql", ["SELECT " + "(".repeat(15_900)]],
    ["one very long line", "typescript", ["const a = 1; ".repeat(1200)]],
    ["many tiny tokens", "typescript", ["1,".repeat(7900)]],
  ] as const)("does not throw on %s, and keeps the lines", (_name, lang, input) => {
    // under the cap, so the grammar and the walk really run on it
    expect(input.join("\n").length).toBeLessThanOrEqual(HIGHLIGHT_MAX_CHARS);
    holds([...input], lang);
  });

  it("caps the work: a shape highlight.js is slow on stays quick at the cap", () => {
    // highlight.js is quadratic on "[" in Markdown and the call cannot be interrupted: 64k took
    // ~9 s, the cap keeps it well under a second
    const input = ["[".repeat(HIGHLIGHT_MAX_CHARS)];
    const started = performance.now();
    holds(input, "markdown");
    expect(performance.now() - started).toBeLessThan(2000);
    // one character more is plain text at once
    const over = ["[".repeat(HIGHLIGHT_MAX_CHARS + 1)];
    expect(highlightLines(over, "markdown")).toEqual([[{ kind: null, text: over[0] }]]);
  });

  it("falls back to plain text when anything after the grammar fails", () => {
    // splitting the tree's text into lines is the step after the grammar: make it throw
    const split = vi.spyOn(String.prototype, "split").mockImplementation(() => {
      throw new Error("boom");
    });
    try {
      expect(highlightLines(["const a = 1;", "", "b"], "typescript")).toEqual([
        [{ kind: null, text: "const a = 1;" }],
        [],
        [{ kind: null, text: "b" }],
      ]);
    } finally {
      split.mockRestore();
    }
  });

  it("still colours code after a nesting bomb", () => {
    holds(["`${".repeat(5000)], "typescript");
    const [line] = highlightLines(["const a = 1;"], "typescript");
    expect(of(line!, "keyword")).toEqual(["const"]);
  });
});

describe("the colours Markdown uses", () => {
  it("are the same mapping as the diff's: each hljs class reads its --polvo-code-* token", () => {
    const css = readFileSync(
      join(import.meta.dirname, "../src/components/Markdown/Markdown.css"),
      "utf8",
    );
    const seen = new Map<string, string>();
    for (const [, selectors, body] of css.matchAll(/([^{}]*\.hljs-[^{}]*)\{([^}]*)\}/g)) {
      const color = /color:\s*var\(--polvo-([\w-]+)\)/.exec(body!)?.[1];
      for (const [, cls] of selectors!.matchAll(/\.hljs-([\w-]+)/g)) {
        if (color) seen.set(cls!, color);
      }
    }
    for (const [cls, kind] of Object.entries(HLJS_KINDS)) {
      if (kind) expect(seen.get(cls), `.hljs-${cls}`).toBe(`code-${kind}`);
    }
    for (const [cls, token] of seen)
      expect(HLJS_KINDS[cls], `.hljs-${cls} → ${token}`).toBeTruthy();
  });
});
