import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { TreeView, type TreeItem } from "../src/index.js";

const items: TreeItem[] = [
  { id: "src", label: "src", depth: 0, kind: "branch", expanded: true },
  { id: "src/a.ts", label: "a.ts", depth: 1, kind: "leaf", selected: true, trailing: <b>M</b> },
  { id: "src/lib", label: "lib", depth: 1, kind: "branch", expanded: false },
  { id: "docs", label: "docs", depth: 0, kind: "branch", expanded: false },
  { id: "x.bin", label: "x.bin", depth: 0, kind: "leaf", disabled: true, detail: "2 KB" },
];

function setup(list: TreeItem[] = items) {
  const onToggle = vi.fn();
  const onActivate = vi.fn();
  render(<TreeView aria-label="Files" items={list} onToggle={onToggle} onActivate={onActivate} />);
  return { onToggle, onActivate, user: userEvent.setup() };
}

const row = (name: string) => screen.getByRole("treeitem", { name: new RegExp(name) });

describe("TreeView", () => {
  it("sets aria attributes", () => {
    setup();
    expect(screen.getByRole("tree", { name: "Files" })).toBeInTheDocument();
    expect(row("^src$")).toHaveAttribute("aria-level", "1");
    expect(row("^src$")).toHaveAttribute("aria-expanded", "true");
    expect(row("a.ts")).toHaveAttribute("aria-level", "2");
    expect(row("a.ts")).not.toHaveAttribute("aria-expanded");
    expect(row("a.ts")).toHaveAttribute("aria-selected", "true");
    expect(row("^lib$")).toHaveAttribute("aria-expanded", "false");
    expect(row("x.bin")).toHaveAttribute("aria-disabled", "true");
  });

  it("has one tab stop on the selected row, else the first", () => {
    setup();
    const stops = screen.getAllByRole("treeitem").filter((r) => r.tabIndex === 0);
    expect(stops).toEqual([row("a.ts")]);
  });

  it("falls back to the first row without a selection", () => {
    setup(items.map((i) => ({ ...i, selected: false })));
    expect(row("^src$").tabIndex).toBe(0);
  });

  it("moves with arrows, Home and End, and the tab stop follows", async () => {
    const { user } = setup();
    row("a.ts").focus();
    await user.keyboard("{ArrowDown}");
    expect(row("^lib$")).toHaveFocus();
    expect(row("^lib$").tabIndex).toBe(0);
    expect(row("a.ts").tabIndex).toBe(-1);
    await user.keyboard("{ArrowUp}");
    expect(row("a.ts")).toHaveFocus();
    await user.keyboard("{End}");
    expect(row("x.bin")).toHaveFocus();
    await user.keyboard("{Home}");
    expect(row("^src$")).toHaveFocus();
  });

  it("Right opens a closed branch, or moves to the first child of an open one", async () => {
    const { user, onToggle } = setup();
    row("^docs$").focus();
    await user.keyboard("{ArrowRight}");
    expect(onToggle).toHaveBeenCalledWith("docs");
    row("^src$").focus();
    await user.keyboard("{ArrowRight}");
    expect(row("a.ts")).toHaveFocus();
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("Left closes an open branch, or moves to the parent", async () => {
    const { user, onToggle } = setup();
    row("^src$").focus();
    await user.keyboard("{ArrowLeft}");
    expect(onToggle).toHaveBeenCalledWith("src");
    row("a.ts").focus();
    await user.keyboard("{ArrowLeft}");
    expect(row("^src$")).toHaveFocus();
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("Enter and Space toggle branches and activate leaves", async () => {
    const { user, onToggle, onActivate } = setup();
    row("^docs$").focus();
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    expect(onToggle).toHaveBeenCalledTimes(2);
    row("a.ts").focus();
    await user.keyboard("{Enter}");
    expect(onActivate).toHaveBeenCalledWith("src/a.ts");
  });

  it("click toggles a branch and activates a leaf", async () => {
    const { user, onToggle, onActivate } = setup();
    await user.click(row("^docs$"));
    expect(onToggle).toHaveBeenCalledWith("docs");
    await user.click(row("a.ts"));
    expect(onActivate).toHaveBeenCalledWith("src/a.ts");
    expect(onActivate).toHaveBeenCalledTimes(1);
  });

  it("disabled rows do nothing", async () => {
    const { user, onToggle, onActivate } = setup();
    await user.click(row("x.bin"));
    await user.keyboard("{Enter}");
    expect(onActivate).not.toHaveBeenCalled();
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("renders detail and trailing slots, and a title for the label", () => {
    setup();
    expect(screen.getByText("2 KB")).toHaveClass("polvo-tree__detail");
    expect(screen.getByText("M").parentElement).toHaveClass("polvo-tree__trailing");
    expect(screen.getByText("a.ts")).toHaveAttribute("title", "a.ts");
  });

  it("shows emptyText when items is empty", () => {
    render(
      <TreeView aria-label="Files" items={[]} onToggle={vi.fn()} onActivate={vi.fn()} emptyText="Nothing here" />,
    );
    expect(screen.getByText("Nothing here")).toBeInTheDocument();
    expect(screen.queryByRole("tree")).toBeNull();
  });
});
