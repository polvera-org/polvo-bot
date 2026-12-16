import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SplitView, sizesAfterResize, type SplitViewProps } from "../src/index.js";

/*
 * jsdom has no layout: every box is 0 × 0. `lay` gives the split's cells and borders the boxes a
 * browser would, from the flex weights the cells carry right now (so a preview moves them too).
 * A border is 1 px; the split runs from 0 along its axis and is 600 px across the other one.
 */
function lay(root: HTMLElement, length: number) {
  const place = (split: HTMLElement, start: number, len: number) => {
    const row = split.dataset.dir === "row";
    const cells = [...split.children].filter((c) =>
      c.classList.contains("polvo-split__cell"),
    ) as HTMLElement[];
    const borders = [...split.children].filter((c) =>
      c.classList.contains("polvo-split__divider"),
    ) as HTMLElement[];
    const free = len - borders.length;
    const grow = cells.map((c) => Number.parseFloat(c.style.flexGrow));
    const total = grow.reduce((a, b) => a + b, 0);
    let at = start;
    cells.forEach((cell, i) => {
      const size = (free * grow[i]!) / total;
      boxes.set(cell, row ? box(at, 0, size, 600) : box(0, at, 600, size));
      const inner = cell.querySelector<HTMLElement>(".polvo-split");
      if (inner && inner.parentElement?.closest(".polvo-split__cell") === cell)
        place(inner, at, size);
      at += size;
      const border = borders[i];
      if (border) {
        boxes.set(border, row ? box(at, 0, 1, 600) : box(0, at, 600, 1));
        at += 1;
      }
    });
  };
  place(root, 0, length);
}
const boxes = new Map<Element, DOMRect>();
const box = (x: number, y: number, w: number, h: number) =>
  ({ x, y, left: x, top: y, width: w, height: h, right: x + w, bottom: y + h }) as DOMRect;

let layout: (() => void) | null = null;
beforeEach(() => {
  boxes.clear();
  layout = null;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    layout?.();
    return boxes.get(this) ?? box(0, 0, 0, 0);
  });
  // jsdom has no PointerEvent: without one a fired pointer event carries no button and no x.
  if (typeof window.PointerEvent !== "function")
    vi.stubGlobal(
      "PointerEvent",
      class extends MouseEvent {
        pointerId: number;
        constructor(type: string, init: PointerEventInit = {}) {
          super(type, init);
          this.pointerId = init.pointerId ?? 0;
        }
      },
    );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A split that keeps what `onResize` says, as the app's store would. */
function Kept({
  initial,
  onResize,
  ...rest
}: Omit<SplitViewProps, "sizes" | "onResize" | "children"> & {
  initial: number[];
  onResize?: (index: number, share: number) => void;
  children?: ReactNode[];
}) {
  const [sizes, setSizes] = useState(initial);
  return (
    <SplitView
      {...rest}
      sizes={sizes}
      onResize={(i, share) => {
        onResize?.(i, share);
        setSizes((s) => sizesAfterResize(s, i, share));
      }}
    >
      {rest.children ?? sizes.map((_, i) => <p key={i}>Pane {i + 1}</p>)}
    </SplitView>
  );
}

function mount(node: ReactNode, length: number) {
  const out = render(node);
  const root = out.container.querySelector<HTMLElement>(".polvo-split")!;
  layout = () => lay(root, length);
  return { ...out, root };
}

const cells = (root: HTMLElement) =>
  [...root.children].filter((c) => c.classList.contains("polvo-split__cell")) as HTMLElement[];

describe("sizesAfterResize", () => {
  it("moves the border between two children and keeps the others", () => {
    expect(sizesAfterResize([0.5, 0.25, 0.25], 0, 0.6)).toEqual([0.6, 0.15, 0.25]);
    expect(sizesAfterResize([0.5, 0.25, 0.25], 1, 0.1)).toEqual([0.5, 0.1, 0.4]);
  });
  it("reads weights that do not sum to 1 as shares of their sum", () => {
    expect(sizesAfterResize([2, 2], 0, 0.75)).toEqual([0.75, 0.25]);
  });
  it("returns the same array for an index without a border after it, or a share out of range", () => {
    const s = [0.5, 0.5];
    expect(sizesAfterResize(s, 1, 0.3)).toBe(s);
    expect(sizesAfterResize(s, -1, 0.3)).toBe(s);
    expect(sizesAfterResize(s, 0, 0)).toBe(s);
    expect(sizesAfterResize(s, 0, 1)).toBe(s);
    expect(sizesAfterResize(s, 0, Number.NaN)).toBe(s);
    expect(sizesAfterResize(s, 0, 0.5)).toBe(s);
  });
});

describe("SplitView", () => {
  it("draws the children side by side with a separator between each two", () => {
    const { root } = mount(
      <SplitView dir="row" sizes={[0.5, 0.3, 0.2]} onResize={() => undefined} label="Panes">
        <p>One</p>
        <p>Two</p>
        <p>Three</p>
      </SplitView>,
      801,
    );
    expect(screen.getByRole("group", { name: "Panes" })).toBe(root);
    expect(cells(root).map((c) => c.style.flexGrow)).toEqual(["0.5", "0.3", "0.2"]);
    expect(cells(root).map((c) => c.textContent)).toEqual(["One", "Two", "Three"]);
    const borders = screen.getAllByRole("separator");
    expect(borders).toHaveLength(2);
    for (const b of borders) {
      // side by side: the border itself stands upright
      expect(b).toHaveAttribute("aria-orientation", "vertical");
      expect(b).toHaveAttribute("tabindex", "0");
    }
    // where each border sits, in percent of the split
    expect(borders.map((b) => b.getAttribute("aria-valuenow"))).toEqual(["50", "80"]);
    expect(borders[0]).toHaveAccessibleName("Resize Panes, border 1 of 2");
    expect(borders[0]).toHaveAttribute("aria-controls", cells(root)[0]!.id);
  });

  it("stacks a column, and its borders lie flat", () => {
    mount(
      <SplitView dir="col" sizes={[0.6, 0.4]} onResize={() => undefined} label="Right side">
        <p>Top</p>
        <p>Bottom</p>
      </SplitView>,
      601,
    );
    const border = screen.getByRole("separator", { name: "Resize Right side" });
    expect(border).toHaveAttribute("aria-orientation", "horizontal");
    expect(border).toHaveAttribute("aria-valuenow", "60");
  });

  it("one child: no border", () => {
    mount(
      <SplitView dir="row" sizes={[1]} onResize={() => undefined} label="Solo">
        <p>Only</p>
      </SplitView>,
      800,
    );
    expect(screen.queryByRole("separator")).toBeNull();
  });

  it("a weight missing or not positive draws as an even share, never NaN", () => {
    const { root } = mount(
      <SplitView dir="row" sizes={[0.5, Number.NaN, -1]} onResize={() => undefined} label="P">
        <p>A</p>
        <p>B</p>
        <p>C</p>
        <p>D</p>
      </SplitView>,
      803,
    );
    expect(cells(root).map((c) => c.style.flexGrow)).toEqual(["0.5", "0.25", "0.25", "0.25"]);
    expect(screen.getAllByRole("separator").map((b) => b.getAttribute("aria-valuenow"))).toEqual([
      "40",
      "60",
      "80",
    ]);
  });

  describe("pointer", () => {
    it("shows the border where it is dragged and says the new share once, on release", () => {
      const onResize = vi.fn();
      const { root } = mount(
        <Kept dir="row" initial={[0.5, 0.5]} label="P" onResize={onResize} />,
        801,
      );
      const border = screen.getByRole("separator");
      fireEvent.pointerDown(border, { button: 0, clientX: 400, pointerId: 1 });
      fireEvent.pointerMove(border, { clientX: 500, pointerId: 1 });
      fireEvent.pointerMove(border, { clientX: 600, pointerId: 1 });
      // previewed on the cells, not yet said
      expect(onResize).not.toHaveBeenCalled();
      expect(cells(root)[0]!.style.flexGrow).toBe("0.75");
      expect(border).toHaveAttribute("aria-valuenow", "75");
      expect(root).toHaveClass("polvo-split--resizing");
      expect(border).toHaveClass("polvo-split__divider--dragging");
      fireEvent.pointerUp(border, { clientX: 600, pointerId: 1 });
      expect(onResize).toHaveBeenCalledTimes(1);
      expect(onResize).toHaveBeenCalledWith(0, 0.75);
      expect(root).not.toHaveClass("polvo-split--resizing");
      expect(cells(root).map((c) => c.style.flexGrow)).toEqual(["0.75", "0.25"]);
      expect(border).not.toHaveClass("polvo-split__divider--dragging");
    });

    it("a border grabbed a few pixels off its line does not jump to the pointer", () => {
      const onResize = vi.fn();
      mount(<Kept dir="row" initial={[0.5, 0.5]} label="P" onResize={onResize} />, 801);
      const border = screen.getByRole("separator");
      // the band is 9 px wide: held 3 px right of the line, moved 100 px
      fireEvent.pointerDown(border, { button: 0, clientX: 403 });
      fireEvent.pointerMove(border, { clientX: 503 });
      fireEvent.pointerUp(border, { clientX: 503 });
      expect(onResize).toHaveBeenCalledWith(0, 0.625);
    });

    it("stops each side at its smallest size (200 px wide by default)", () => {
      const onResize = vi.fn();
      mount(<Kept dir="row" initial={[0.5, 0.5]} label="P" onResize={onResize} />, 801);
      const border = screen.getByRole("separator");
      fireEvent.pointerDown(border, { button: 0, clientX: 400 });
      fireEvent.pointerMove(border, { clientX: 20 });
      fireEvent.pointerUp(border, { clientX: 20 });
      expect(onResize).toHaveBeenLastCalledWith(0, 0.25);
      fireEvent.pointerDown(border, { button: 0, clientX: 200 });
      fireEvent.pointerMove(border, { clientX: 790 });
      fireEvent.pointerUp(border, { clientX: 790 });
      expect(onResize).toHaveBeenLastCalledWith(0, 0.75);
    });

    it("a column stops at 120 px high by default, and minPx overrides both", () => {
      const onResize = vi.fn();
      mount(<Kept dir="col" initial={[0.5, 0.5]} label="P" onResize={onResize} />, 481);
      const border = screen.getByRole("separator");
      fireEvent.pointerDown(border, { button: 0, clientY: 240 });
      fireEvent.pointerMove(border, { clientY: 0 });
      fireEvent.pointerUp(border, { clientY: 0 });
      expect(onResize).toHaveBeenLastCalledWith(0, 0.25);
    });

    it("honours a minPx it is given", () => {
      const onResize = vi.fn();
      mount(
        <Kept
          dir="row"
          initial={[0.5, 0.5]}
          label="P"
          onResize={onResize}
          minPx={{ row: 240, col: 150 }}
        />,
        801,
      );
      const border = screen.getByRole("separator");
      fireEvent.pointerDown(border, { button: 0, clientX: 400 });
      fireEvent.pointerMove(border, { clientX: 0 });
      fireEvent.pointerUp(border, { clientX: 0 });
      expect(onResize).toHaveBeenLastCalledWith(0, 0.3);
    });

    it("a side holding a split of its own keeps room for all of it", () => {
      const onResize = vi.fn();
      // left | (top over (a | b)): the right side cannot be narrower than a and b side by side
      mount(
        <Kept dir="row" initial={[0.5, 0.5]} label="Outer" onResize={onResize}>
          {[
            <p key="l">Left</p>,
            <SplitView
              key="r"
              dir="col"
              sizes={[0.5, 0.5]}
              onResize={() => undefined}
              label="Right"
            >
              <p>Top</p>
              <SplitView dir="row" sizes={[0.5, 0.5]} onResize={() => undefined} label="Bottom">
                <p>A</p>
                <p>B</p>
              </SplitView>
            </SplitView>,
          ]}
        </Kept>,
        1001,
      );
      const border = screen.getByRole("separator", { name: "Resize Outer" });
      fireEvent.pointerDown(border, { button: 0, clientX: 500 });
      fireEvent.pointerMove(border, { clientX: 1000 });
      fireEvent.pointerUp(border, { clientX: 1000 });
      // 1000 px to share: the right side keeps 200 + 1 + 200 = 401, the left gets 599
      expect(onResize).toHaveBeenLastCalledWith(0, 0.599);
    });

    it("with too little room for both smallest sizes, the border sits where both fall short alike", () => {
      const onResize = vi.fn();
      mount(<Kept dir="row" initial={[0.7, 0.3]} label="P" onResize={onResize} />, 301);
      const border = screen.getByRole("separator");
      // 300 px for two panes that each want 200: both get 150, wherever the border is dragged
      fireEvent.pointerDown(border, { button: 0, clientX: 210 });
      fireEvent.pointerMove(border, { clientX: 290 });
      fireEvent.pointerUp(border, { clientX: 290 });
      expect(onResize).toHaveBeenLastCalledWith(0, 0.5);
      // and the keys cannot move it from there either
      onResize.mockClear();
      for (const key of ["Home", "End", "ArrowLeft", "ArrowRight"])
        fireEvent.keyDown(border, { key });
      expect(onResize).not.toHaveBeenCalled();
    });

    it("Escape cancels a drag while the focus is somewhere else", () => {
      const onResize = vi.fn();
      const { root } = mount(
        <Kept dir="row" initial={[0.5, 0.5]} label="P" onResize={onResize} />,
        801,
      );
      const border = screen.getByRole("separator");
      fireEvent.pointerDown(border, { button: 0, clientX: 400, pointerId: 1 });
      fireEvent.pointerMove(border, { clientX: 700, pointerId: 1 });
      expect(border).not.toHaveFocus();
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(cells(root)[0]!.style.flexGrow).toBe("0.5");
      expect(root).not.toHaveClass("polvo-split--resizing");
      fireEvent.pointerUp(border, { clientX: 700, pointerId: 1 });
      expect(onResize).not.toHaveBeenCalled();
      // and Escape after the drag is the page's again
      expect(fireEvent.keyDown(document.body, { key: "Escape" })).toBe(true);
    });

    it("a second pointer does not take over a drag", () => {
      const onResize = vi.fn();
      mount(<Kept dir="row" initial={[0.4, 0.3, 0.3]} label="P" onResize={onResize} />, 1002);
      const [first, second] = screen.getAllByRole("separator") as [HTMLElement, HTMLElement];
      fireEvent.pointerDown(first, { button: 0, clientX: 400, pointerId: 1 });
      fireEvent.pointerDown(second, { button: 0, clientX: 701, pointerId: 2 });
      fireEvent.pointerMove(second, { clientX: 900, pointerId: 2 });
      fireEvent.pointerMove(first, { clientX: 450, pointerId: 1 });
      fireEvent.pointerUp(second, { clientX: 900, pointerId: 2 });
      expect(onResize).not.toHaveBeenCalled();
      fireEvent.pointerUp(first, { clientX: 450, pointerId: 1 });
      // 700 px between the first two: 450 / 700 × 0.7
      expect(onResize).toHaveBeenCalledTimes(1);
      expect(onResize).toHaveBeenCalledWith(0, 0.45);
    });

    it("a drag ended by unmounting leaves no key listener behind", () => {
      const { unmount } = mount(<Kept dir="row" initial={[0.5, 0.5]} label="P" />, 801);
      const add = vi.spyOn(window, "addEventListener");
      const remove = vi.spyOn(window, "removeEventListener");
      fireEvent.pointerDown(screen.getByRole("separator"), { button: 0, clientX: 400 });
      const added = add.mock.calls.filter((c) => c[0] === "keydown");
      expect(added).toHaveLength(1);
      unmount();
      expect(remove.mock.calls.some((c) => c[0] === "keydown" && c[1] === added[0]![1])).toBe(true);
    });

    it("a press and release that did not move says nothing", () => {
      const onResize = vi.fn();
      mount(<Kept dir="row" initial={[0.5, 0.5]} label="P" onResize={onResize} />, 801);
      const border = screen.getByRole("separator");
      fireEvent.pointerDown(border, { button: 0, clientX: 400 });
      fireEvent.pointerUp(border, { clientX: 400 });
      expect(onResize).not.toHaveBeenCalled();
    });

    it("a right or middle press does not drag", () => {
      const onResize = vi.fn();
      const { root } = mount(
        <Kept dir="row" initial={[0.5, 0.5]} label="P" onResize={onResize} />,
        801,
      );
      const border = screen.getByRole("separator");
      fireEvent.pointerDown(border, { button: 2, clientX: 400 });
      fireEvent.pointerMove(border, { clientX: 600 });
      fireEvent.pointerUp(border, { clientX: 600 });
      expect(onResize).not.toHaveBeenCalled();
      expect(cells(root)[0]!.style.flexGrow).toBe("0.5");
    });

    it("a cancelled drag, or Escape during it, puts the border back and says nothing", () => {
      const onResize = vi.fn();
      const { root } = mount(
        <Kept dir="row" initial={[0.5, 0.5]} label="P" onResize={onResize} />,
        801,
      );
      const border = screen.getByRole("separator");
      fireEvent.pointerDown(border, { button: 0, clientX: 400 });
      fireEvent.pointerMove(border, { clientX: 600 });
      fireEvent.pointerCancel(border, { clientX: 600 });
      expect(cells(root)[0]!.style.flexGrow).toBe("0.5");
      expect(border).toHaveAttribute("aria-valuenow", "50");
      expect(root).not.toHaveClass("polvo-split--resizing");
      fireEvent.pointerDown(border, { button: 0, clientX: 400 });
      fireEvent.pointerMove(border, { clientX: 600 });
      fireEvent.keyDown(border, { key: "Escape" });
      fireEvent.pointerUp(border, { clientX: 600 });
      expect(cells(root)[0]!.style.flexGrow).toBe("0.5");
      expect(onResize).not.toHaveBeenCalled();
    });

    it("when the owner of the sizes does not take the change, the cells go back to their sizes", () => {
      const { root } = mount(
        <SplitView dir="row" sizes={[0.5, 0.5]} onResize={() => undefined} label="P">
          <p>A</p>
          <p>B</p>
        </SplitView>,
        801,
      );
      const border = screen.getByRole("separator");
      fireEvent.pointerDown(border, { button: 0, clientX: 400 });
      fireEvent.pointerMove(border, { clientX: 600 });
      fireEvent.pointerUp(border, { clientX: 600 });
      expect(cells(root).map((c) => c.style.flexGrow)).toEqual(["0.5", "0.5"]);
      expect(border).toHaveAttribute("aria-valuenow", "50");
    });
  });

  describe("keyboard", () => {
    it("once focused, the border's value range is where it can really go", () => {
      mount(<Kept dir="row" initial={[0.5, 0.5]} label="P" />, 801);
      const border = screen.getByRole("separator");
      border.focus();
      expect(border).toHaveAttribute("aria-valuemin", "25");
      expect(border).toHaveAttribute("aria-valuemax", "75");
    });

    it("the range of a later border counts the panes before it", () => {
      mount(<Kept dir="row" initial={[0.4, 0.3, 0.3]} label="P" />, 1002);
      const border = screen.getAllByRole("separator")[1]!;
      border.focus();
      // 600 px between panes 2 and 3, starting at 40 %: 200 px each side at least
      expect(border).toHaveAttribute("aria-valuemin", "60");
      expect(border).toHaveAttribute("aria-valuemax", "80");
    });

    it("arrows across the border step 16 px, with Shift 64 px; Home and End go to the ends", async () => {
      const user = userEvent.setup();
      const onResize = vi.fn();
      mount(<Kept dir="row" initial={[0.5, 0.5]} label="P" onResize={onResize} />, 801);
      const border = screen.getByRole("separator");
      border.focus();
      await user.keyboard("{ArrowRight}");
      expect(onResize).toHaveBeenLastCalledWith(0, 0.52);
      expect(border).toHaveAttribute("aria-valuenow", "52");
      await user.keyboard("{ArrowLeft}{ArrowLeft}");
      expect(onResize).toHaveBeenLastCalledWith(0, 0.48);
      await user.keyboard("{Shift>}{ArrowRight}{/Shift}");
      expect(onResize).toHaveBeenLastCalledWith(0, 0.56);
      await user.keyboard("{Home}");
      expect(onResize).toHaveBeenLastCalledWith(0, 0.25);
      await user.keyboard("{End}");
      expect(onResize).toHaveBeenLastCalledWith(0, 0.75);
      // already at the end: nothing more to say
      onResize.mockClear();
      await user.keyboard("{ArrowRight}");
      expect(onResize).not.toHaveBeenCalled();
      expect(border).toHaveFocus();
    });

    it("a column takes Up and Down, and leaves Left and Right alone", async () => {
      const user = userEvent.setup();
      const onResize = vi.fn();
      mount(<Kept dir="col" initial={[0.5, 0.5]} label="P" onResize={onResize} />, 801);
      const border = screen.getByRole("separator");
      border.focus();
      const left = fireEvent.keyDown(border, { key: "ArrowLeft" });
      expect(left).toBe(true); // not prevented: the page may use it
      expect(onResize).not.toHaveBeenCalled();
      await user.keyboard("{ArrowDown}");
      expect(onResize).toHaveBeenLastCalledWith(0, 0.52);
      await user.keyboard("{ArrowUp}{ArrowUp}");
      expect(onResize).toHaveBeenLastCalledWith(0, 0.48);
    });

    it("the second border of three moves only its own two neighbours", async () => {
      const user = userEvent.setup();
      const onResize = vi.fn();
      const { root } = mount(
        <Kept dir="row" initial={[0.4, 0.3, 0.3]} label="P" onResize={onResize} />,
        1002,
      );
      screen.getAllByRole("separator")[1]!.focus();
      await user.keyboard("{Shift>}{ArrowLeft}{/Shift}");
      // 600 px between them: 300 - 64 = 236 → 236 / 600 × 0.6 = 0.236
      expect(onResize).toHaveBeenLastCalledWith(1, 0.236);
      expect(cells(root).map((c) => Number(c.style.flexGrow))).toEqual([0.4, 0.236, 0.364]);
    });

    it("with no room measured (a hidden split), keys pass through", () => {
      const onResize = vi.fn();
      render(
        <SplitView dir="row" sizes={[0.5, 0.5]} onResize={onResize} label="P">
          <p>A</p>
          <p>B</p>
        </SplitView>,
      );
      const border = screen.getByRole("separator");
      expect(fireEvent.keyDown(border, { key: "ArrowRight" })).toBe(true);
      expect(onResize).not.toHaveBeenCalled();
    });
  });
});
