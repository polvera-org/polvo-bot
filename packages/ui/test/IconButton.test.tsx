import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";

import { IconButton } from "../src/index.js";

describe("IconButton", () => {
  it("is named by aria-label, which doubles as the tooltip", () => {
    render(<IconButton icon={<svg />} aria-label="More actions" />);
    const b = screen.getByRole("button", { name: "More actions" });
    expect(b).toHaveAttribute("title", "More actions");
    expect(b).toHaveAttribute("type", "button");
    expect(b).toHaveClass("polvo-button--ghost", "polvo-icon-button", "polvo-icon-button--md");
  });

  it("supports variant, size, ref and click", async () => {
    const ref = createRef<HTMLButtonElement>();
    const onClick = vi.fn();
    render(
      <IconButton
        ref={ref}
        icon={<svg />}
        aria-label="Send"
        title="Send message"
        variant="primary"
        size="sm"
        onClick={onClick}
      />,
    );
    expect(ref.current).toHaveClass("polvo-button--primary", "polvo-icon-button--sm");
    expect(ref.current).toHaveAttribute("title", "Send message");
    await userEvent.click(ref.current!);
    expect(onClick).toHaveBeenCalledOnce();
  });
});
