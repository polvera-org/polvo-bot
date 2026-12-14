import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { Reorderable, moveAmong } from "../src/index.js";

const ITEMS = [
  { id: "a", label: "Alpha" },
  { id: "b", label: "Bravo" },
  { id: "c", label: "Charlie" },
  { id: "s", label: "Settings" },
];

function Harness({
  pinned,
  onActivate,
  onReorder,
}: {
  pinned?: string[];
  onActivate?: (id: string) => void;
  onReorder?: (ids: string[]) => void;
}) {
  const [items, setItems] = useState(ITEMS);
  return (
    <Reorderable
      items={items}
      axis="horizontal"
      pinned={pinned}
      onReorder={(ids) => {
        onReorder?.(ids);
        setItems(ids.map((id) => ITEMS.find((i) => i.id === id)!));
      }}
      renderItem={(item) => (
        <button type="button" onClick={() => onActivate?.(item.id)}>
          {item.label}
        </button>
      )}
    />
  );
}

const spoken = () => ({
  toHaveTextContent: (t: string) =>
    expect(
      screen
        .getAllByRole("status")
        .map((n) => n.textContent)
        .join(""),
    ).toContain(t),
});
const names = () => screen.getAllByRole("button").map((b) => b.textContent);

describe("moveAmong", () => {
  it("moves one id to another's place and keeps pinned ids where they are", () => {
    expect(moveAmong(["a", "b", "c", "s"], "a", "c", ["s"])).toEqual(["b", "c", "a", "s"]);
    expect(moveAmong(["a", "s", "b", "c"], "a", "c", ["s"])).toEqual(["b", "s", "c", "a"]);
    expect(moveAmong(["a", "b", "s"], "a", "s", ["s"])).toEqual(["a", "b", "s"]);
    expect(moveAmong(["a", "b", "s"], "s", "a", ["s"])).toEqual(["a", "b", "s"]);
  });
});

describe("Reorderable", () => {
  it("lifts with Space, moves with arrows, drops with Space, and keeps focus", async () => {
    const user = userEvent.setup();
    const onReorder = vi.fn();
    render(<Harness onReorder={onReorder} />);
    screen.getByRole("button", { name: "Alpha" }).focus();
    await user.keyboard(" ");
    spoken().toHaveTextContent("Lifted Alpha, position 1 of 4");
    await user.keyboard("{ArrowRight}{ArrowRight}");
    expect(names()).toEqual(["Bravo", "Charlie", "Alpha", "Settings"]);
    spoken().toHaveTextContent("Alpha, position 3 of 4");
    expect(onReorder).not.toHaveBeenCalled();
    await user.keyboard(" ");
    expect(onReorder).toHaveBeenCalledWith(["b", "c", "a", "s"]);
    spoken().toHaveTextContent("Dropped Alpha at position 3 of 4");
    expect(screen.getByRole("button", { name: "Alpha" })).toHaveFocus();
  });

  it("cancels with Escape and puts the item back", async () => {
    const user = userEvent.setup();
    const onReorder = vi.fn();
    render(<Harness onReorder={onReorder} />);
    screen.getByRole("button", { name: "Bravo" }).focus();
    await user.keyboard(" {ArrowLeft}");
    expect(names()[0]).toBe("Bravo");
    await user.keyboard("{Escape}");
    expect(names()).toEqual(["Alpha", "Bravo", "Charlie", "Settings"]);
    expect(onReorder).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Bravo" })).toHaveFocus();
  });

  it("stops at the ends; a drop in place is not a reorder", async () => {
    const user = userEvent.setup();
    const onReorder = vi.fn();
    render(<Harness onReorder={onReorder} />);
    screen.getByRole("button", { name: "Alpha" }).focus();
    await user.keyboard(" {ArrowLeft} ");
    expect(onReorder).not.toHaveBeenCalled();
  });

  it("never moves a pinned item and never lets one be displaced", async () => {
    const user = userEvent.setup();
    const onReorder = vi.fn();
    render(<Harness pinned={["s"]} onReorder={onReorder} />);
    // Settings cannot be lifted.
    screen.getByRole("button", { name: "Settings" }).focus();
    await user.keyboard(" {ArrowLeft}");
    expect(names()).toEqual(["Alpha", "Bravo", "Charlie", "Settings"]);
    // Charlie cannot go past it.
    screen.getByRole("button", { name: "Charlie" }).focus();
    await user.keyboard(" {ArrowRight}{ArrowRight}");
    expect(names()).toEqual(["Alpha", "Bravo", "Charlie", "Settings"]);
    await user.keyboard("{ArrowLeft}");
    expect(names()).toEqual(["Alpha", "Charlie", "Bravo", "Settings"]);
    await user.keyboard(" ");
    expect(onReorder).toHaveBeenCalledWith(["a", "c", "b", "s"]);
  });

  it("a plain click still activates the item", async () => {
    const user = userEvent.setup();
    const onActivate = vi.fn();
    render(<Harness onActivate={onActivate} />);
    await user.click(screen.getByRole("button", { name: "Bravo" }));
    expect(onActivate).toHaveBeenCalledWith("b");
    expect(names()).toEqual(["Alpha", "Bravo", "Charlie", "Settings"]);
  });

  it("Enter still activates and arrows do nothing until an item is lifted", async () => {
    const user = userEvent.setup();
    const onActivate = vi.fn();
    render(<Harness onActivate={onActivate} />);
    screen.getByRole("button", { name: "Alpha" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(names()[0]).toBe("Alpha");
    await user.keyboard("{Enter}");
    expect(onActivate).toHaveBeenCalledWith("a");
  });

  it("reports when an item is held", async () => {
    const user = userEvent.setup();
    const onLiftChange = vi.fn();
    render(
      <Reorderable
        items={ITEMS}
        axis="vertical"
        onReorder={() => {}}
        onLiftChange={onLiftChange}
        renderItem={(i) => <button type="button">{i.label}</button>}
      />,
    );
    screen.getByRole("button", { name: "Alpha" }).focus();
    await user.keyboard(" ");
    expect(onLiftChange).toHaveBeenLastCalledWith(true);
    await user.keyboard("{Escape}");
    expect(onLiftChange).toHaveBeenLastCalledWith(false);
  });

  it("takes a pointer drag without throwing, and says when an item is held and let go", () => {
    const onLiftChange = vi.fn();
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    render(
      <Reorderable
        items={ITEMS}
        axis="horizontal"
        onReorder={() => undefined}
        onLiftChange={onLiftChange}
        renderItem={(item) => <button type="button">{item.label}</button>}
      />,
    );
    const alpha = screen.getByRole("button", { name: "Alpha" });
    fireEvent.mouseDown(alpha, { clientX: 10, clientY: 10, button: 0 });
    fireEvent.mouseMove(document, { clientX: 30, clientY: 10 });
    fireEvent.mouseMove(document, { clientX: 60, clientY: 10 });
    fireEvent.mouseUp(document, { clientX: 60, clientY: 10 });
    expect(onLiftChange.mock.calls.map((c) => c[0])).toEqual([true, false]);
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("does not follow a link when a drag is let go over it", () => {
    render(
      <Reorderable
        items={ITEMS}
        axis="horizontal"
        onReorder={() => undefined}
        renderItem={(item) => <a href={`/${item.id}`}>{item.label}</a>}
      />,
    );
    const alpha = screen.getByRole("link", { name: "Alpha" });
    fireEvent.mouseDown(alpha, { clientX: 10, clientY: 10, button: 0 });
    fireEvent.mouseMove(document, { clientX: 30, clientY: 10 });
    fireEvent.mouseUp(document, { clientX: 30, clientY: 10 });
    // the browser's click after the drag: its default (navigation) must be cancelled
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    alpha.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
});
