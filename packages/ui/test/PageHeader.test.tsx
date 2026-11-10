import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Button, PageHeader, Toolbar, ToolbarSpacer } from "../src/index.js";

describe("PageHeader", () => {
  it("renders h1, description and actions with the primary last", () => {
    render(
      <PageHeader
        title="Customers"
        description="Everyone you sell to or buy from."
        secondaryActions={<Button variant="ghost">Import</Button>}
        primaryAction={<Button variant="primary">New customer</Button>}
      />,
    );
    expect(screen.getByRole("heading", { level: 1, name: "Customers" })).toBeInTheDocument();
    expect(screen.getByText("Everyone you sell to or buy from.")).toHaveClass(
      "polvo-page-header__description",
    );
    const buttons = screen.getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["Import", "New customer"]);
  });

  it("omits the actions container when there are none", () => {
    const { container } = render(<PageHeader title="Money" />);
    expect(container.querySelector(".polvo-page-header__actions")).toBeNull();
  });
});

describe("Toolbar", () => {
  it("passes attributes through and renders a decorative spacer", () => {
    render(
      <Toolbar aria-label="Task filters" role="group">
        <Button>One</Button>
        <ToolbarSpacer data-testid="spacer" />
        <Button>Two</Button>
      </Toolbar>,
    );
    expect(screen.getByRole("group", { name: "Task filters" })).toHaveClass("polvo-toolbar");
    expect(screen.getByTestId("spacer")).toHaveAttribute("aria-hidden", "true");
  });
});
