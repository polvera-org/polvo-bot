// The pane host's CSS rules that jsdom cannot lay out, read from the file itself.
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const css = readFileSync(path.join(__dirname, "../src/layout/panes/panes.css"), "utf8");
const block = (head: string) => {
  const at = css.indexOf(head);
  expect(at, head).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf("\n}", at));
};

describe("panes.css", () => {
  it("only a group's pane is a container: a plain tab lays out as before", () => {
    expect(block(".pane--group {")).toContain("container-type: inline-size");
    expect(css.match(/container-type/g)).toHaveLength(1);
  });

  it("from 380 to 419 px a group pane's composer is one line, the words at least 12ch; narrower it keeps two rows", () => {
    // measured in a browser (step 10 review): one line at 381 px leaves the box 147 px; below
    // 380 px the two rows give it the whole width (150 px at a 240 px pane)
    const narrow = block("@container (min-width: 380px) and (max-width: 419px)");
    expect(narrow).toContain(".pane--group .composer__field");
    expect(narrow).toContain('"plus box actions"');
    expect(narrow).toContain("min-width: 12ch");
    expect(css.match(/@container/g)).toHaveLength(2);
  });

  it("under 330 px a group pane's conversation keeps narrow margins and its cards stack their facts", () => {
    // measured in a browser (step 10 review): a consent card at a 240 px pane was 84 px wide with
    // 18 elements past its edge; with this rule it is 172 px with none
    const narrow = block("@container (max-width: 329px)");
    expect(narrow).toContain(".pane--group .chat {");
    expect(narrow).toContain(".pane--group .chat-facts > div");
    expect(narrow).toContain("grid-template-columns: minmax(0, 1fr)");
    expect(narrow).toContain("white-space: normal");
    for (const rule of narrow.match(/^ +[^\s@][^{;\n]*\{$/gm) ?? []) {
      expect(rule.trim().startsWith(".pane--group "), rule).toBe(true);
    }
  });

  it("the active pane's header is paper with a 2 px ink rule on top", () => {
    const active = block(".pane--active > .pane__head {");
    expect(active).toContain("background-color: var(--polvo-bg)");
    expect(active).toContain("box-shadow: inset 0 2px 0 var(--polvo-text)");
    expect(block(".pane__head {")).toContain("height: 34px");
  });
});
