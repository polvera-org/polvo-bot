import { readFileSync } from "node:fs";
import { join } from "node:path";

import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ContextMenu, MenuItem, MenuSeparator } from "../src/index.js";

const PANEL = { width: 180, height: 120 };

beforeEach(() => {
  vi.spyOn(window, "innerWidth", "get").mockReturnValue(1000);
  vi.spyOn(window, "innerHeight", "get").mockReturnValue(700);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const menu = this.getAttribute("role") === "menu";
    const w = menu ? PANEL.width : 0;
    const h = menu ? PANEL.height : 0;
    return { top: 0, left: 0, right: w, bottom: h, width: w, height: h, x: 0, y: 0 } as DOMRect;
  });
});
afterEach(() => vi.restoreAllMocks());

function Harness({
  point = { x: 300, y: 200 },
  onClose = () => {},
  onSplit = () => {},
}: {
  point?: { x: number; y: number };
  onClose?: () => void;
  onSplit?: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Tab
      </button>
      <ContextMenu
        open={open}
        point={point}
        aria-label="Tab menu"
        onClose={() => {
          setOpen(false);
          onClose();
        }}
      >
        <MenuItem shortcut="Alt+W">Close tab</MenuItem>
        <MenuItem disabled>Close other tabs</MenuItem>
        <MenuSeparator />
        <MenuItem shortcut="Alt+\" onSelect={onSplit}>
          Split right
        </MenuItem>
      </ContextMenu>
    </>
  );
}

const menu = () => screen.getByRole("menu", { name: "Tab menu" });

describe("ContextMenu", () => {
  it("renders nothing while closed", () => {
    render(
      <ContextMenu open={false} point={{ x: 1, y: 1 }} onClose={() => {}} aria-label="Tab menu">
        <MenuItem>One</MenuItem>
      </ContextMenu>,
    );
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("opens a labelled menu at the point and focuses its first item", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Tab" }));
    const panel = menu();
    expect(panel.style.position).toBe("fixed");
    expect(panel.style.left).toBe("300px");
    // a gap below the pointer, so the pointer does not sit on the first item
    expect(panel.style.top).toBe("204px");
    expect(screen.getByRole("menuitem", { name: /Close tab/ })).toHaveFocus();
  });

  it("is kept inside the window: flips above at the bottom, shifts left at the right edge", async () => {
    const user = userEvent.setup();
    render(<Harness point={{ x: 990, y: 690 }} />);
    await user.click(screen.getByRole("button", { name: "Tab" }));
    const panel = menu();
    const left = Number.parseFloat(panel.style.left);
    const top = Number.parseFloat(panel.style.top);
    expect(left + PANEL.width).toBeLessThanOrEqual(1000);
    expect(top + PANEL.height).toBeLessThanOrEqual(700);
    expect(left).toBeGreaterThanOrEqual(0);
    expect(top).toBeGreaterThanOrEqual(0);
    // the pointer is at the menu's edge, not under it
    expect(top + PANEL.height).toBeLessThanOrEqual(690);
  });

  it("a point at the top-left corner stays on screen", async () => {
    const user = userEvent.setup();
    render(<Harness point={{ x: -50, y: -20 }} />);
    await user.click(screen.getByRole("button", { name: "Tab" }));
    expect(Number.parseFloat(menu().style.left)).toBeGreaterThanOrEqual(0);
    expect(Number.parseFloat(menu().style.top)).toBeGreaterThanOrEqual(0);
  });

  it("arrows skip disabled items and wrap; Home and End go to the ends", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Tab" }));
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: /Split right/ })).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: /Close tab/ })).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(screen.getByRole("menuitem", { name: /Split right/ })).toHaveFocus();
    await user.keyboard("{Home}");
    expect(screen.getByRole("menuitem", { name: /Close tab/ })).toHaveFocus();
    await user.keyboard("{End}");
    expect(screen.getByRole("menuitem", { name: /Split right/ })).toHaveFocus();
  });

  it("the panel is not hidden when focus is moved into it (a hidden element cannot take focus)", async () => {
    const user = userEvent.setup();
    const hiddenAtFocus: string[] = [];
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "focus")!.value as (
      this: HTMLElement,
    ) => void;
    const hiddenFrom = (node: HTMLElement | null) => {
      for (let el = node; el; el = el.parentElement) {
        const cs = getComputedStyle(el);
        hiddenAtFocus.push(cs.visibility === "hidden" || cs.display === "none" ? "hidden" : "ok");
      }
    };
    vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement) {
      const role = this.getAttribute("role");
      if (role === "menuitem" || role === "menu") hiddenFrom(this);
      original.call(this);
    });
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Tab" }));
    expect(hiddenAtFocus.length).toBeGreaterThan(0);
    expect(hiddenAtFocus).not.toContain("hidden");
    expect(screen.getByRole("menuitem", { name: /Close tab/ })).toHaveFocus();
  });

  it("closes on a wheel or touch move outside, not on a scroll the page does itself", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    await user.click(screen.getByRole("button", { name: "Tab" }));
    fireEvent.scroll(document.body);
    fireEvent.scroll(window);
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.wheel(menu());
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.wheel(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("Escape closes and focus returns to where it was", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    const trigger = screen.getByRole("button", { name: "Tab" });
    await user.click(trigger);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(trigger).toHaveFocus();
  });

  it("Enter activates: the menu closes, focus is back, then onSelect runs", async () => {
    const user = userEvent.setup();
    let focusedAtSelect: Element | null = null;
    const onSplit = vi.fn(() => {
      focusedAtSelect = document.activeElement;
    });
    render(<Harness onSplit={onSplit} />);
    const trigger = screen.getByRole("button", { name: "Tab" });
    await user.click(trigger);
    await user.keyboard("{ArrowDown}{Enter}");
    expect(onSplit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(focusedAtSelect).toBe(trigger);
  });

  it("a press outside closes it without taking focus back", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <>
        <input aria-label="Elsewhere" />
        <Harness onClose={onClose} />
      </>,
    );
    await user.click(screen.getByRole("button", { name: "Tab" }));
    await user.click(screen.getByRole("textbox", { name: "Elsewhere" }));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("textbox", { name: "Elsewhere" })).toHaveFocus();
  });

  it("Tab closes it", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Tab" }));
    await user.keyboard("{Tab}");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("moves to a new point when the point changes while open", async () => {
    const user = userEvent.setup();
    function Moving() {
      const [p, setP] = useState({ x: 100, y: 100 });
      return (
        <>
          <button type="button" onClick={() => setP({ x: 400, y: 300 })}>
            Move
          </button>
          <ContextMenu open point={p} onClose={() => {}} aria-label="Tab menu">
            <MenuItem>One</MenuItem>
          </ContextMenu>
        </>
      );
    }
    render(<Moving />);
    expect(menu().style.left).toBe("100px");
    await user.click(screen.getByRole("button", { name: "Move" }));
    expect(menu().style.left).toBe("400px");
    expect(menu().style.top).toBe("304px");
  });

  it("uses tokens only", () => {
    const css = readFileSync(
      join(import.meta.dirname, "../src/components/ContextMenu/ContextMenu.css"),
      "utf8",
    );
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });
});

describe("MenuItem shortcut", () => {
  it("shows the shortcut at the end, outside the accessible label, and names it for assistive tech", () => {
    render(
      <ContextMenu open point={{ x: 0, y: 0 }} onClose={() => {}} aria-label="Tab menu">
        <MenuItem shortcut="Alt+W">Close tab</MenuItem>
        <MenuItem>Plain</MenuItem>
      </ContextMenu>,
    );
    const item = screen.getByRole("menuitem", { name: /Close tab/ });
    expect(item).toHaveAttribute("aria-keyshortcuts", "Alt+W");
    const kbd = item.querySelector(".polvo-menu__shortcut");
    expect(kbd).toHaveTextContent("Alt+W");
    expect(item.lastElementChild).toBe(kbd);
    expect(
      screen.getByRole("menuitem", { name: "Plain" }).querySelector(".polvo-menu__shortcut"),
    ).toBeNull();
  });
});
