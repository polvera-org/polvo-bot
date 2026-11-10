import { describe, expect, it } from "vitest";

import { escapeSlack, splitText, toMrkdwn } from "../src/markdown.js";

describe("toMrkdwn", () => {
  it("converts bold, italic, strike and headings", () => {
    expect(toMrkdwn("**bold** and __also__ and *it* and ~~gone~~")).toBe(
      "*bold* and *also* and _it_ and ~gone~",
    );
    expect(toMrkdwn("## Results\ntext")).toBe("*Results*\ntext");
  });

  it("converts links and images to Slack links", () => {
    expect(toMrkdwn("See [the page](https://example.com/a?b=1&c=2).")).toBe(
      "See <https://example.com/a?b=1&amp;c=2|the page>.",
    );
    expect(toMrkdwn("![chart](https://example.com/c.png)")).toBe(
      "<https://example.com/c.png|chart>",
    );
  });

  it("turns bullets into dots and keeps numbered lists", () => {
    expect(toMrkdwn("- one\n* two\n  + nested\n1. first")).toBe(
      "• one\n• two\n  • nested\n1. first",
    );
  });

  it("leaves code alone, drops the fence language", () => {
    const md = "Run `a **b** c` then:\n```ts\nconst x = **y**;\n```";
    expect(toMrkdwn(md)).toBe("Run `a **b** c` then:\n```\nconst x = **y**;\n```");
  });

  it("escapes Slack control characters so text cannot ping a channel", () => {
    expect(toMrkdwn("<!channel> & <@U123>")).toBe("&lt;!channel&gt; &amp; &lt;@U123&gt;");
    expect(escapeSlack("a<b>&")).toBe("a&lt;b&gt;&amp;");
  });
});

describe("splitText", () => {
  it("returns short text as one piece", () => {
    expect(splitText("hello", 100)).toEqual(["hello"]);
  });

  it("splits long text at paragraph and line breaks, every piece within the limit", () => {
    const para = "word ".repeat(30).trim();
    const text = Array.from({ length: 20 }, () => para).join("\n\n");
    const pieces = splitText(text, 500);
    expect(pieces.length).toBeGreaterThan(1);
    for (const p of pieces) expect(p.length).toBeLessThanOrEqual(500);
    expect(pieces.join(" ").replace(/\s+/g, " ")).toBe(text.replace(/\s+/g, " "));
  });

  it("hard-splits a text with no breaks", () => {
    const pieces = splitText("x".repeat(250), 100);
    expect(pieces.every((p) => p.length <= 100)).toBe(true);
    expect(pieces.join("")).toBe("x".repeat(250));
  });

  it("closes a code block cut in two and reopens it in the next piece", () => {
    const code = Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n");
    const pieces = splitText("intro\n```\n" + code + "\n```\nafter", 120);
    expect(pieces.length).toBeGreaterThan(2);
    for (const p of pieces) {
      expect(p.length).toBeLessThanOrEqual(120);
      expect((p.match(/```/g) ?? []).length % 2).toBe(0);
    }
  });
});
