import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { Fab } from "../src/index.js";

describe("Fab", () => {
  it("is a button named by its label, with a decorative icon", async () => {
    const onClick = vi.fn();
    render(<Fab icon={<svg data-testid="icon" />} label="New agent" onClick={onClick} />);
    const button = screen.getByRole("button", { name: "New agent" });
    expect(button).toHaveAttribute("type", "button");
    expect(button).toHaveAttribute("title", "New agent");
    expect(screen.getByTestId("icon").parentElement).toHaveAttribute("aria-hidden", "true");
    await userEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("extended shows the label as text", () => {
    render(<Fab icon={<svg />} label="New agent" extended />);
    const button = screen.getByRole("button", { name: "New agent" });
    expect(button).toHaveClass("polvo-fab--extended");
    expect(button).not.toHaveAttribute("aria-label");
    expect(screen.getByText("New agent")).toHaveClass("polvo-fab__label");
  });
});
