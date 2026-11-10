import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { IconButton, Menu, MenuItem, MenuSeparator } from "../src/index.js";

function setup(onDelete = vi.fn(), onRename = vi.fn()) {
  render(
    <Menu
      aria-label="Task actions"
      trigger={(p) => <IconButton {...p} icon={<svg />} aria-label="More actions" />}
    >
      <MenuItem onSelect={onRename}>Rename</MenuItem>
      <MenuItem disabled>Duplicate</MenuItem>
      <MenuSeparator />
      <MenuItem danger onSelect={onDelete}>
        Delete task…
      </MenuItem>
    </Menu>,
  );
  return { trigger: screen.getByRole("button", { name: "More actions" }), onDelete, onRename };
}

describe("Menu", () => {
  it("opens a labelled menu, focuses the first item, arrows skip disabled", async () => {
    const user = userEvent.setup();
    const { trigger } = setup();
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    await user.click(trigger);
    expect(screen.getByRole("menu", { name: "Task actions" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Rename" })).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: "Delete task…" })).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: "Rename" })).toHaveFocus();
    await user.keyboard("{End}");
    expect(screen.getByRole("menuitem", { name: "Delete task…" })).toHaveClass(
      "polvo-menu__item--danger",
    );
    expect(screen.getByRole("separator")).toBeInTheDocument();
  });

  it("selecting closes, returns focus to the trigger, then runs onSelect", async () => {
    const user = userEvent.setup();
    let focusedAtSelect: Element | null = null;
    const onDelete = vi.fn(() => {
      focusedAtSelect = document.activeElement;
    });
    const { trigger } = setup(onDelete);
    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "Delete task…" }));
    expect(onDelete).toHaveBeenCalledOnce();
    // focus is already back on the trigger when onSelect runs (dialogs restore to it)
    expect(focusedAtSelect).toBe(trigger);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it("Escape closes; Tab closes", async () => {
    const user = userEvent.setup();
    const { trigger } = setup();
    await user.click(trigger);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger).toHaveFocus();
    await user.click(trigger);
    await user.keyboard("{Tab}");
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
