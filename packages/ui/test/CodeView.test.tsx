import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Root } from "hast";
import { afterEach, describe, expect, it, vi } from "vitest";

const highlight = vi.fn<(language: string, text: string) => Root | undefined>();
vi.mock("../src/components/CodeView/lazy.js", () => ({
  loadHighlighter: () => Promise.resolve({ highlight }),
}));

import { CodeView } from "../src/index.js";

const tree = (text: string): Root => ({
  type: "root",
  children: [
    {
      type: "element",
      tagName: "span",
      properties: { className: ["hljs-keyword"] },
      children: [{ type: "text", value: text.split(" ")[0] ?? "" }],
    },
    { type: "text", value: text.slice((text.split(" ")[0] ?? "").length) },
  ],
});

afterEach(() => {
  highlight.mockReset();
  vi.restoreAllMocks();
});

describe("CodeView", () => {
  it("renders plain numbered lines at once, named by its label", () => {
    highlight.mockImplementation((_l, t) => tree(t));
    render(<CodeView label="a.ts" language="typescript" text={"const a = 1\nlet b = 2\n"} />);
    const region = screen.getByRole("region", { name: "a.ts" });
    expect(region).toHaveClass("polvo-scroll");
    expect(region).toHaveTextContent("const a = 1");
    expect(region.querySelector(".hljs-keyword")).toBeNull();
    expect(region.querySelector(".polvo-code__gutter")?.textContent).toBe("1\n2");
  });

  it("swaps in highlighted spans once the grammar loads", async () => {
    highlight.mockImplementation((_l, t) => tree(t));
    const { container } = render(
      <CodeView label="a.ts" language="typescript" text="const a = 1" />,
    );
    await waitFor(() =>
      expect(container.querySelector(".hljs-keyword")).toHaveTextContent("const"),
    );
    expect(highlight).toHaveBeenCalledWith("typescript", "const a = 1");
  });

  it("stays plain past the caps", () => {
    highlight.mockImplementation((_l, t) => tree(t));
    const { container } = render(
      <>
        <CodeView label="bytes" language="typescript" text="const a = 1" highlightMaxBytes={5} />
        <CodeView label="lines" language="typescript" text={"a\nb\nc"} highlightMaxLines={2} />
      </>,
    );
    expect(highlight).not.toHaveBeenCalled();
    expect(container.querySelector(".hljs-keyword")).toBeNull();
  });

  it("stays plain for an unknown or missing language", async () => {
    highlight.mockReturnValue(undefined);
    const { container } = render(
      <>
        <CodeView label="unknown" language="nope" text="x y" />
        <CodeView label="none" text="x y" />
      </>,
    );
    await waitFor(() => expect(highlight).toHaveBeenCalledTimes(1));
    expect(highlight).toHaveBeenCalledWith("nope", "x y");
    expect(container.querySelector(".hljs-keyword")).toBeNull();
    expect(screen.getByRole("region", { name: "none" })).toHaveTextContent("x y");
  });

  it("copies the text without line numbers, or copyText when given", () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const { rerender } = render(<CodeView label="f" text={"one\ntwo"} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    expect(writeText).toHaveBeenLastCalledWith("one\ntwo");
    rerender(<CodeView label="f" text={"one\ntwo"} copyText="whole file" />);
    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    expect(writeText).toHaveBeenLastCalledWith("whole file");
    expect(
      screen.getByRole("region", { name: "f" }).querySelector(".polvo-code__gutter"),
    ).toHaveAttribute("aria-hidden", "true");
  });
});
