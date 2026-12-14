// The wide minimum is for file tabs only; a chat's tab keeps its own, narrower one. jsdom has no
// layout, so this reads the rules themselves.
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const css = readFileSync(path.join(__dirname, "../src/layout/topbar.css"), "utf8");
const rule = (selector: string) => {
  const at = css.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf("}", at));
};

describe("tab widths", () => {
  it("every tab takes its minimum from one token, 112px unless it is a file tab", () => {
    expect(rule(".shell-tabs__item")).toContain("--shell-tab-min: 112px");
    expect(rule(".shell-tabs__item")).toContain("min-width: var(--shell-tab-min)");
    expect(rule(".shell-tabs__item:has(> .shell-tab--file)")).toContain("--shell-tab-min: 176px");
  });
  it("176px appears once, under the file-tab selector", () => {
    expect(css.match(/176px/g)).toHaveLength(1);
  });
});
