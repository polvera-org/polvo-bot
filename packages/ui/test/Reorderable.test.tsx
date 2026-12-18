import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Reorderable, moveAmong } from "../src/index.js";

const ITEMS = [
  { id: "a", label: "Alpha" },
  { id: "b", label: "Bravo" },
  { id: "c", label: "Charlie" },
  { id: "s", label: "Settings" },
];

function Harness({
  keyboard,
  pinned,
  onActivate,
  onReorder,
}: {
  keyboard?: boolean;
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
      keyboard={keyboard}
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
  it("with keyboard off, Space and the arrows do nothing and nothing is announced", async () => {
    const user = userEvent.setup();
    const onReorder = vi.fn();
    render(<Harness keyboard={false} onReorder={onReorder} />);
    screen.getByRole("button", { name: "Alpha" }).focus();
    await user.keyboard(" {ArrowRight}{ArrowRight} ");
    expect(names()).toEqual(["Alpha", "Bravo", "Charlie", "Settings"]);
    expect(onReorder).not.toHaveBeenCalled();
    expect(
      screen
        .getAllByRole("status")
        .map((n) => n.textContent)
        .join(""),
    ).toBe("");
    expect(document.querySelector(".polvo-reorderable__item--lifted")).toBeNull();
  });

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

  it("swallows the immediate click on the carried item, then allows the next real click", async () => {
    const onActivate = vi.fn();
    render(<Harness onActivate={onActivate} />);
    const alpha = screen.getByRole("button", { name: "Alpha" });
    fireEvent.mouseDown(alpha, { clientX: 10, clientY: 10, button: 0 });
    fireEvent.mouseMove(document, { clientX: 30, clientY: 10 });
    fireEvent.mouseUp(document, { clientX: 30, clientY: 10 });
    // browser's synchronous post-mouseup click on the same item is swallowed
    fireEvent.click(alpha);
    expect(onActivate).not.toHaveBeenCalled();
    // a later real click on the same item works
    await new Promise((r) => setTimeout(r, 0));
    fireEvent.click(alpha);
    expect(onActivate).toHaveBeenCalledWith("a");
  });

  it("does not swallow a click on another control immediately after a drag ends", () => {
    const onOutside = vi.fn();
    render(
      <>
        <Reorderable
          items={ITEMS}
          axis="horizontal"
          onReorder={() => undefined}
          renderItem={(item) => <button type="button">{item.label}</button>}
        />
        <button type="button" onClick={onOutside}>
          Outside
        </button>
      </>,
    );
    const alpha = screen.getByRole("button", { name: "Alpha" });
    fireEvent.mouseDown(alpha, { clientX: 10, clientY: 10, button: 0 });
    fireEvent.mouseMove(document, { clientX: 30, clientY: 10 });
    fireEvent.mouseUp(document, { clientX: 200, clientY: 200 });
    fireEvent.click(screen.getByRole("button", { name: "Outside" }));
    expect(onOutside).toHaveBeenCalledTimes(1);
  });

  it("clears its post-drag click guard on unmount", () => {
    const onNext = vi.fn();
    const { unmount } = render(
      <Reorderable
        items={ITEMS}
        axis="horizontal"
        onReorder={() => undefined}
        renderItem={(item) => <button type="button">{item.label}</button>}
      />,
    );
    const alpha = screen.getByRole("button", { name: "Alpha" });
    fireEvent.mouseDown(alpha, { clientX: 10, clientY: 10, button: 0 });
    fireEvent.mouseMove(document, { clientX: 30, clientY: 10 });
    fireEvent.mouseUp(document, { clientX: 30, clientY: 10 });
    unmount();
    render(
      <button type="button" onClick={onNext}>
        Next
      </button>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(onNext).toHaveBeenCalledTimes(1);
  });
});

describe("Reorderable: carried out of the list", () => {
  afterEach(() => vi.restoreAllMocks());
  // jsdom has no layout: the element the items sit in is a 400 × 40 strip at the top left
  const strip = { left: 0, top: 0, right: 400, bottom: 40, width: 400, height: 40, x: 0, y: 0 };
  function Strip(props: {
    disabled?: boolean;
    onReorder?: (ids: string[]) => void;
    onDragMove?: (id: string, point: { x: number; y: number } | null) => void;
    onDropOutside?: (id: string, point: { x: number; y: number }) => void;
  }) {
    return (
      <div data-testid="strip">
        <Reorderable
          items={ITEMS}
          axis="horizontal"
          onReorder={props.onReorder ?? (() => undefined)}
          onDragMove={props.onDragMove}
          onDropOutside={props.onDropOutside}
          disabled={props.disabled}
          renderItem={(item) => <button type="button">{item.label}</button>}
        />
      </div>
    );
  }
  let rerender: (props: Parameters<typeof Strip>[0]) => void = () => undefined;
  const mountStrip = (props: Parameters<typeof Strip>[0]) => {
    const out = render(<Strip {...props} />);
    rerender = (next) => out.rerender(<Strip {...next} />);
    const node = screen.getByTestId("strip");
    // and each item a 100 px slot in it, so a drag finds another item under it
    const slots = ["a", "b", "c", "s"];
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this === node) return strip as DOMRect;
      const at = slots.indexOf(this.dataset.reorderId ?? "");
      if (at < 0) return { ...strip, right: 0, bottom: 0, width: 0, height: 0 } as DOMRect;
      const left = at * 100;
      return { ...strip, left, x: left, right: left + 100, width: 100 } as DOMRect;
    });
    return screen.getByRole("button", { name: "Alpha" });
  };

  it("says where the pointer is while it is outside the list, and once when it is back", () => {
    const onDragMove = vi.fn();
    const alpha = mountStrip({ onDragMove });
    fireEvent.mouseDown(alpha, { clientX: 10, clientY: 10, button: 0 });
    fireEvent.mouseMove(document, { clientX: 30, clientY: 10 });
    fireEvent.mouseMove(document, { clientX: 60, clientY: 20 });
    expect(onDragMove).not.toHaveBeenCalled();
    fireEvent.mouseMove(document, { clientX: 60, clientY: 200 });
    fireEvent.mouseMove(document, { clientX: 80, clientY: 220 });
    expect(onDragMove.mock.calls).toEqual([
      ["a", { x: 60, y: 200 }],
      ["a", { x: 80, y: 220 }],
    ]);
    fireEvent.mouseMove(document, { clientX: 80, clientY: 30 });
    fireEvent.mouseMove(document, { clientX: 90, clientY: 30 });
    expect(onDragMove).toHaveBeenCalledTimes(3);
    expect(onDragMove).toHaveBeenLastCalledWith("a", null);
    fireEvent.mouseUp(document, { clientX: 90, clientY: 30 });
  });

  it("a drop outside goes to onDropOutside, and the list keeps its order", () => {
    const onReorder = vi.fn();
    const onDropOutside = vi.fn();
    const alpha = mountStrip({ onReorder, onDropOutside });
    fireEvent.mouseDown(alpha, { clientX: 10, clientY: 10, button: 0 });
    fireEvent.mouseMove(document, { clientX: 30, clientY: 10 });
    fireEvent.mouseMove(document, { clientX: 260, clientY: 300 });
    fireEvent.mouseUp(document, { clientX: 270, clientY: 320 });
    expect(onDropOutside).toHaveBeenCalledTimes(1);
    expect(onDropOutside).toHaveBeenCalledWith("a", { x: 270, y: 320 });
    expect(onReorder).not.toHaveBeenCalled();
    expect(names()).toEqual(["Alpha", "Bravo", "Charlie", "Settings"]);
    spoken().toHaveTextContent("Dropped Alpha outside the list.");
  });

  it("a drop inside is not a drop outside", () => {
    const onDropOutside = vi.fn();
    const onDragMove = vi.fn();
    const alpha = mountStrip({ onDropOutside, onDragMove });
    fireEvent.mouseDown(alpha, { clientX: 10, clientY: 10, button: 0 });
    fireEvent.mouseMove(document, { clientX: 30, clientY: 10 });
    fireEvent.mouseMove(document, { clientX: 300, clientY: 300 });
    fireEvent.mouseUp(document, { clientX: 300, clientY: 20 });
    expect(onDropOutside).not.toHaveBeenCalled();
  });

  it("let go inside after a last move outside: back inside, then a drop as usual", () => {
    const onDragMove = vi.fn();
    const onDropOutside = vi.fn();
    const alpha = mountStrip({ onDragMove, onDropOutside });
    fireEvent.mouseDown(alpha, { clientX: 10, clientY: 10, button: 0 });
    fireEvent.mouseMove(document, { clientX: 30, clientY: 10 });
    fireEvent.mouseMove(document, { clientX: 60, clientY: 200 });
    fireEvent.mouseUp(document, { clientX: 60, clientY: 20 });
    expect(onDragMove).toHaveBeenLastCalledWith("a", null);
    expect(onDropOutside).not.toHaveBeenCalled();
  });

  it("switched off mid-carry: back inside, and nothing more is reported", () => {
    const onDragMove = vi.fn();
    const onDropOutside = vi.fn();
    const alpha = mountStrip({ onDragMove, onDropOutside });
    fireEvent.mouseDown(alpha, { clientX: 10, clientY: 10, button: 0 });
    fireEvent.mouseMove(document, { clientX: 30, clientY: 10 });
    fireEvent.mouseMove(document, { clientX: 60, clientY: 200 });
    rerender({ onDragMove, onDropOutside, disabled: true });
    expect(onDragMove).toHaveBeenLastCalledWith("a", null);
    const calls = onDragMove.mock.calls.length;
    fireEvent.mouseMove(document, { clientX: 70, clientY: 220 });
    fireEvent.mouseUp(document, { clientX: 70, clientY: 220 });
    expect(onDragMove).toHaveBeenCalledTimes(calls);
    expect(onDropOutside).not.toHaveBeenCalled();
  });

  it("Escape while outside cancels: back inside, no drop", () => {
    const onDropOutside = vi.fn();
    const onDragMove = vi.fn();
    const alpha = mountStrip({ onDropOutside, onDragMove });
    fireEvent.mouseDown(alpha, { clientX: 10, clientY: 10, button: 0 });
    fireEvent.mouseMove(document, { clientX: 30, clientY: 10 });
    fireEvent.mouseMove(document, { clientX: 300, clientY: 300 });
    fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
    expect(onDragMove).toHaveBeenLastCalledWith("a", null);
    fireEvent.mouseUp(document, { clientX: 300, clientY: 300 });
    expect(onDropOutside).not.toHaveBeenCalled();
  });

  it("follows a touch carried out of the list", () => {
    vi.useFakeTimers();
    try {
      const onDropOutside = vi.fn();
      const onDragMove = vi.fn();
      const alpha = mountStrip({ onDropOutside, onDragMove });
      const at = (x: number, y: number) => ({ touches: [{ clientX: x, clientY: y }] });
      fireEvent.touchStart(alpha, at(10, 10));
      act(() => {
        vi.advanceTimersByTime(300);
      });
      fireEvent.touchMove(alpha, at(60, 200));
      expect(onDragMove).toHaveBeenLastCalledWith("a", { x: 60, y: 200 });
      fireEvent.touchEnd(alpha, { touches: [], changedTouches: [{ clientX: 70, clientY: 210 }] });
      expect(onDropOutside).toHaveBeenCalledWith("a", { x: 70, y: 210 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("without onDropOutside a drop outside reorders as before", () => {
    const onReorder = vi.fn();
    const alpha = mountStrip({ onReorder });
    fireEvent.mouseDown(alpha, { clientX: 10, clientY: 10, button: 0 });
    fireEvent.mouseMove(document, { clientX: 30, clientY: 10 });
    fireEvent.mouseMove(document, { clientX: 260, clientY: 300 });
    fireEvent.mouseUp(document, { clientX: 260, clientY: 300 });
    // the item stays on its axis: it is over Charlie's slot
    expect(onReorder).toHaveBeenCalledWith(["b", "c", "a", "s"]);
  });

  it("a drop inside, over another item, still reorders with the new callbacks set", () => {
    const onReorder = vi.fn();
    const onDropOutside = vi.fn();
    const alpha = mountStrip({ onReorder, onDropOutside, onDragMove: () => undefined });
    fireEvent.mouseDown(alpha, { clientX: 10, clientY: 10, button: 0 });
    fireEvent.mouseMove(document, { clientX: 30, clientY: 10 });
    fireEvent.mouseMove(document, { clientX: 260, clientY: 20 });
    fireEvent.mouseUp(document, { clientX: 260, clientY: 20 });
    expect(onReorder).toHaveBeenCalledWith(["b", "c", "a", "s"]);
    expect(onDropOutside).not.toHaveBeenCalled();
  });
});
