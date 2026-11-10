import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { Polvera, PolveraMark, POLVERA_LABEL } from "../src/index.js";

describe("Polvera", () => {
  beforeEach(() => {
    // jsdom has no 2D canvas: what a browser without one does. The still mark must stay.
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });

  it("is one labelled figure, with the still mark until the engine draws", () => {
    render(<Polvera cue={{ key: 1, reaction: "wave", say: "Hi" }} />);
    const figure = screen.getByRole("img", { name: POLVERA_LABEL });
    expect(figure).toHaveClass("polvo-polvera");
    expect(figure.querySelector("svg")).not.toBeNull();
    expect(figure.querySelector("canvas")).toHaveAttribute("aria-hidden", "true");
    expect(figure.querySelector("canvas")).not.toHaveAttribute("data-ready");
  });

  it("takes a label and a class", () => {
    render(<Polvera label="polvera says hi" className="mine" theme="dark" motion={false} />);
    expect(screen.getByRole("img", { name: "polvera says hi" })).toHaveClass("mine");
  });

  it("the mark is decorative unless titled", () => {
    const { container, rerender } = render(<PolveraMark />);
    expect(container.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    rerender(<PolveraMark title="polvera" />);
    expect(screen.getByRole("img", { name: "polvera" })).toBeInTheDocument();
  });
});
