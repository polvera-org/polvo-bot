import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";

import { Card, CardBody, CardFooter, CardHeader } from "../src/index.js";

describe("Card", () => {
  it("renders header, body and footer parts", () => {
    render(
      <Card>
        <CardHeader>H</CardHeader>
        <CardBody>B</CardBody>
        <CardFooter>F</CardFooter>
      </Card>,
    );
    expect(screen.getByText("H")).toHaveClass("polvo-card__header");
    expect(screen.getByText("B")).toHaveClass("polvo-card__body");
    expect(screen.getByText("F")).toHaveClass("polvo-card__footer");
  });

  it("applies interactive variant class + data attribute", () => {
    const { container, rerender } = render(<Card data-testid="c">x</Card>);
    const card = screen.getByTestId("c");
    expect(card).toHaveClass("polvo-card");
    expect(card).not.toHaveClass("polvo-card--interactive");
    expect(card).not.toHaveAttribute("data-interactive");

    rerender(
      <Card data-testid="c" interactive>
        x
      </Card>,
    );
    expect(screen.getByTestId("c")).toHaveClass("polvo-card", "polvo-card--interactive");
    expect(screen.getByTestId("c")).toHaveAttribute("data-interactive", "true");
    expect(container.firstChild).toBe(screen.getByTestId("c"));
  });

  it("forwards ref, className and native props", () => {
    const cardRef = createRef<HTMLDivElement>();
    const headerRef = createRef<HTMLDivElement>();
    render(
      <Card ref={cardRef} className="mine" onClick={vi.fn()}>
        <CardHeader ref={headerRef} className="h" aria-label="head" />
      </Card>,
    );
    expect(cardRef.current).toBeInstanceOf(HTMLDivElement);
    expect(cardRef.current).toHaveClass("mine");
    expect(headerRef.current).toHaveClass("polvo-card__header", "h");
    expect(headerRef.current).toHaveAttribute("aria-label", "head");
  });

  it("calls onClick when interactive", async () => {
    const onClick = vi.fn();
    render(
      <Card interactive onClick={onClick}>
        x
      </Card>,
    );
    await userEvent.setup().click(screen.getByText("x"));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
