import { readFileSync } from "node:fs";
import { join } from "node:path";

import { TerminalWindowIcon } from "@phosphor-icons/react/dist/csr/TerminalWindow";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { ToolRow, ToolRows } from "../src/index.js";

const css = readFileSync(
  join(import.meta.dirname, "../src/components/ToolRow/ToolRow.css"),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//g, "");
const rule = (sel: string) => {
  const out: string[] = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g))
    if (m[1]!.trim().replace(/\s+/g, " ") === sel) out.push(m[2]!);
  expect(out, `no rule for ${sel}`).not.toHaveLength(0);
  return out.join("\n");
};

function rows(...children: ReactNode[]) {
  return render(<ToolRows>{children}</ToolRows>);
}

describe("ToolRow", () => {
  it("is a closed button with its words, the state for a screen reader, and its meta", () => {
    rows(
      <ToolRow key="a" icon={TerminalWindowIcon} words="Running the tests" meta="18s">
        <p>The details</p>
      </ToolRow>,
    );
    expect(screen.getByRole("list")).toHaveClass("polvo-tool-rows");
    const head = screen.getByRole("button", { name: /Running the tests\W+Done\./ });
    expect(head).toHaveAttribute("aria-expanded", "false");
    expect(head).not.toHaveAttribute("aria-controls");
    expect(head).toHaveTextContent("18s");
    expect(screen.queryByText("The details")).toBeNull();
    expect(screen.getByRole("listitem")).toHaveAttribute("data-state", "done");
  });

  it("opens and closes with a tap, Enter and Space, pointing at its details", async () => {
    const u = userEvent.setup();
    rows(
      <ToolRow key="a" icon={TerminalWindowIcon} words="Reading date.ts">
        <p>The details</p>
      </ToolRow>,
    );
    const head = screen.getByRole("button");
    fireEvent.click(head);
    expect(head).toHaveAttribute("aria-expanded", "true");
    const more = screen.getByText("The details").parentElement!;
    expect(head).toHaveAttribute("aria-controls", more.id);
    fireEvent.click(head);
    expect(head).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("The details")).toBeNull();

    head.focus();
    await u.keyboard("{Enter}");
    expect(head).toHaveAttribute("aria-expanded", "true");
    await u.keyboard(" ");
    expect(head).toHaveAttribute("aria-expanded", "false");
  });

  it("says each state: dots and live time running, a pill when failed or waiting, the reason without a tap", () => {
    const { container } = rows(
      <ToolRow key="r" icon={TerminalWindowIcon} words="Running the tests" state="running" meta="0:42" />,
      <ToolRow
        key="f"
        icon={TerminalWindowIcon}
        words="Running the lint"
        state="failed"
        meta="19s"
        why="3 tests failed."
      >
        <p>x</p>
      </ToolRow>,
      <ToolRow key="n" icon={TerminalWindowIcon} words="Putting it live" state="needs">
        <p>y</p>
      </ToolRow>,
    );
    const [running, failed, needs] = screen.getAllByRole("listitem");
    expect(running).toHaveAttribute("data-state", "running");
    expect(running!.querySelector(".polvo-typing")).not.toBeNull();
    expect(running).toHaveTextContent("0:42");
    expect(within(running!).getByRole("button", { name: /Running the tests\W+Running\./ })).toBeInTheDocument();

    expect(within(failed!).getByRole("button")).toHaveAccessibleName(/Running the lint.*Didn't work/);
    expect(failed!.querySelector(".polvo-status--failed.polvo-status--xs")).not.toBeNull();
    expect(failed).not.toHaveTextContent("19s");
    expect(within(failed!).getByText("3 tests failed.")).toHaveClass("polvo-tool-row__why");

    expect(needs!.querySelector(".polvo-status--needs")).toHaveTextContent("Needs your OK");
    expect(container.querySelectorAll(".polvo-sr-only")).toHaveLength(1);
  });

  it("with nothing to open is a still line, not a dimmed button", () => {
    rows(<ToolRow key="a" icon={TerminalWindowIcon} words="Planning the steps" />);
    const head = screen.getByRole("button");
    expect(head).toBeDisabled();
    expect(head).not.toHaveAttribute("aria-expanded");
    expect(rule(".polvo-tool-row__head.polvo-button:disabled")).toMatch(/opacity:\s*1/);
  });

  it("can be held open from outside", () => {
    const seen: boolean[] = [];
    const { rerender } = render(
      <ToolRows>
        <ToolRow icon={TerminalWindowIcon} words="A" open={false} onOpenChange={(o) => seen.push(o)}>
          <p>inside</p>
        </ToolRow>
      </ToolRows>,
    );
    fireEvent.click(screen.getByRole("button"));
    expect(seen).toEqual([true]);
    expect(screen.queryByText("inside")).toBeNull();
    rerender(
      <ToolRows>
        <ToolRow icon={TerminalWindowIcon} words="A" open>
          <p>inside</p>
        </ToolRow>
      </ToolRows>,
    );
    expect(screen.getByText("inside")).toBeInTheDocument();
  });

  it("never widens its column: a long line is cut closed and wraps open", () => {
    expect(rule(".polvo-tool-rows")).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\)/);
    expect(rule(".polvo-tool-row")).toMatch(/min-width:\s*0/);
    expect(rule(".polvo-tool-row__head.polvo-button")).toMatch(/min-width:\s*0/);
    const closed = rule(".polvo-tool-row__words");
    expect(closed).toMatch(/min-width:\s*0/);
    expect(closed).toMatch(/text-overflow:\s*ellipsis/);
    expect(closed).toMatch(/white-space:\s*nowrap/);
    const open = rule('.polvo-tool-row__head[aria-expanded="true"] .polvo-tool-row__words');
    expect(open).toMatch(/overflow-wrap:\s*anywhere/);
    expect(rule(".polvo-tool-row__more")).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\)/);
  });

  it("keeps hover an overlay over the open fill, and a 44px target on touch", () => {
    expect(rule('.polvo-tool-row__head[aria-expanded="true"]')).toMatch(/--_bg:\s*var\(--polvo-surface-2\)/);
    expect(rule(".polvo-tool-row__head:hover:not(:disabled)")).toMatch(/background-image/);
    expect(rule(".polvo-tool-row__head.polvo-button")).toMatch(/--_bg-hover:\s*var\(--_bg\)/);
    expect(css).toMatch(/@media \(pointer: coarse\)\s*\{\s*\.polvo-tool-row__head\.polvo-button\s*\{\s*min-height:\s*44px/);
  });
});
