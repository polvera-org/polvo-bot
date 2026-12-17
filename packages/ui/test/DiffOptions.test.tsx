import { readFileSync } from "node:fs";
import { join } from "node:path";

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Diff, HIGHLIGHT_MAX_CHARS, type DiffLine } from "../src/index.js";

const lines: DiffLine[] = [
  { kind: "same", text: "export function formatDay(iso: string) {" },
  { kind: "removed", text: "  return iso.slice(0, 10);" },
  { kind: "added", text: "  return localDate(iso);" },
  { kind: "added", text: "" },
];

/** The markup the two calls below drew before numbers, highlighting and notes existed. */
const BEFORE_LINES =
  '<div class="polvo-diff"><p class="polvo-diff__head"><span class="polvo-file-path"><span class="polvo-file-path__dir">site/src/lib/</span>date.ts</span><span class="polvo-diff-counts"><span class="polvo-diff-counts__add">+2</span><span class="polvo-diff-counts__del">−1</span></span></p><div class="polvo-diff__box polvo-scroll" tabindex="0" role="region" aria-label="Changes in site/src/lib/date.ts"><div class="polvo-diff__lines"><div class="polvo-diff__hunk"><span class="polvo-diff__line" data-kind="same"><span class="polvo-diff__sign" aria-hidden="true"> </span><span>export function formatDay(iso: string) {</span></span><span class="polvo-diff__line" data-kind="removed"><span class="polvo-diff__sign" aria-hidden="true">−</span><span><span class="polvo-sr-only">Removed: </span>  return iso.slice(0, 10);</span></span><span class="polvo-diff__line" data-kind="added"><span class="polvo-diff__sign" aria-hidden="true">+</span><span><span class="polvo-sr-only">Added: </span>  return localDate(iso);</span></span><span class="polvo-diff__line" data-kind="added"><span class="polvo-diff__sign" aria-hidden="true">+</span><span><span class="polvo-sr-only">Added: </span> </span></span></div><div class="polvo-diff__hunk"><span class="polvo-diff__line" data-kind="same"><span class="polvo-diff__sign" aria-hidden="true"> </span><span>export function formatDay(iso: string) {</span></span></div></div></div></div>';
const BEFORE_NOTE =
  '<div class="polvo-diff"><p class="polvo-diff__head"><span class="polvo-file-path">.env.local</span></p><p class="polvo-diff__note">Contents not shown</p></div>';

const numbered: DiffLine[] = [
  { kind: "same", text: "/* keeps", oldNo: 9, newNo: 9 },
  { kind: "removed", text: "   the old end */ const a = 1;", oldNo: 10 },
  { kind: "added", text: "   still a comment", newNo: 10 },
  { kind: "added", text: '*/ export const b = "two";', newNo: 11 },
  { kind: "same", text: "", oldNo: 11, newNo: 12 },
  { kind: "same", text: "return 1000;", oldNo: 1000, newNo: 1001 },
];

const tokens = (line: Element, kind: string) =>
  [...line.querySelectorAll(`.polvo-code--${kind}`)].map((t) => t.textContent);
const coloured = (root: Element) => root.querySelector("[class*='polvo-code--']");

describe("Diff's options", () => {
  it("leaves a caller that passes none of them exactly as it was", () => {
    const { container, unmount } = render(
      <Diff path="site/src/lib/date.ts" hunks={[lines, lines.slice(0, 1)]} />,
    );
    expect(container.innerHTML).toBe(BEFORE_LINES);
    unmount();
    expect(render(<Diff path=".env.local" />).container.innerHTML).toBe(BEFORE_NOTE);
  });

  it("numbers each line on its old and new side, blank where a side has none", () => {
    const { container } = render(<Diff path="a.ts" hunks={[numbered]} showNumbers />);
    const drawn = [...container.querySelectorAll(".polvo-diff__line")];
    const nos = drawn.map((l) =>
      [...l.querySelectorAll(".polvo-diff__no")].map((n) => n.textContent),
    );
    expect(nos).toEqual([
      ["9", "9"],
      ["10", ""],
      ["", "10"],
      ["", "11"],
      ["11", "12"],
      ["1000", "1001"],
    ]);
    // the gutter is for the eye: a screen reader hears "Added:" and the text, not two numbers
    for (const n of container.querySelectorAll(".polvo-diff__no")) {
      expect(n).toHaveAttribute("aria-hidden", "true");
    }
    expect(drawn[2]!.lastElementChild).toHaveTextContent(/^Added: still a comment$/);
    // both columns are as wide as the widest number, the same on every line
    const box = container.querySelector(".polvo-diff__lines") as HTMLElement;
    expect(box.style.getPropertyValue("--polvo-diff-no-chars")).toBe("4");
    expect(box).toHaveAttribute("data-numbers");
    // without showNumbers the numbers are not drawn
    const plain = render(<Diff path="a.ts" hunks={[numbered]} />).container;
    expect(plain.querySelector(".polvo-diff__no")).toBeNull();
  });

  it("colours code by the path's language, each side of a block highlighted as a whole", () => {
    const { container } = render(<Diff path="src/a.ts" hunks={[numbered]} highlight />);
    const drawn = [...container.querySelectorAll(".polvo-diff__line")];
    // the old side: "/* keeps" and "the old end */" are one comment, then code
    expect(tokens(drawn[1]!, "comment")).toEqual(["   the old end */"]);
    expect(tokens(drawn[1]!, "keyword")).toEqual(["const"]);
    // the new side: the comment now runs on to new line 11
    expect(tokens(drawn[0]!, "comment")).toEqual(["/* keeps"]);
    expect(tokens(drawn[2]!, "comment")).toEqual(["   still a comment"]);
    expect(tokens(drawn[3]!, "comment")).toEqual(["*/"]);
    expect(tokens(drawn[3]!, "string")).toEqual(['"two"']);
    expect(tokens(drawn[5]!, "number")).toEqual(["1000"]);
    // the words are the same, and still say what changed
    expect(drawn[1]).toHaveTextContent(/^−Removed: the old end \*\/ const a = 1;$/);
    expect(drawn[3]).toHaveTextContent('+Added: */ export const b = "two";');
    expect(drawn[4]!.lastElementChild!.textContent).toBe(" ");
  });

  it("takes a language over the path's, and draws plain text without one", () => {
    const sql: DiffLine[] = [{ kind: "added", text: "SELECT 1;" }];
    const { container, rerender } = render(
      <Diff path="query.txt" hunks={[sql]} highlight language="sql" />,
    );
    expect(tokens(container.querySelector(".polvo-diff__line")!, "keyword")).toEqual(["SELECT"]);
    // over a path that names another language too (SELECT is no TypeScript keyword)
    rerender(<Diff path="query.ts" hunks={[sql]} highlight language="sql" />);
    expect(tokens(container.querySelector(".polvo-diff__line")!, "keyword")).toEqual(["SELECT"]);
    rerender(<Diff path="query.ts" hunks={[sql]} highlight />);
    expect(tokens(container.querySelector(".polvo-diff__line")!, "keyword")).toEqual([]);
    rerender(<Diff path="query.txt" hunks={[sql]} highlight />);
    expect(coloured(container)).toBeNull();
    expect(container.querySelector(".polvo-diff__line")).toHaveTextContent("+Added: SELECT 1;");
    // highlight off: a known language is not coloured either
    rerender(<Diff path="query.sql" hunks={[sql]} />);
    expect(coloured(container)).toBeNull();
  });

  it("draws a very large file as plain text, even when each block is small", () => {
    const line = "const x = 1;".padEnd(1000, " ");
    const count = Math.ceil(HIGHLIGHT_MAX_CHARS / 1000) + 1;
    const big: DiffLine[][] = Array.from({ length: count }, () => [{ kind: "added", text: line }]);
    const { container, rerender } = render(<Diff path="big.ts" hunks={big} highlight />);
    expect(coloured(container)).toBeNull();
    expect(container.querySelectorAll(".polvo-diff__line")).toHaveLength(count);
    rerender(<Diff path="big.ts" hunks={big.slice(0, 2)} highlight />);
    expect(container.querySelectorAll(".polvo-code--keyword")).toHaveLength(2);
  });

  it("draws a nesting bomb on both sides of a block, text intact", () => {
    const bomb = "`${".repeat(5000);
    const hunk: DiffLine[] = [
      { kind: "removed", text: bomb, oldNo: 1 },
      { kind: "added", text: bomb, newNo: 1 },
      { kind: "same", text: "const a = 1;", oldNo: 2, newNo: 2 },
    ];
    const { container } = render(
      <Diff path="bomb.ts" hunks={[hunk]} highlight showNumbers notes={{ 1: "Deep." }} />,
    );
    const drawn = [...container.querySelectorAll(".polvo-diff__line")];
    expect(drawn).toHaveLength(3);
    expect(drawn[0]!.lastElementChild!.textContent).toBe(`Removed: ${bomb}`);
    expect(drawn[1]!.lastElementChild!.textContent).toBe(`Added: ${bomb}`);
    expect(drawn[2]!.lastElementChild!.textContent).toBe("const a = 1;");
    expect(container.querySelector(".polvo-diff__note-row")).toHaveTextContent("Deep.");
  });

  it("puts code on screen as text, never as markup", () => {
    const evil: DiffLine[] = [
      { kind: "added", text: 'const s = "<img src=x onerror=alert(1)>"; // <script>x</script>' },
    ];
    const { container } = render(<Diff path="x.ts" hunks={[evil]} highlight />);
    expect(container.querySelector("img, script")).toBeNull();
    expect(container.querySelector(".polvo-diff__line")).toHaveTextContent(evil[0]!.text);
  });

  it("puts each note right after the line it is on, by the line's new number", () => {
    const { container } = render(
      <Diff
        path="a.ts"
        hunks={[numbered]}
        notes={{ 10: <p>Say why the comment stays.</p>, 1001: "Magic number.", 77: "Not here." }}
      />,
    );
    const rows = [...container.querySelector(".polvo-diff__hunk")!.children];
    const at = (text: string) => rows.findIndex((r) => r.textContent?.includes(text));
    const notes = rows.filter((r) => r.classList.contains("polvo-diff__note-row"));
    expect(notes.map((n) => n.textContent)).toEqual([
      "Say why the comment stays.",
      "Magic number.",
    ]);
    expect(at("Say why")).toBe(at("still a comment") + 1);
    expect(at("Magic number.")).toBe(at("return 1000;") + 1);
    // the removed line was old line 10: the note on new line 10 is not after it
    expect(rows[at("the old end") + 1]).toHaveClass("polvo-diff__line");
    expect(container).not.toHaveTextContent("Not here.");
    // with notes the box is the size a note row reads (100cqi), so it spans what shows
    expect(container.querySelector(".polvo-diff__box")).toHaveAttribute("data-notes");
  });

  it("draws a note once even if two lines claim its number", () => {
    const twice: DiffLine[] = [
      { kind: "added", text: "a", newNo: 3 },
      { kind: "same", text: "b", newNo: 3 },
    ];
    const { container } = render(<Diff path="a.ts" hunks={[twice]} notes={{ 3: "Once." }} />);
    expect(container.querySelectorAll(".polvo-diff__note-row")).toHaveLength(1);
    // a number with nothing to say draws no row
    const empty = render(<Diff path="a.ts" hunks={[twice]} notes={{ 3: null }} />).container;
    expect(empty.querySelector(".polvo-diff__note-row")).toBeNull();
  });

  it("can leave out its header, for a screen that draws its own", () => {
    const { container } = render(<Diff path="site/a.ts" hunks={[lines]} hideHeader />);
    expect(container.querySelector(".polvo-diff__head")).toBeNull();
    expect(screen.getByRole("region", { name: "Changes in site/a.ts" })).toBeInTheDocument();
    const quiet = render(<Diff path="logo.png" hideHeader note="Contents not shown: binary" />);
    expect(quiet.container.querySelector(".polvo-diff__head")).toBeNull();
    expect(quiet.container).toHaveTextContent("Contents not shown: binary");
  });

  it("styles numbers, tokens and notes with the theme's tokens only", () => {
    const css = readFileSync(join(import.meta.dirname, "../src/components/Diff/Diff.css"), "utf8");
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(/i);
    for (const kind of ["comment", "keyword", "string", "number", "fn", "attr", "variable"]) {
      const rule = new RegExp(`\\.polvo-code--${kind}\\s*\\{([^}]*)\\}`).exec(css);
      expect(rule?.[1], kind).toMatch(new RegExp(`color:\\s*var\\(--polvo-code-${kind}\\)`));
    }
    const noteRow = /\.polvo-diff__note-row\s*\{([^}]*)\}/.exec(css)![1];
    expect(noteRow).toMatch(/position:\s*sticky/);
    expect(noteRow).toMatch(/width:\s*100cqi/);
    expect(/\.polvo-diff__box\[data-notes\]\s*\{([^}]*)\}/.exec(css)![1]).toMatch(
      /container-type:\s*inline-size/,
    );
    const tsx = readFileSync(join(import.meta.dirname, "../src/components/Diff/Diff.tsx"), "utf8");
    expect(tsx).not.toMatch(/dangerouslySetInnerHTML/);
  });
});
