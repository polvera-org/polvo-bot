import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { Sheet } from "../src/index.js";

function Harness({ onClose = () => {} }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      <Sheet
        open={open}
        onClose={() => {
          onClose();
          setOpen(false);
        }}
        title="Rename space"
        description="Shown in the switcher."
        footer={<button type="button">Save</button>}
      >
        <input aria-label="Name" />
      </Sheet>
    </>
  );
}

describe("Sheet", () => {
  it("renders nothing while closed", () => {
    render(<Sheet open={false} onClose={() => {}} title="Hidden" />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("is a named, described modal dialog", async () => {
    render(<Harness />);
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    const dialog = screen.getByRole("dialog", { name: "Rename space" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAccessibleDescription("Shown in the switcher.");
  });

  it("moves focus in, traps Tab, and gives focus back on close", async () => {
    render(<Harness />);
    const opener = screen.getByRole("button", { name: "Open" });
    await userEvent.click(opener);
    const close = screen.getByRole("button", { name: "Close" });
    expect(close).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByLabelText("Name")).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole("button", { name: "Save" })).toHaveFocus();
    await userEvent.tab();
    expect(close).toHaveFocus();
    await userEvent.tab({ shift: true });
    expect(screen.getByRole("button", { name: "Save" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(opener).toHaveFocus();
  });

  it("closes from the close button and the backdrop, unless told not to", async () => {
    const onClose = vi.fn();
    const { rerender } = render(<Sheet open onClose={onClose} title="Pick one" />);
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    await userEvent.click(document.querySelector(".polvo-sheet__backdrop")!);
    expect(onClose).toHaveBeenCalledTimes(2);
    rerender(<Sheet open onClose={onClose} title="Pick one" closeOnOverlayClick={false} />);
    await userEvent.click(document.querySelector(".polvo-sheet__backdrop")!);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("hideTitle keeps the name for screen readers; initialFocusRef wins", () => {
    const ref = { current: null as HTMLInputElement | null };
    function Search() {
      return (
        <Sheet open onClose={() => {}} title="Jump to" hideTitle initialFocusRef={ref} size="lg">
          <input ref={ref} aria-label="Search" />
        </Sheet>
      );
    }
    render(<Search />);
    expect(screen.getByRole("dialog", { name: "Jump to" })).toHaveClass("polvo-sheet__panel--lg");
    expect(screen.getByText("Jump to")).toHaveClass("polvo-sr-only");
    expect(screen.getByLabelText("Search")).toHaveFocus();
  });
});
