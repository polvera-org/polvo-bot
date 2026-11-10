import { render, screen } from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it } from "vitest";

import { ScrollArea } from "../src/index.js";

describe("ScrollArea", () => {
  it("applies polvo-scroll and polvo-scroll-area classes", () => {
    render(<ScrollArea data-testid="s">x</ScrollArea>);
    expect(screen.getByTestId("s")).toHaveClass("polvo-scroll", "polvo-scroll-area");
  });

  it("converts a numeric maxHeight to px and passes strings through", () => {
    const { rerender } = render(<ScrollArea data-testid="s" maxHeight={240} />);
    expect(screen.getByTestId("s")).toHaveStyle({ maxHeight: "240px" });
    rerender(<ScrollArea data-testid="s" maxHeight="50vh" />);
    expect(screen.getByTestId("s")).toHaveStyle({ maxHeight: "50vh" });
  });

  it("keeps consumer style overrides and native props", () => {
    render(
      <ScrollArea
        data-testid="s"
        maxHeight={100}
        style={{ maxHeight: "10rem" }}
        aria-label="Log"
      />,
    );
    const el = screen.getByTestId("s");
    expect(el).toHaveStyle({ maxHeight: "10rem" });
    expect(el).toHaveAttribute("aria-label", "Log");
  });

  it("forwards ref and className and renders children", () => {
    const ref = createRef<HTMLDivElement>();
    render(
      <ScrollArea ref={ref} className="mine">
        <span>child</span>
      </ScrollArea>,
    );
    expect(ref.current).toBeInstanceOf(HTMLDivElement);
    expect(ref.current).toHaveClass("mine");
    expect(screen.getByText("child")).toBeInTheDocument();
  });
});
