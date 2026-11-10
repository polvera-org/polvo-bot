import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";

import { Button } from "../src/index.js";

describe("Button", () => {
  it("renders with variant + size classes and type=button", () => {
    render(
      <Button variant="primary" size="sm">
        Go
      </Button>,
    );
    const b = screen.getByRole("button", { name: "Go" });
    expect(b).toHaveClass("polvo-button", "polvo-button--primary", "polvo-button--sm");
    expect(b).toHaveAttribute("type", "button");
  });

  it("forwards ref, className and native props", () => {
    const ref = createRef<HTMLButtonElement>();
    render(
      <Button ref={ref} className="mine" data-x="1" type="submit">
        A
      </Button>,
    );
    expect(ref.current).toBeInstanceOf(HTMLButtonElement);
    expect(ref.current).toHaveClass("mine");
    expect(ref.current).toHaveAttribute("data-x", "1");
    expect(ref.current).toHaveAttribute("type", "submit");
  });

  it("calls onClick; blocks it while loading", async () => {
    const onClick = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(<Button onClick={onClick}>A</Button>);
    await user.click(screen.getByRole("button"));
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(
      <Button loading onClick={onClick}>
        A
      </Button>,
    );
    const b = screen.getByRole("button");
    expect(b).toHaveAttribute("aria-busy", "true");
    expect(b).toHaveClass("polvo-button--loading");
    await user.click(b);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("does not click when disabled", async () => {
    const onClick = vi.fn();
    render(
      <Button disabled onClick={onClick}>
        A
      </Button>,
    );
    await userEvent.setup().click(screen.getByRole("button"));
    expect(onClick).not.toHaveBeenCalled();
  });
});
