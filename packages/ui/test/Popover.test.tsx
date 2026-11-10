import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { Popover, type PopoverProps } from "../src/index.js";

function Trigger({ label }: { label: string }) {
  return ({ ref, ...props }: Parameters<PopoverProps["trigger"]>[0]) => (
    <button ref={ref} {...props}>
      {label}
    </button>
  );
}

describe("Popover", () => {
  it("starts closed with trigger aria wired", () => {
    render(
      <Popover trigger={Trigger({ label: "Open" })}>
        <span>Panel</span>
      </Popover>,
    );
    const trigger = screen.getByRole("button", { name: "Open" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveAttribute("aria-haspopup", "dialog");
    expect(trigger.getAttribute("aria-controls")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens into document.body and closes on Escape returning focus", async () => {
    const user = userEvent.setup();
    render(
      <Popover trigger={Trigger({ label: "Open" })}>
        <button type="button">Inside</button>
      </Popover>,
    );
    const trigger = screen.getByRole("button", { name: "Open" });
    await user.click(trigger);
    const panel = screen.getByRole("dialog");
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(panel.parentElement).toBe(document.body);
    expect(screen.getByRole("button", { name: "Inside" })).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it("closes on outside click without returning focus", async () => {
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    render(
      <Popover onOpenChange={onOpenChange} trigger={Trigger({ label: "Open" })}>
        <span>Panel</span>
      </Popover>,
    );
    await user.click(screen.getByRole("button", { name: "Open" }));
    await user.click(document.body);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  it("forwards ref to the panel and merges className", async () => {
    const ref = createRef<HTMLDivElement>();
    const user = userEvent.setup();
    render(
      <Popover ref={ref} className="mine" trigger={Trigger({ label: "Open" })}>
        <span>Panel</span>
      </Popover>,
    );
    await user.click(screen.getByRole("button", { name: "Open" }));
    expect(ref.current).toBeInstanceOf(HTMLDivElement);
    expect(ref.current).toHaveClass("polvo-popover", "mine");
  });

  it("supports controlled open and the close render prop", async () => {
    function Controlled() {
      const [open, setOpen] = useState(false);
      return (
        <Popover
          open={open}
          onOpenChange={setOpen}
          trigger={({ ref, ...props }) => (
            <button ref={ref} {...props}>
              Open
            </button>
          )}
        >
          {({ close }) => (
            <button type="button" onClick={close}>
              Close
            </button>
          )}
        </Popover>
      );
    }
    const user = userEvent.setup();
    render(<Controlled />);
    await user.click(screen.getByRole("button", { name: "Open" }));
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("honours the role prop for haspopup", async () => {
    const user = userEvent.setup();
    render(
      <Popover role="menu" trigger={Trigger({ label: "Open" })}>
        <span>Panel</span>
      </Popover>,
    );
    const trigger = screen.getByRole("button", { name: "Open" });
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    await user.click(trigger);
    expect(screen.getByRole("menu")).toBeInTheDocument();
  });

  it("can skip initial focus when the consumer manages it", async () => {
    const user = userEvent.setup();
    render(
      <Popover initialFocus={false} trigger={Trigger({ label: "Open" })}>
        <button type="button">Inside</button>
      </Popover>,
    );
    const trigger = screen.getByRole("button", { name: "Open" });
    await user.click(trigger);
    expect(trigger).toHaveFocus();
  });
});
