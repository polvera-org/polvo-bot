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
const valueIn = (sheet: string, selector: string, prop: string): string | null => {
  const at = sheet.indexOf(`${selector} {`);
  if (at < 0) return null;
  const rule = sheet.slice(at, sheet.indexOf("}", at));
  return new RegExp(`(?:^|[;{\\s])${prop}:\\s*([^;]+);`).exec(rule)?.[1]?.trim() ?? null;
};
const value = (selector: string, prop: string) => valueIn(css, selector, prop);
/** The phone's rules: the stylesheet from its touch media block on. */
const phone = css.slice(css.indexOf("@media (max-width: 767px)"));
const tokens = readFileSync(join(import.meta.dirname, "../src/theme/tokens.css"), "utf8");
/** A length in px from a stylesheet expression (calc/min/max of px), with `--_h` and `100%` given. */
const px = (expr: string, at: { h?: number; pct?: number }): number => {
  const tokens =
    expr
      .replace(/var\(--_h\)/g, `${at.h}px`)
      .replace(/100%/g, `${at.pct}px`)
      .match(/-?\d+(?:\.\d+)?(?:px)?|calc\(|min\(|max\(|[-+*/(),]/g) ?? [];
  let i = 0;
  const next = () => tokens[i++] ?? "";
  // sum := term (("+" | "-") term)*; term := atom (("*" | "/") atom)*
  const sum = (): number => {
    let v = term();
    while (tokens[i] === "+" || tokens[i] === "-") v = next() === "+" ? v + term() : v - term();
    return v;
  };
  const term = (): number => {
    let v = atom();
    while (tokens[i] === "*" || tokens[i] === "/") v = next() === "*" ? v * atom() : v / atom();
    return v;
  };
  const atom = (): number => {
    const t = next();
    if (t.endsWith("px")) return Number(t.slice(0, -2));
    if (t === "min(" || t === "max(") {
      const args = [sum()];
      while (next() === ",") args.push(sum());
      return t === "min(" ? Math.min(...args) : Math.max(...args);
    }
    if (t === "(" || t === "calc(") {
      const v = sum();
      expect(next()).toBe(")");
      return v;
    }
    if (/^\d/.test(t)) return Number(t);
    throw new Error(`Unexpected "${t}" in ${expr}`);
  };
  const v = sum();
  expect(i, expr).toBe(tokens.length);
  return v;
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

  it("sets wrapped rows apart, and leaves the single-row track's gap as it was", () => {
    // Wrapped rows sit 6px apart with 2px between options (a phone widens the rows, below).
    expect(value(".polvo-segmented--wrap", "gap")).toBe("6px 2px");
    // The single-row track keeps its own 2px gap, and only wrapped rows get the wider one.
    expect(value(".polvo-segmented", "gap")).toBe("2px");
  });

  it("on a phone, sets wrapped rows apart by both rows' hit areas and the browser's rounding", () => {
    // The phone's option hit area reaches past its pill by the ::after inset's top. Two rows
    // reach toward each other, and Chromium snaps sub-pixel hit areas: at a 6px gap with rows
    // at .67px offsets a tap 2.2px under a first-row option hit the second row (PR #724).
    const inset = valueIn(phone, ".polvo-segmented__option::after", "inset");
    expect(inset).toMatch(/ 0$/);
    const touchH = Number(/--polvo-control-h-md:\s*(\d+)px;/.exec(tokens)?.[1]);
    expect(valueIn(phone, ".polvo-segmented--md", "--_h")).toBe("var(--polvo-control-h-md)");
    const sizes = {
      touch: touchH,
      compact: px(value(".polvo-segmented--sm", "--_h") ?? "", {}),
    };
    const rowGap = valueIn(phone, ".polvo-segmented--wrap", "row-gap");
    expect(rowGap).not.toBeNull();
    const gaps = Object.fromEntries(
      Object.entries(sizes).map(([size, h]) => {
        const option = px(
          value(".polvo-segmented--wrap .polvo-segmented__option", "min-height") ?? "",
          { h },
        );
        const reach = -px(inset!.replace(/ 0$/, ""), { pct: option });
        const gap = px(rowGap!, { h });
        expect(gap, size).toBeGreaterThanOrEqual(2 * reach + 2);
        return [size, gap];
      }),
    );
    expect(gaps).toEqual({ touch: 8, compact: 24 });
    // Only wrapped rows: the phone leaves the single-row track's own gaps alone.
    expect(valueIn(phone, ".polvo-segmented", "gap")).toBeNull();
    expect(valueIn(phone, ".polvo-segmented", "row-gap")).toBeNull();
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
