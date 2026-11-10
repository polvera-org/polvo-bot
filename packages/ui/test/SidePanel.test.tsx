import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { Select, SidePanel, SidePanelLayout } from "../src/index.js";

function Harness({ onClose }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <SidePanelLayout
      panel={
        open ? (
          <SidePanel
            open
            aria-label="Task details"
            title="Pay electricity bill"
            subtitle="Added by Polvo · Oct 25"
            backLabel="Tasks"
            onClose={() => {
              onClose?.();
              setOpen(false);
            }}
          >
            <Select
              label="Status"
              options={[
                { value: "todo", label: "To do" },
                { value: "doing", label: "In progress" },
              ]}
              defaultValue="todo"
            />
          </SidePanel>
        ) : null
      }
    >
      <button type="button" onClick={() => setOpen(true)}>
        Open row
      </button>
    </SidePanelLayout>
  );
}

describe("SidePanel", () => {
  it("renders nothing when closed", () => {
    const { container } = render(<SidePanel open={false} onClose={() => {}} title="Hidden" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("labelled complementary region; focus moves in, Escape closes and returns focus", async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<Harness onClose={onClose} />);
    const opener = screen.getByRole("button", { name: "Open row" });
    await user.click(opener);
    const panel = screen.getByRole("complementary", { name: "Task details" });
    expect(panel.closest(".polvo-panel-layout")).toHaveAttribute("data-panel-open", "true");
    expect(screen.getByRole("heading", { level: 2, name: "Pay electricity bill" })).toHaveFocus();
    expect(screen.getByText("Added by Polvo · Oct 25")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(opener).toHaveFocus();
  });

  it("Escape inside an open Select closes the Select, not the panel", async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<Harness onClose={onClose} />);
    await user.click(screen.getByRole("button", { name: "Open row" }));
    await user.click(screen.getByRole("combobox", { name: /Status/ }));
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("close and back buttons both close", async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(
      <SidePanel open onClose={onClose} title="Padaria Silva" backLabel="Customers">
        body
      </SidePanel>,
    );
    expect(screen.getByRole("complementary", { name: "Padaria Silva" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("button", { name: "Customers" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
