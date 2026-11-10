import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { NavRow, RowGroup } from "../src/index.js";

describe("RowGroup", () => {
  it("is a region named by its title, with aside and note", () => {
    render(
      <RowGroup title="Your team" aside="3" note="Everything about who works for you.">
        <NavRow label="Agents" href="/agents" />
        <NavRow label="Skills" href="/skills" />
      </RowGroup>,
    );
    const group = screen.getByRole("region", { name: "Your team" });
    expect(group).toHaveClass("polvo-row-group");
    expect(screen.getByRole("heading", { level: 2, name: "Your team" })).toBeInTheDocument();
    expect(screen.getByText("3")).toHaveClass("polvo-row-group__aside");
    expect(screen.getByText("Everything about who works for you.")).toHaveClass(
      "polvo-row-group__note",
    );
    expect(group.querySelector(".polvo-row-group__surface")!.children).toHaveLength(2);
  });

  it("takes a heading level, or no title at all", () => {
    const { container, rerender } = render(
      <RowGroup title="Limits" headingLevel={3}>
        <div>row</div>
      </RowGroup>,
    );
    expect(screen.getByRole("heading", { level: 3, name: "Limits" })).toBeInTheDocument();
    rerender(
      <RowGroup aria-label="Danger zone">
        <div>row</div>
      </RowGroup>,
    );
    expect(container.querySelector(".polvo-row-group__header")).toBeNull();
    expect(screen.getByRole("region", { name: "Danger zone" })).toBeInTheDocument();
  });
});
