import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { NavRow } from "../src/index.js";

describe("NavRow", () => {
  it("with href: a link with label, description, value and a chevron", () => {
    const { container } = render(
      <NavRow
        icon={<svg data-testid="icon" />}
        label="Keys & logins"
        description="What your agents sign in with"
        value="3"
        href="/settings/credentials"
        current
      />,
    );
    const link = screen.getByRole("link", { name: /Keys & logins/ });
    expect(link).toHaveAttribute("href", "/settings/credentials");
    expect(link).toHaveAttribute("aria-current", "page");
    expect(link).toHaveClass("polvo-nav-row--interactive", "polvo-nav-row--current");
    expect(screen.getByText("What your agents sign in with")).toHaveClass(
      "polvo-nav-row__description",
    );
    expect(screen.getByText("3")).toHaveClass("polvo-nav-row__value");
    expect(screen.getByTestId("icon").parentElement).toHaveAttribute("aria-hidden", "true");
    expect(container.querySelector(".polvo-nav-row__chevron")).not.toBeNull();
  });

  it("with only onClick: a button, no chevron; danger tone; disabled", async () => {
    const onClick = vi.fn();
    const { container, rerender } = render(
      <NavRow label="Delete agent" tone="danger" onClick={onClick} />,
    );
    const button = screen.getByRole("button", { name: "Delete agent" });
    expect(button).toHaveClass("polvo-nav-row--danger");
    expect(container.querySelector(".polvo-nav-row__chevron")).toBeNull();
    await userEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
    rerender(<NavRow label="Delete agent" onClick={onClick} disabled />);
    expect(screen.getByRole("button", { name: "Delete agent" })).toBeDisabled();
  });

  it("with neither: a plain row holding a trailing control", () => {
    render(
      <NavRow label="Dark mode" trailing={<input type="checkbox" aria-label="Dark mode" />} />,
    );
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("checkbox", { name: "Dark mode" }).parentElement).toHaveClass(
      "polvo-nav-row__trailing",
    );
  });

  it("a link's onClick can take over navigation", async () => {
    const onClick = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    render(<NavRow label="Agents" href="/agents" onClick={onClick} />);
    await userEvent.click(screen.getByRole("link", { name: "Agents" }));
    expect(onClick).toHaveBeenCalledOnce();
  });
});
