import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";

import { Checkbox } from "../src/index.js";

describe("Checkbox", () => {
  it("renders a labelled checkbox and toggles on click", async () => {
    const onChange = vi.fn();
    render(<Checkbox label="Accept" onChange={onChange} />);
    const cb = screen.getByRole("checkbox", { name: "Accept" });
    expect(cb).toHaveClass("polvo-checkbox__input");
    await userEvent.setup().click(cb);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(cb).toBeChecked();
  });

  it("forwards ref, native props and puts className on the wrapper", () => {
    const ref = createRef<HTMLInputElement>();
    const { container } = render(
      <Checkbox ref={ref} label="A" name="a" value="v" className="mine" />,
    );
    expect(ref.current).toBeInstanceOf(HTMLInputElement);
    expect(ref.current).toHaveAttribute("name", "a");
    expect(ref.current).toHaveAttribute("value", "v");
    expect(container.querySelector(".polvo-checkbox")).toHaveClass("mine");
  });

  it("applies indeterminate as a DOM property and aria-checked=mixed", () => {
    const { rerender } = render(<Checkbox label="Partial" indeterminate />);
    const cb = screen.getByRole<HTMLInputElement>("checkbox", { name: "Partial" });
    expect(cb.indeterminate).toBe(true);
    expect(cb).toHaveAttribute("aria-checked", "mixed");

    rerender(<Checkbox label="Partial" />);
    expect(cb.indeterminate).toBe(false);
    expect(cb).not.toHaveAttribute("aria-checked");
  });

  it("links hint and error and marks invalid", () => {
    render(<Checkbox label="A" hint="H" error="E" />);
    const cb = screen.getByRole("checkbox", { name: "A" });
    expect(cb).toHaveAttribute("aria-invalid", "true");
    expect(cb).toHaveAccessibleDescription("H E");
  });

  it("toggles with the keyboard and focuses the native input", async () => {
    const user = userEvent.setup();
    render(<Checkbox label="A" />);
    const cb = screen.getByRole("checkbox", { name: "A" });
    await user.tab();
    expect(cb).toHaveFocus();
    await user.keyboard(" ");
    expect(cb).toBeChecked();
  });

  it("does not toggle when disabled", async () => {
    const onChange = vi.fn();
    const { container } = render(<Checkbox label="A" disabled onChange={onChange} />);
    await userEvent.setup().click(screen.getByRole("checkbox", { name: "A" }));
    expect(onChange).not.toHaveBeenCalled();
    expect(container.querySelector(".polvo-checkbox")).toHaveClass("polvo-checkbox--disabled");
  });
});
