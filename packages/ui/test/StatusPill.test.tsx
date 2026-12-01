import { readFileSync } from "node:fs";
import { join } from "node:path";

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

  it("comes at 12px for a dense row, its mark 12px too", () => {
    const { container, rerender } = render(<StatusPill tone="failed">Didn't work</StatusPill>);
    const el = () => container.querySelector(".polvo-status")!;
    expect(el()).not.toHaveClass("polvo-status--xs");
    expect(el().querySelector("svg")).toHaveAttribute("width", "14");
    rerender(
      <StatusPill tone="needs" size="xs">
        Needs your OK
      </StatusPill>,
    );
    expect(el()).toHaveClass("polvo-status--needs", "polvo-status--xs");
    expect(el().querySelector("svg")).toHaveAttribute("width", "12");
  });

  it("keeps its size on a narrow screen and never breaks a word", () => {
    const css = readFileSync(
      join(import.meta.dirname, "../src/components/StatusPill/StatusPill.css"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//g, "");
    const rule = (sel: string) =>
      new RegExp(`${sel.replace(/[.]/g, "\\.")}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
    // Beside a long title the title gives way, not the pill.
    expect(rule(".polvo-status")).toMatch(/flex-shrink:\s*0/);
    // Words wrap between words only: `anywhere` would cut "Waits for your OK" mid-word.
    expect(rule(".polvo-status__words")).toMatch(/overflow-wrap:\s*break-word/);
    expect(css).not.toMatch(/overflow-wrap:\s*anywhere|word-break:\s*break-all/);
  });
});
