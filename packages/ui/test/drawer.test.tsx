import { createEvent, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { Drawer, Sheet } from "../src/index.js";

function Harness({ onClose = () => {} }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  const [sheet, setSheet] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      <main>page</main>
      <Drawer
        open={open}
        onClose={() => {
          onClose();
          setOpen(false);
        }}
        label="Navigation"
        id="nav"
      >
        <a href="/one">One</a>
        <button type="button">Two</button>
        <button type="button" onClick={() => setSheet(true)}>
          Sheet
        </button>
      </Drawer>
      <Sheet open={sheet} onClose={() => setSheet(false)} title="Inner">
        <input aria-label="Field" />
      </Sheet>
    </>
  );
}

function pointer(el: Element, type: string, x: number, y: number, timeStamp: number) {
  const event = createEvent(type, el, { bubbles: true });
  Object.defineProperties(event, {
    clientX: { value: x },
    clientY: { value: y },
    pointerId: { value: 1 },
    pointerType: { value: "touch" },
    timeStamp: { value: timeStamp },
  });
  fireEvent(el, event);
}

describe("Drawer", () => {
  it("renders nothing while closed", () => {
    render(<Drawer open={false} onClose={() => {}} label="Navigation" />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("is a named modal dialog", async () => {
    render(<Harness />);
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    const dialog = screen.getByRole("dialog", { name: "Navigation" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAttribute("id", "nav");
  });

  it("focuses the first focusable, or initialFocusRef", async () => {
    render(<Harness />);
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(screen.getByRole("link", { name: "One" })).toHaveFocus();

    function Ref() {
      const ref = useRef<HTMLButtonElement>(null);
      return (
        <Drawer open onClose={() => {}} label="Other" initialFocusRef={ref}>
          <a href="/x">X</a>
          <button type="button" ref={ref}>
            Pick
          </button>
        </Drawer>
      );
    }
    render(<Ref />);
    expect(screen.getByRole("button", { name: "Pick" })).toHaveFocus();
  });

  it("wraps Tab both ways", async () => {
    const u = userEvent.setup();
    render(<Harness />);
    await u.click(screen.getByRole("button", { name: "Open" }));
    await u.tab({ shift: true });
    expect(screen.getByRole("button", { name: "Sheet" })).toHaveFocus();
    await u.tab();
    expect(screen.getByRole("link", { name: "One" })).toHaveFocus();
  });

  it("closes on Escape with focus inside, and returns focus", async () => {
    const onClose = vi.fn();
    const u = userEvent.setup();
    render(<Harness onClose={onClose} />);
    await u.click(screen.getByRole("button", { name: "Open" }));
    await u.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Open" })).toHaveFocus();
  });

  it("ignores Escape when focus is in a portaled sheet above it", async () => {
    const onClose = vi.fn();
    const u = userEvent.setup();
    render(<Harness onClose={onClose} />);
    await u.click(screen.getByRole("button", { name: "Open" }));
    await u.click(screen.getByRole("button", { name: "Sheet" }));
    expect(screen.getByRole("dialog", { name: "Inner" })).toContainElement(
      document.activeElement as HTMLElement,
    );
    await u.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "Inner" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Navigation" })).toBeInTheDocument();
  });

  it("closes on a scrim click", async () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    const scrim = document.querySelector(".polvo-drawer__scrim");
    expect(scrim).not.toBeNull();
    await userEvent.click(scrim as Element);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes on a swipe toward the start edge, not on a vertical drag", async () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    const panel = screen.getByRole("dialog");
    pointer(panel, "pointerdown", 200, 300, 0);
    pointer(panel, "pointermove", 190, 420, 50);
    expect(onClose).not.toHaveBeenCalled();
    pointer(panel, "pointerup", 190, 420, 60);
    pointer(panel, "pointerdown", 200, 300, 100);
    pointer(panel, "pointermove", 120, 305, 900);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes on a short fast swipe", async () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    const panel = screen.getByRole("dialog");
    pointer(panel, "pointerdown", 200, 300, 0);
    pointer(panel, "pointermove", 170, 300, 30);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("sets inert on the rest of the page while open and clears it after", async () => {
    render(<Harness />);
    const main = screen.getByText("page");
    const root = main.closest("body > div") as HTMLElement;
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(root).toHaveAttribute("inert");
    expect(document.querySelector(".polvo-drawer")).not.toHaveAttribute("inert");
    await userEvent.keyboard("{Escape}");
    expect(root).not.toHaveAttribute("inert");
  });

  describe("side end", () => {
    const open = async (onClose = vi.fn()) => {
      render(
        <Drawer open onClose={onClose} label="Files" side="end">
          <button type="button">Inside</button>
        </Drawer>,
      );
      return screen.getByRole("dialog", { name: "Files" });
    };

    it("marks the panel as end-anchored; the default has no marker", async () => {
      const panel = await open();
      expect(panel).toHaveClass("polvo-drawer__panel--end");
      render(<Drawer open onClose={() => {}} label="Start" />);
      expect(screen.getByRole("dialog", { name: "Start" })).not.toHaveClass(
        "polvo-drawer__panel--end",
      );
    });

    it("closes on a swipe toward the end edge, not toward the start edge", async () => {
      const onClose = vi.fn();
      const panel = await open(onClose);
      pointer(panel, "pointerdown", 200, 300, 0);
      pointer(panel, "pointermove", 100, 305, 900);
      expect(onClose).not.toHaveBeenCalled();
      pointer(panel, "pointerup", 100, 305, 910);
      pointer(panel, "pointerdown", 200, 300, 1000);
      pointer(panel, "pointermove", 280, 305, 1900);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("ignores a vertical drag and closes on a short fast swipe", async () => {
      const onClose = vi.fn();
      const panel = await open(onClose);
      pointer(panel, "pointerdown", 200, 300, 0);
      pointer(panel, "pointermove", 210, 420, 50);
      expect(onClose).not.toHaveBeenCalled();
      pointer(panel, "pointerup", 210, 420, 60);
      pointer(panel, "pointerdown", 200, 300, 100);
      pointer(panel, "pointermove", 230, 300, 130);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("reads the end edge from the panel's direction: right to left closes on dx < 0", async () => {
      const onClose = vi.fn();
      const panel = await open(onClose);
      panel.style.direction = "rtl";
      pointer(panel, "pointerdown", 200, 300, 0);
      pointer(panel, "pointermove", 280, 305, 900);
      expect(onClose).not.toHaveBeenCalled();
      pointer(panel, "pointerup", 280, 305, 910);
      pointer(panel, "pointerdown", 200, 300, 1000);
      pointer(panel, "pointermove", 100, 305, 1900);
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });
});
