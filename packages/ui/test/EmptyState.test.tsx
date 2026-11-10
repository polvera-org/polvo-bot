import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Button, EmptyState, SuggestionChip } from "../src/index.js";

describe("EmptyState", () => {
  it("renders icon (decorative), title, description, actions and suggestion", () => {
    render(
      <EmptyState
        icon={<svg data-testid="icon" />}
        title="No customers yet"
        description="Add your first customer, or just tell Polvo about them."
        action={<Button variant="primary">Add customer</Button>}
        secondaryAction={<Button variant="ghost">Ask Polvo</Button>}
        suggestion={<SuggestionChip>Add a customer called…</SuggestionChip>}
      />,
    );
    expect(screen.getByTestId("icon").parentElement).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByText("No customers yet")).toHaveClass("polvo-empty__title");
    expect(screen.getByRole("button", { name: "Add customer" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ask Polvo" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add a customer called…" })).toBeInTheDocument();
  });

  it("minimal: title only", () => {
    const { container } = render(<EmptyState title="Nothing matches 'xyz'." />);
    expect(container.querySelector(".polvo-empty__actions")).toBeNull();
    expect(container.querySelector(".polvo-empty__icon")).toBeNull();
  });
});
