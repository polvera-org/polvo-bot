import { readFileSync } from "node:fs";
import { join } from "node:path";

import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CodeBlock } from "../src/index.js";

afterEach(() => vi.restoreAllMocks());

describe("CodeBlock", () => {
  it("is a labelled, focusable box that scrolls with the app's scrollbar", () => {
    render(<CodeBlock label="Output">line one</CodeBlock>);
    const box = screen.getByLabelText("Output");
    expect(box.tagName).toBe("PRE");
    expect(box).toHaveClass("polvo-scroll");
    expect(box).toHaveAttribute("tabindex", "0");
    expect(box).toHaveTextContent("line one");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("copies the exact text it was given, which may differ from what it shows", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(
      <CodeBlock label="Command" copyText="a && b">
        {"a &&\nb"}
      </CodeBlock>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Copy command" }));
    expect(writeText).toHaveBeenCalledWith("a && b");
    expect(await screen.findByRole("button", { name: "Command copied" })).toBeInTheDocument();
  });

  it("starts at its end when asked, with a quiet line for what was cut", () => {
    const top = vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(900);
    render(
      <CodeBlock label="Output" startAtEnd skipped="… earlier output not shown">
        tail
      </CodeBlock>,
    );
    const box = screen.getByLabelText("Output");
    expect(top).toHaveBeenCalled();
    expect(box.scrollTop).toBe(900);
    expect(box.querySelector(".polvo-code-block__skip")).toHaveTextContent("earlier output not shown");
  });

  it("wraps long lines and never scrolls sideways", () => {
    const css = readFileSync(
      join(import.meta.dirname, "../src/components/CodeBlock/CodeBlock.css"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//g, "");
    const box = /\.polvo-code-block__box\s*\{([^}]*)\}/.exec(css)![1]!;
    expect(box).toMatch(/overflow:\s*hidden auto/);
    expect(box).toMatch(/white-space:\s*pre-wrap/);
    expect(box).toMatch(/overflow-wrap:\s*anywhere/);
  });
});
