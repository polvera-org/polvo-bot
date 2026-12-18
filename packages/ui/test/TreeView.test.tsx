import { createEvent, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { IconButton, Menu, MenuItem, TreeView, useRowDrag, type TreeItem } from "../src/index.js";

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
      <TreeView
        aria-label="Files"
        items={[]}
        onToggle={vi.fn()}
        onActivate={vi.fn()}
        emptyText="Nothing here"
      />,
    );
    expect(screen.getByText("Nothing here")).toBeInTheDocument();
    expect(screen.queryByRole("tree")).toBeNull();
  });

  describe("row actions", () => {
    function withMenu() {
      const onDelete = vi.fn();
      const list: TreeItem[] = [
        {
          id: "docs",
          label: "docs",
          depth: 0,
          kind: "branch",
          expanded: false,
          actions: (
            <Menu
              aria-label="docs actions"
              trigger={(p) => (
                <IconButton
                  {...p}
                  tabIndex={-1}
                  size="sm"
                  icon={<b>…</b>}
                  aria-label="More for docs"
                />
              )}
            >
              <MenuItem danger onSelect={onDelete}>
                Delete…
              </MenuItem>
            </Menu>
          ),
        },
        { id: "x.md", label: "x.md", depth: 0, kind: "leaf" },
      ];
      return { onDelete, ...setup(list) };
    }

    it("names the row by its own words, not its menu button", () => {
      withMenu();
      expect(screen.getByRole("treeitem", { name: "docs" })).toBeInTheDocument();
    });

    it("keeps one tab stop: the action button is out of the tab order", () => {
      withMenu();
      expect(screen.getByRole("button", { name: "More for docs" })).toHaveAttribute(
        "tabindex",
        "-1",
      );
      expect(screen.getAllByRole("treeitem").filter((r) => r.tabIndex === 0)).toHaveLength(1);
    });

    it("a click on the action opens its menu and never toggles the row", async () => {
      const { user, onToggle, onDelete } = withMenu();
      await user.click(screen.getByRole("button", { name: "More for docs" }));
      await user.click(await screen.findByRole("menuitem", { name: "Delete…" }));
      expect(onDelete).toHaveBeenCalledTimes(1);
      expect(onToggle).not.toHaveBeenCalled();
    });

    it("Shift+F10 on the row opens its menu; Enter on an item does not reach the row", async () => {
      const { user, onToggle, onDelete } = withMenu();
      row("^docs").focus();
      await user.keyboard("{Shift>}{F10}{/Shift}");
      const item = await screen.findByRole("menuitem", { name: "Delete…" });
      expect(item).toHaveFocus();
      await user.keyboard("{Enter}");
      expect(onDelete).toHaveBeenCalledTimes(1);
      expect(onToggle).not.toHaveBeenCalled();
    });

    it("a right click on a row with actions opens its menu", async () => {
      const { user } = withMenu();
      await user.pointer({ keys: "[MouseRight]", target: row("^docs") });
      expect(await screen.findByRole("menuitem", { name: "Delete…" })).toBeInTheDocument();
    });
  });

  describe("dragging a row", () => {
    const files: TreeItem[] = [
      { id: "a.ts", label: "a.ts", depth: 0, kind: "leaf", draggable: true },
      { id: "b.ts", label: "b.ts", depth: 0, kind: "leaf" },
      {
        id: "c.ts",
        label: "c.ts",
        depth: 0,
        kind: "leaf",
        draggable: true,
        actions: (
          <Menu
            aria-label="c actions"
            trigger={(p) => (
              <IconButton {...p} tabIndex={-1} size="sm" icon={<b>…</b>} aria-label="More for c" />
            )}
          >
            <MenuItem onSelect={() => {}}>Delete…</MenuItem>
          </Menu>
        ),
      },
    ];

    function drag(list: TreeItem[] = files) {
      const onDragMove = vi.fn();
      const onDrop = vi.fn();
      const onActivate = vi.fn();
      const view = render(
        <TreeView
          aria-label="Files"
          items={list}
          onToggle={() => {}}
          onActivate={onActivate}
          onDragMove={onDragMove}
          onDrop={onDrop}
        />,
      );
      return { onDragMove, onDrop, onActivate, ...view };
    }
    const press = (el: Element, x = 10, y = 10, button = 0) =>
      fireEvent.mouseDown(el, { button, clientX: x, clientY: y });
    const move = (x: number, y: number) =>
      fireEvent.mouseMove(document, { clientX: x, clientY: y });

    it("waits for 6 px, then reports every move and the drop", () => {
      const { onDragMove, onDrop } = drag();
      press(row("a.ts"));
      move(14, 10);
      expect(onDragMove).not.toHaveBeenCalled();
      expect(row("a.ts")).not.toHaveClass("polvo-tree__row--dragging");
      move(20, 10);
      expect(onDragMove).toHaveBeenLastCalledWith("a.ts", { x: 20, y: 10 });
      expect(row("a.ts")).toHaveClass("polvo-tree__row--dragging");
      move(60, 40);
      expect(onDragMove).toHaveBeenLastCalledWith("a.ts", { x: 60, y: 40 });
      fireEvent.mouseUp(document, { clientX: 61, clientY: 41 });
      expect(onDrop).toHaveBeenCalledExactlyOnceWith("a.ts", { x: 61, y: 41 });
      expect(row("a.ts")).not.toHaveClass("polvo-tree__row--dragging");
      // the drop ends the drag: later moves report nothing
      onDragMove.mockClear();
      move(90, 90);
      expect(onDragMove).not.toHaveBeenCalled();
    });

    it("swallows the click the release makes on the row, but not a later one", async () => {
      const { onDrop, onActivate } = drag();
      press(row("a.ts"));
      move(40, 10);
      fireEvent.mouseUp(row("a.ts"), { clientX: 40, clientY: 10 });
      fireEvent.click(row("a.ts"));
      expect(onDrop).toHaveBeenCalledTimes(1);
      expect(onActivate).not.toHaveBeenCalled();
      await new Promise((r) => setTimeout(r, 5));
      fireEvent.click(row("a.ts"));
      expect(onActivate).toHaveBeenCalledWith("a.ts");
    });

    it("a press that never moves 6 px is a click", () => {
      const { onDragMove, onDrop, onActivate } = drag();
      press(row("a.ts"));
      move(13, 12);
      fireEvent.mouseUp(row("a.ts"), { clientX: 13, clientY: 12 });
      fireEvent.click(row("a.ts"));
      expect(onDragMove).not.toHaveBeenCalled();
      expect(onDrop).not.toHaveBeenCalled();
      expect(onActivate).toHaveBeenCalledWith("a.ts");
    });

    it("ignores rows that are not draggable, other buttons and disabled rows", () => {
      const { onDragMove, onDrop } = drag([
        ...files,
        { id: "d.ts", label: "d.ts", depth: 0, kind: "leaf", draggable: true, disabled: true },
      ]);
      press(row("b.ts"));
      move(50, 10);
      fireEvent.mouseUp(document, { clientX: 50, clientY: 10 });
      press(row("a.ts"), 10, 10, 2);
      move(50, 10);
      fireEvent.mouseUp(document, { clientX: 50, clientY: 10 });
      press(row("d.ts"));
      move(50, 10);
      fireEvent.mouseUp(document, { clientX: 50, clientY: 10 });
      expect(onDragMove).not.toHaveBeenCalled();
      expect(onDrop).not.toHaveBeenCalled();
    });

    it("does not start from the row's actions", () => {
      const { onDragMove, onDrop } = drag();
      press(row("c.ts").querySelector(".polvo-tree__actions button")!);
      move(50, 10);
      fireEvent.mouseUp(document, { clientX: 50, clientY: 10 });
      expect(onDragMove).not.toHaveBeenCalled();
      expect(onDrop).not.toHaveBeenCalled();
    });

    it("does not start from a link or an input inside the row", () => {
      const { onDragMove } = drag([
        { id: "l", label: <a href="/x">link</a>, depth: 0, kind: "leaf", draggable: true },
        { id: "i", label: <input aria-label="name" />, depth: 0, kind: "leaf", draggable: true },
      ]);
      press(screen.getByRole("link", { name: "link" }));
      move(50, 10);
      fireEvent.mouseUp(document);
      press(screen.getByRole("textbox", { name: "name" }));
      move(50, 10);
      fireEvent.mouseUp(document);
      expect(onDragMove).not.toHaveBeenCalled();
    });

    it("Escape cancels with null, drops nothing, and still swallows the release click", () => {
      const { onDragMove, onDrop, onActivate } = drag();
      press(row("a.ts"));
      move(40, 10);
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(onDragMove).toHaveBeenLastCalledWith("a.ts", null);
      expect(row("a.ts")).not.toHaveClass("polvo-tree__row--dragging");
      const calls = onDragMove.mock.calls.length;
      move(80, 10);
      expect(onDragMove).toHaveBeenCalledTimes(calls);
      fireEvent.mouseUp(row("a.ts"), { clientX: 80, clientY: 10 });
      fireEvent.click(row("a.ts"));
      expect(onDrop).not.toHaveBeenCalled();
      expect(onActivate).not.toHaveBeenCalled();
    });

    it("Escape before the threshold is left alone", () => {
      const { onDragMove } = drag();
      press(row("a.ts"));
      const event = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      document.body.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      expect(onDragMove).not.toHaveBeenCalled();
    });

    it("a window blur cancels with null", () => {
      const { onDragMove, onDrop } = drag();
      press(row("a.ts"));
      move(40, 10);
      fireEvent.blur(window);
      expect(onDragMove).toHaveBeenLastCalledWith("a.ts", null);
      move(80, 10);
      fireEvent.mouseUp(document);
      expect(onDrop).not.toHaveBeenCalled();
      expect(onDragMove).toHaveBeenCalledTimes(2);
    });

    it("unmounting mid-drag cancels with null and leaves no listener behind", () => {
      const { onDragMove, onDrop, unmount } = drag();
      press(row("a.ts"));
      move(40, 10);
      unmount();
      expect(onDragMove).toHaveBeenLastCalledWith("a.ts", null);
      const calls = onDragMove.mock.calls.length;
      move(80, 10);
      fireEvent.mouseUp(document);
      expect(onDragMove).toHaveBeenCalledTimes(calls);
      expect(onDrop).not.toHaveBeenCalled();
    });

    it("keeps the keyboard: arrows, Enter and the context menu key work on a draggable row", async () => {
      const { onActivate } = drag();
      const user = userEvent.setup();
      row("a.ts").focus();
      await user.keyboard("{ArrowDown}");
      expect(row("b.ts")).toHaveFocus();
      await user.keyboard("{ArrowUp}{Enter}");
      expect(onActivate).toHaveBeenCalledWith("a.ts");
      row("c.ts").focus();
      await user.keyboard("{Shift>}{F10}{/Shift}");
      expect(await screen.findByRole("menuitem", { name: "Delete…" })).toBeInTheDocument();
    });
  });
});

describe("useRowDrag", () => {
  function Rows({
    onMove,
    onDrop,
  }: {
    onMove: (id: string, p: unknown) => void;
    onDrop: (id: string) => void;
  }) {
    const { draggingId, startDrag } = useRowDrag(onMove, onDrop);
    return (
      <ul>
        <li
          data-testid="row"
          data-dragging={draggingId === "a"}
          onMouseDown={(e) => startDrag(e, "a", "input")}
        >
          <a href="/a">link</a>
          <input aria-label="field" />
        </li>
      </ul>
    );
  }

  it("carries a row that is a link, and stops the browser's own link drag meanwhile", () => {
    const onMove = vi.fn();
    const onDrop = vi.fn();
    render(<Rows onMove={onMove} onDrop={onDrop} />);
    const link = screen.getByRole("link");
    fireEvent.mouseDown(link, { clientX: 0, clientY: 0, button: 0 });
    fireEvent.mouseMove(document, { clientX: 20, clientY: 0 });
    expect(onMove).toHaveBeenCalledWith("a", { x: 20, y: 0 });
    const native = createEvent.dragStart(link);
    fireEvent(link, native);
    expect(native.defaultPrevented).toBe(true);
    fireEvent.mouseUp(document, { clientX: 30, clientY: 0 });
    expect(onDrop).toHaveBeenCalledWith("a", { x: 30, y: 0 });
    // after the drop the browser's drag is its own again
    const later = createEvent.dragStart(link);
    fireEvent(link, later);
    expect(later.defaultPrevented).toBe(false);
  });

  it("a press on what `ignore` names never starts a drag", () => {
    const onMove = vi.fn();
    render(<Rows onMove={onMove} onDrop={vi.fn()} />);
    fireEvent.mouseDown(screen.getByLabelText("field"), { clientX: 0, clientY: 0, button: 0 });
    fireEvent.mouseMove(document, { clientX: 40, clientY: 0 });
    expect(onMove).not.toHaveBeenCalled();
  });
});
