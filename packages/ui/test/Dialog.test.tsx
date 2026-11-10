import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { Dialog } from "../src/index.js";

function Harness({ onClose, ...props }: Partial<React.ComponentProps<typeof Dialog>> = {}) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      <Dialog
        {...props}
        open={open}
        onClose={() => {
          setOpen(false);
          onClose?.();
        }}
        title="Hello"
        description="World"
        footer={
          <>
            <button type="button">Cancel</button>
            <button type="button">Save</button>
          </>
        }
      >
        <button type="button">Body</button>
      </Dialog>
    </div>
  );
}

describe("Dialog", () => {
  it("renders nothing until open", () => {
    render(<Harness />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("portals a labelled modal into document.body", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Open" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAccessibleName("Hello");
    expect(dialog).toHaveAccessibleDescription("World");
    expect(dialog.parentElement?.parentElement).toBe(document.body);
    expect(dialog).toHaveClass("polvo-dialog__panel", "polvo-dialog__panel--md");
  });

  it("closes on Escape and returns focus to the opener", async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<Harness onClose={onClose} />);
    const opener = screen.getByRole("button", { name: "Open" });
    await user.click(opener);
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(opener).toHaveFocus();
  });

  it("closes on overlay click but not on panel click", async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<Harness onClose={onClose} />);
    await user.click(screen.getByRole("button", { name: "Open" }));
    await user.click(screen.getByRole("button", { name: "Body" }));
    expect(onClose).not.toHaveBeenCalled();
    const overlay = document.querySelector(".polvo-dialog__overlay");
    expect(overlay).not.toBeNull();
    fireEvent.click(overlay!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("can disable overlay close", async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<Harness onClose={onClose} closeOnOverlayClick={false} />);
    await user.click(screen.getByRole("button", { name: "Open" }));
    fireEvent.click(document.querySelector(".polvo-dialog__overlay")!);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("traps Tab between first and last focusable", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Open" }));
    const close = screen.getByRole("button", { name: "Close" });
    const save = screen.getByRole("button", { name: "Save" });
    expect(close).toHaveFocus();
    save.focus();
    await user.tab();
    expect(close).toHaveFocus();
    await user.tab({ shift: true });
    expect(save).toHaveFocus();
  });

  it("announces a warning printed in the body, after the description", () => {
    render(
      <Dialog open onClose={() => {}} title="Delete?" description="Read this." describedBy="warn">
        <p id="warn">It cannot be undone.</p>
      </Dialog>,
    );
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAccessibleDescription("Read this. It cannot be undone.");
  });

  it("wears the flame edge only when it cannot be undone", () => {
    const { rerender } = render(<Dialog open onClose={() => {}} title="Delete?" tone="danger" />);
    expect(screen.getByRole("dialog")).toHaveClass("polvo-dialog__panel--danger");
    rerender(<Dialog open onClose={() => {}} title="Archive?" />);
    expect(screen.getByRole("dialog")).not.toHaveClass("polvo-dialog__panel--danger");
  });

  it("forwards ref to the panel", async () => {
    const ref = createRef<HTMLDivElement>();
    const user = userEvent.setup();
    render(<Harness ref={ref} />);
    await user.click(screen.getByRole("button", { name: "Open" }));
    expect(ref.current).toBeInstanceOf(HTMLDivElement);
    expect(ref.current).toHaveClass("polvo-dialog__panel");
  });
});
