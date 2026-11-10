import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { CountBadge } from "../src/index.js";

describe("CountBadge", () => {
  it("shows the count, capped at max; zero renders nothing", () => {
    const { container, rerender } = render(<CountBadge count={3} />);
    expect(container.firstElementChild).toHaveClass(
      "polvo-count-badge",
      "polvo-count-badge--accent",
    );
    expect(container).toHaveTextContent("3");
    expect(container.firstElementChild).toHaveAttribute("aria-hidden", "true");
    rerender(<CountBadge count={120} />);
    expect(container).toHaveTextContent("99+");
    rerender(<CountBadge count={12} max={9} tone="danger" />);
    expect(container).toHaveTextContent("9+");
    expect(container.firstElementChild).toHaveClass("polvo-count-badge--danger");
    rerender(<CountBadge count={0} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("dot shows without a number; label replaces the number for screen readers", () => {
    const { container, rerender } = render(<CountBadge dot tone="warning" />);
    expect(container.firstElementChild).toHaveClass(
      "polvo-count-badge--dot",
      "polvo-count-badge--warning",
    );
    expect(container).toHaveTextContent("");
    rerender(<CountBadge count={2} label="2 unread" />);
    expect(container.firstElementChild).not.toHaveAttribute("aria-hidden");
    expect(screen.getByText("2 unread")).toHaveClass("polvo-sr-only");
    expect(screen.getByText("2")).toHaveAttribute("aria-hidden", "true");
  });
});
