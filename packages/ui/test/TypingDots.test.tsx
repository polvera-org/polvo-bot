import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { TypingDots } from "../src/index.js";

describe("TypingDots", () => {
  it("is an image named 'working' with three dots", () => {
    const { container } = render(<TypingDots />);
    const dots = screen.getByRole("img", { name: "working" });
    expect(dots).toHaveClass("polvo-typing");
    expect(container.querySelectorAll(".polvo-typing__dot")).toHaveLength(3);
  });

  it("is hidden from screen readers when the label is empty", () => {
    const { container } = render(<TypingDots label="" className="mine" />);
    expect(screen.queryByRole("img")).toBeNull();
    expect(container.firstElementChild).toHaveAttribute("aria-hidden", "true");
    expect(container.firstElementChild).toHaveClass("mine");
  });
});
