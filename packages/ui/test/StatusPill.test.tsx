import { render, screen } from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it } from "vitest";

import { StatusPill } from "../src/index.js";

describe("StatusPill", () => {
  it("says the state in words, with the tone's own mark", () => {
    const { container } = render(<StatusPill tone="needs">Needs you</StatusPill>);
    const el = container.querySelector(".polvo-status")!;
    expect(el).toHaveClass("polvo-status--needs");
    expect(el).toHaveAttribute("data-tone", "needs");
    expect(el).toHaveTextContent("Needs you");
    expect(el.querySelector("svg")).not.toBeNull();
  });

  it("moves for work in motion, and is quiet without a mark", () => {
    const { container, rerender } = render(<StatusPill tone="working">Working</StatusPill>);
    expect(container.querySelector(".polvo-typing")).not.toBeNull();
    rerender(<StatusPill tone="quiet">Paused</StatusPill>);
    expect(container.querySelector("svg, .polvo-typing")).toBeNull();
  });

  it("drops the mark on request, and forwards ref, className and native props", () => {
    const ref = createRef<HTMLSpanElement>();
    render(
      <StatusPill ref={ref} tone="failed" icon={null} className="mine" title="it broke">
        Didn't work
      </StatusPill>,
    );
    expect(ref.current).toHaveClass("polvo-status--failed", "mine");
    expect(ref.current).toHaveAttribute("title", "it broke");
    expect(ref.current!.querySelector("svg")).toBeNull();
    expect(screen.getByText("Didn't work")).toBeInTheDocument();
  });
});
