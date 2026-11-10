import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Skeleton, SkeletonList } from "../src/index.js";

describe("Skeleton", () => {
  it("is decorative and sized", () => {
    render(<Skeleton data-testid="s" shape="circle" width={20} height="2rem" />);
    const s = screen.getByTestId("s");
    expect(s).toHaveAttribute("aria-hidden", "true");
    expect(s).toHaveClass("polvo-skeleton--circle");
    expect(s).toHaveStyle({ width: "20px", height: "2rem" });
  });
});

describe("SkeletonList", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("announces loading at once, shows rows only after the delay", () => {
    const { container } = render(<SkeletonList rows={4} label="Loading tasks" />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading tasks");
    expect(container.querySelectorAll(".polvo-skeleton-list__row")).toHaveLength(0);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(container.querySelectorAll(".polvo-skeleton-list__row")).toHaveLength(4);
  });

  it("delay 0 renders rows immediately", () => {
    const { container } = render(<SkeletonList delay={0} />);
    expect(container.querySelectorAll(".polvo-skeleton-list__row")).toHaveLength(3);
  });
});
