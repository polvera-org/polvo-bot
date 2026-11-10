import { describe, expect, it } from "vitest";

import { chatBreaks, markdownToPlain } from "../src/lib/plainText";

describe("markdownToPlain", () => {
  it("drops emphasis, headings, list markers and links", () => {
    const md =
      "**I can't produce this digest.**\n\n# Title\n- **Web:** found [a link](https://x.test)\n1. _two_ ~~gone~~\n> quoted";
    expect(markdownToPlain(md)).toBe(
      "I can't produce this digest. Title Web: found a link two gone quoted",
    );
  });

  it("keeps code text and drops fences and backticks", () => {
    expect(markdownToPlain("run `pnpm test`\n```ts\nconst a = 1;\n```")).toBe(
      "run pnpm test const a = 1;",
    );
  });

  it("joins table cells and drops the divider row", () => {
    expect(markdownToPlain("| Item | Amount |\n|---|---:|\n| Open | 5 |")).toBe(
      "Item · Amount Open · 5",
    );
  });

  it("unwraps math but leaves money alone", () => {
    expect(markdownToPlain("Area $x^2$ and $$y$$, costs $5 and $10")).toBe(
      "Area x^2 and y, costs $5 and $10",
    );
  });

  it("leaves snake_case and multiplication alone", () => {
    expect(markdownToPlain("my_var_name and 2 * 3 * 4")).toBe("my_var_name and 2 * 3 * 4");
  });
});

describe("chatBreaks", () => {
  it("hard-breaks single newlines outside fences only", () => {
    expect(chatBreaks("a\nb\n\nc")).toBe("a  \nb\n\nc");
    expect(chatBreaks("```\nx\ny\n```")).toBe("```\nx\ny\n```");
  });
});
