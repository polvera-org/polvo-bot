import { readFileSync } from "node:fs";
import { join } from "node:path";

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { SegmentedControl } from "../src/index.js";

/** A rule's value for one property, from the component's stylesheet. */
const css = readFileSync(
  join(import.meta.dirname, "../src/components/SegmentedControl/SegmentedControl.css"),
  "utf8",
);
const value = (selector: string, prop: string): string | null => {
  const at = css.indexOf(`${selector} {`);
  if (at < 0) return null;
  const rule = css.slice(at, css.indexOf("}", at));
  return new RegExp(`(?:^|[;{\\s])${prop}:\\s*([^;]+);`).exec(rule)?.[1]?.trim() ?? null;
};

const options = [
  { value: "open", label: "Open", count: 3 },
  { value: "done", label: "Done", count: 1 },
  { value: "archived", label: "Archived", disabled: true },
];

describe("SegmentedControl", () => {
  it("is a labelled radio group with counts in the names", () => {
    render(<SegmentedControl aria-label="Status" options={options} defaultValue="open" />);
    expect(screen.getByRole("radiogroup", { name: "Status" })).toBeInTheDocument();
    const open = screen.getByRole("radio", { name: "Open 3" });
    expect(open).toHaveAttribute("aria-checked", "true");
    expect(open).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("radio", { name: "Done 1" })).toHaveAttribute("tabindex", "-1");
  });

  it("click and arrow keys select (skipping disabled), wrapping around", async () => {
    const onValueChange = vi.fn();
    const user = userEvent.setup();
    render(
      <SegmentedControl
        aria-label="Status"
        options={options}
        defaultValue="open"
        onValueChange={onValueChange}
      />,
    );
    await user.click(screen.getByRole("radio", { name: "Done 1" }));
    expect(onValueChange).toHaveBeenLastCalledWith("done");
    await user.keyboard("{ArrowRight}");
    expect(onValueChange).toHaveBeenLastCalledWith("open");
    expect(screen.getByRole("radio", { name: "Open 3" })).toHaveFocus();
    await user.keyboard("{End}");
    expect(screen.getByRole("radio", { name: "Done 1" })).toHaveAttribute("aria-checked", "true");
  });

  it("wraps its options when asked, keeping the radio group's keys", async () => {
    const onValueChange = vi.fn();
    render(
      <SegmentedControl
        aria-label="Program"
        wrap
        options={[
          { value: "claude", label: "Claude Code" },
          { value: "cursor", label: "Cursor" },
          { value: "codex", label: "Codex" },
        ]}
        defaultValue="claude"
        onValueChange={onValueChange}
      />,
    );
    const group = screen.getByRole("radiogroup", { name: "Program" });
    expect(group).toHaveClass("polvo-segmented--wrap");
    // Every option is still there, under its own name, and the arrows move through them all.
    expect(screen.getAllByRole("radio")).toHaveLength(3);
    screen.getByRole("radio", { name: "Claude Code" }).focus();
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    expect(onValueChange).toHaveBeenLastCalledWith("codex");
    expect(screen.getByRole("radio", { name: "Codex" })).toHaveFocus();
  });

  it("keeps a phone's wrapped rows apart by a hit area's reach, and other rows as they were", () => {
    // On a phone an option's invisible hit area reaches 3px past its pill (inset: -3px 0), so
    // wrapped rows need 6px between them: nearer, a tap on one option's edge hits the next one.
    expect(value(".polvo-segmented--wrap", "gap")).toBe("6px 2px");
    // The single-row track keeps its own 2px gap, and only wrapped rows get the wider one.
    expect(value(".polvo-segmented", "gap")).toBe("2px");
  });

  it("controlled + icon-only: label becomes the name and tooltip", async () => {
    const onValueChange = vi.fn();
    render(
      <SegmentedControl
        aria-label="View"
        iconOnly
        value="list"
        onValueChange={onValueChange}
        options={[
          { value: "list", label: "List", icon: <svg /> },
          { value: "week", label: "Week", icon: <svg /> },
        ]}
      />,
    );
    const week = screen.getByRole("radio", { name: "Week" });
    expect(week).toHaveAttribute("title", "Week");
    await userEvent.click(week);
    expect(onValueChange).toHaveBeenCalledWith("week");
    // controlled: stays on "list" until the parent updates
    expect(screen.getByRole("radio", { name: "List" })).toHaveAttribute("aria-checked", "true");
  });
});
