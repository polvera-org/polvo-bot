import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";

import { DatePicker } from "../src/index.js";

const fmt = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" });
const label = (year: number, month: number, day: number) =>
  fmt.format(new Date(year, month - 1, day));

/** Trigger name = field label + human value ("Date Sun, Mar 15"; year only when not this year). */
const human = (year: number, month: number, day: number) =>
  new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(year === new Date().getFullYear() ? {} : { year: "numeric" }),
  }).format(new Date(year, month - 1, day));
const field = (year: number, month: number, day: number) => `Date ${human(year, month, day)}`;

const isoOf = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

describe("DatePicker", () => {
  it("renders an input-like button, not a native date input", () => {
    render(<DatePicker label="Date" />);
    expect(document.querySelector('input[type="date"]')).toBeNull();
    const trigger = screen.getByRole("button", { name: "Date Select date" });
    expect(trigger).toHaveClass("polvo-datepicker__trigger");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveAttribute("aria-haspopup", "dialog");
  });

  it("opens a labelled grid with the selected day and closes on Escape", async () => {
    const user = userEvent.setup();
    render(<DatePicker label="Date" defaultValue="2026-03-15" />);
    const trigger = screen.getByRole("button", { name: field(2026, 3, 15) });
    await user.click(trigger);
    const grid = screen.getByRole("grid");
    expect(grid).toHaveAttribute("aria-label", "March 2026");
    expect(screen.getByRole("dialog")).toHaveAccessibleName("Date");
    const cell = screen.getByRole("gridcell", { selected: true });
    expect(cell).toHaveClass("polvo-datepicker__cell");
    const day = within(grid).getByRole("button", { name: label(2026, 3, 15) });
    expect(cell).toContainElement(day);
    expect(day).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("grid")).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it("selects a day, reports ISO and closes", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<DatePicker label="Date" defaultValue="2026-03-15" onChange={onChange} />);
    await user.click(screen.getByRole("button", { name: field(2026, 3, 15) }));
    await user.click(screen.getByRole("button", { name: label(2026, 3, 20) }));
    expect(onChange).toHaveBeenCalledWith("2026-03-20");
    expect(screen.queryByRole("grid")).toBeNull();
    expect(screen.getByRole("button", { name: field(2026, 3, 20) })).toBeInTheDocument();
  });

  it("supports keyboard navigation and Enter to select", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<DatePicker label="Date" defaultValue="2026-03-15" onChange={onChange} />);
    await user.click(screen.getByRole("button", { name: field(2026, 3, 15) }));
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("button", { name: label(2026, 3, 16) })).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("button", { name: label(2026, 3, 23) })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledWith("2026-03-23");
  });

  it("pages months and crosses month boundaries with arrow keys", async () => {
    const user = userEvent.setup();
    render(<DatePicker label="Date" defaultValue="2026-03-31" />);
    await user.click(screen.getByRole("button", { name: field(2026, 3, 31) }));
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("grid")).toHaveAttribute("aria-label", "April 2026");
    expect(screen.getByRole("button", { name: label(2026, 4, 1) })).toHaveFocus();
  });

  it("disables days outside min/max", async () => {
    const user = userEvent.setup();
    render(<DatePicker label="Date" defaultValue="2026-03-15" min="2026-03-10" max="2026-03-20" />);
    await user.click(screen.getByRole("button", { name: field(2026, 3, 15) }));
    expect(screen.getByRole("button", { name: label(2026, 3, 9) })).toBeDisabled();
    expect(screen.getByRole("button", { name: label(2026, 3, 10) })).toBeEnabled();
    expect(screen.getByRole("button", { name: label(2026, 3, 21) })).toBeDisabled();
  });

  it("controlled value, hidden input, error and ref forwarding", () => {
    const ref = createRef<HTMLButtonElement>();
    render(
      <DatePicker
        ref={ref}
        label="Date"
        value="2026-03-15"
        name="due"
        error="Required"
        onChange={() => undefined}
      />,
    );
    expect(ref.current).toBeInstanceOf(HTMLButtonElement);
    expect(screen.getByRole("button", { name: field(2026, 3, 15) })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(document.querySelector('input[type="hidden"][name="due"]')).toHaveValue("2026-03-15");
  });

  it("shows the value from defaultValue without a controlled value prop", () => {
    render(<DatePicker label="Date" defaultValue="2026-03-15" />);
    expect(screen.getByRole("button", { name: field(2026, 3, 15) })).toBeInTheDocument();
  });

  it("ties the trigger name to the label (or aria-label) plus the value", () => {
    render(
      <>
        <DatePicker label="Due" />
        <DatePicker aria-label="Starts" defaultValue="2026-03-15" variant="ghost" />
      </>,
    );
    expect(screen.getByRole("button", { name: "Due Select date" })).toBeInTheDocument();
    const ghost = screen.getByRole("button", { name: `Starts ${human(2026, 3, 15)}` });
    expect(ghost).toHaveClass("polvo-datepicker__trigger--ghost");
  });

  it("quick picks: Today commits today's ISO and closes", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<DatePicker label="Date" onChange={onChange} />);
    await user.click(screen.getByRole("button", { name: "Date Select date" }));
    const shortcuts = screen.getByRole("group", { name: "Shortcuts" });
    expect(within(shortcuts).getByRole("button", { name: "Tomorrow" })).toBeInTheDocument();
    expect(within(shortcuts).getByRole("button", { name: "Next week" })).toBeInTheDocument();
    expect(within(shortcuts).queryByRole("button", { name: "Clear" })).toBeNull();
    await user.click(within(shortcuts).getByRole("button", { name: "Today" }));
    expect(onChange).toHaveBeenCalledWith(isoOf(new Date()));
    expect(screen.queryByRole("grid")).toBeNull();
  });

  it("quick picks: Clear emits an empty string; hidden when clearable is false", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(<DatePicker label="Date" value="2026-03-15" onChange={onChange} />);
    await user.click(screen.getByRole("button", { name: field(2026, 3, 15) }));
    await user.click(screen.getByRole("button", { name: "Clear" }));
    expect(onChange).toHaveBeenCalledWith("");

    rerender(
      <DatePicker
        label="Date"
        value="2026-03-15"
        onChange={onChange}
        clearable={false}
        quickPicks={false}
      />,
    );
    await user.click(screen.getByRole("button", { name: field(2026, 3, 15) }));
    expect(screen.queryByRole("group", { name: "Shortcuts" })).toBeNull();
  });
});
