import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { EntityChip, FilterChip, SuggestionChip, Switch } from "../src/index.js";

describe("EntityChip", () => {
  it("interactive chip is one button with action, title, meta and Open", async () => {
    const onClick = vi.fn();
    render(
      <EntityChip
        icon={<svg />}
        action="Created task"
        title="Pay electricity bill"
        meta="Due Fri"
        onClick={onClick}
      />,
    );
    const chip = screen.getByRole("button", {
      name: /Created task Pay electricity bill Due Fri Open/,
    });
    await userEvent.click(chip);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("static without onClick", () => {
    render(<EntityChip title="Padaria Silva" />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText("Open")).toBeNull();
  });
});

describe("SuggestionChip", () => {
  it("is a button with a decorative icon", async () => {
    const onClick = vi.fn();
    render(
      <SuggestionChip icon={<svg data-testid="i" />} onClick={onClick}>
        Who still owes me money?
      </SuggestionChip>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Who still owes me money?" }));
    expect(onClick).toHaveBeenCalledOnce();
    expect(screen.getByTestId("i").parentElement).toHaveAttribute("aria-hidden", "true");
  });
});

describe("FilterChip", () => {
  it("toggle button reports the next state", async () => {
    const onSelectedChange = vi.fn();
    const { rerender } = render(
      <FilterChip onSelectedChange={onSelectedChange} count={2}>
        Overdue
      </FilterChip>,
    );
    const chip = screen.getByRole("button", { name: "Overdue 2" });
    expect(chip).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(chip);
    expect(onSelectedChange).toHaveBeenLastCalledWith(true);
    rerender(
      <FilterChip selected onSelectedChange={onSelectedChange}>
        Overdue
      </FilterChip>,
    );
    expect(screen.getByRole("button", { name: "Overdue" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(screen.getByRole("button", { name: "Overdue" }));
    expect(onSelectedChange).toHaveBeenLastCalledWith(false);
  });
});

describe("Switch", () => {
  it("labelled + described switch toggles (uncontrolled)", async () => {
    const onCheckedChange = vi.fn();
    render(
      <Switch
        label="Manage money"
        description="Record payments and see what's owed."
        onCheckedChange={onCheckedChange}
      />,
    );
    const sw = screen.getByRole("switch", { name: "Manage money" });
    expect(sw).toHaveAccessibleDescription("Record payments and see what's owed.");
    expect(sw).toHaveAttribute("aria-checked", "false");
    await userEvent.click(sw);
    expect(sw).toHaveAttribute("aria-checked", "true");
    expect(onCheckedChange).toHaveBeenCalledWith(true);
    // clicking the label toggles too
    await userEvent.click(screen.getByText("Manage money"));
    expect(sw).toHaveAttribute("aria-checked", "false");
  });

  it("controlled and disabled", async () => {
    const onCheckedChange = vi.fn();
    render(<Switch aria-label="Run code" checked disabled onCheckedChange={onCheckedChange} />);
    const sw = screen.getByRole("switch", { name: "Run code" });
    expect(sw).toHaveAttribute("aria-checked", "true");
    await userEvent.click(sw);
    expect(onCheckedChange).not.toHaveBeenCalled();
  });
});
