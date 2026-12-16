import { readFileSync } from "node:fs";
import { join } from "node:path";

import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { useState } from "react";

import { CountBadge, WindowTab, WindowTabs } from "../src/index.js";

interface Item {
  id: string;
  name: string;
}

const ITEMS: Item[] = [
  { id: "a", name: "Polvo" },
  { id: "b", name: "Zine Editor" },
  { id: "c", name: "Pulse" },
];

function Strip({
  selected,
  onSelect = () => {},
  onClose,
  items = ITEMS,
}: {
  selected?: string;
  onSelect?: (id: string) => void;
  onClose?: (id: string) => void;
  items?: Item[];
}) {
  return (
    <WindowTabs aria-label="Open chats">
      {items.map((t, i) => (
        <WindowTab
          key={t.id}
          selected={t.id === selected}
          tabStop={!selected && i === 0}
          label={t.name}
          detail={t.id === "b" ? "Cover ideas" : undefined}
          accessibleName={t.name}
          controls="stage"
          onSelect={() => onSelect(t.id)}
          onClose={onClose ? () => onClose(t.id) : undefined}
        />
      ))}
    </WindowTabs>
  );
}

const tab = (name: string) => screen.getByRole("tab", { name });

describe("WindowTabs", () => {
  it("is a tablist of tabs with aria-selected, aria-controls and one tab stop", () => {
    render(<Strip selected="b" />);
    const list = screen.getByRole("tablist", { name: "Open chats" });
    expect(list).toHaveClass("polvo-window-tabs");
    expect(list).toHaveAttribute("aria-orientation", "horizontal");
    expect(within(list).getAllByRole("tab")).toHaveLength(3);
    expect(tab("Zine Editor")).toHaveAttribute("aria-selected", "true");
    expect(tab("Zine Editor")).toHaveAttribute("aria-controls", "stage");
    expect(tab("Polvo")).toHaveAttribute("aria-selected", "false");
    expect(screen.getAllByRole("tab").filter((t) => t.tabIndex === 0)).toEqual([
      tab("Zine Editor"),
    ]);
    expect(tab("Zine Editor").closest(".polvo-window-tab")).toHaveAttribute("data-selected");
    expect(tab("Zine Editor")).toHaveTextContent("Cover ideas");
  });

  it("with none selected, the tabStop tab is the one stop", () => {
    render(<Strip />);
    expect(screen.getAllByRole("tab").filter((t) => t.tabIndex === 0)).toEqual([tab("Polvo")]);
    expect(
      screen.getAllByRole("tab").every((t) => t.getAttribute("aria-selected") === "false"),
    ).toBe(true);
  });

  it("arrows move focus and wrap, Home and End go to the ends, and none of them select", async () => {
    const u = userEvent.setup();
    const onSelect = vi.fn();
    render(<Strip selected="a" onSelect={onSelect} />);
    tab("Polvo").focus();
    await u.keyboard("{ArrowRight}");
    expect(tab("Zine Editor")).toHaveFocus();
    await u.keyboard("{ArrowRight}{ArrowRight}");
    expect(tab("Polvo")).toHaveFocus();
    await u.keyboard("{ArrowLeft}");
    expect(tab("Pulse")).toHaveFocus();
    await u.keyboard("{Home}");
    expect(tab("Polvo")).toHaveFocus();
    await u.keyboard("{End}");
    expect(tab("Pulse")).toHaveFocus();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("Enter, Space and a click select", async () => {
    const u = userEvent.setup();
    const onSelect = vi.fn();
    render(<Strip selected="a" onSelect={onSelect} />);
    tab("Polvo").focus();
    await u.keyboard("{ArrowRight}{Enter}");
    expect(onSelect).toHaveBeenLastCalledWith("b");
    await u.keyboard("{ArrowRight} ");
    expect(onSelect).toHaveBeenLastCalledWith("c");
    await u.click(tab("Polvo"));
    expect(onSelect).toHaveBeenLastCalledWith("a");
    expect(onSelect).toHaveBeenCalledTimes(3);
  });

  it("Delete closes the focused tab and focus lands on its right neighbour, else its left", async () => {
    const u = userEvent.setup();
    const onClose = vi.fn();
    const { rerender } = render(<Strip selected="a" onClose={onClose} />);
    tab("Zine Editor").focus();
    await u.keyboard("{Delete}");
    expect(onClose).toHaveBeenLastCalledWith("b");
    expect(tab("Pulse")).toHaveFocus();

    rerender(<Strip selected="a" onClose={onClose} items={[ITEMS[0]!, ITEMS[2]!]} />);
    tab("Pulse").focus();
    await u.keyboard("{Delete}");
    expect(onClose).toHaveBeenLastCalledWith("c");
    expect(tab("Polvo")).toHaveFocus();
  });

  it("Delete does nothing on a tab that cannot be closed", async () => {
    const u = userEvent.setup();
    render(<Strip selected="a" />);
    tab("Zine Editor").focus();
    await u.keyboard("{Delete}");
    expect(tab("Zine Editor")).toHaveFocus();
  });

  it("a middle-click closes; a plain click does not", async () => {
    const u = userEvent.setup();
    const onClose = vi.fn();
    render(<Strip selected="a" onClose={onClose} />);
    fireEvent(tab("Pulse"), new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    expect(onClose).toHaveBeenCalledWith("c");
    await u.click(tab("Polvo"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("the cross has its own label, is not a tab stop, and closes", async () => {
    const u = userEvent.setup();
    const onClose = vi.fn();
    const onSelect = vi.fn();
    render(<Strip selected="a" onClose={onClose} onSelect={onSelect} />);
    const cross = screen.getByRole("button", { name: 'Close the tab "Zine Editor"' });
    expect(cross).toHaveAttribute("tabindex", "-1");
    expect(cross).toHaveAttribute("title", "Close tab");
    await u.click(cross);
    expect(onClose).toHaveBeenCalledWith("b");
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("has no cross without onClose", () => {
    render(<Strip selected="a" />);
    expect(screen.queryByRole("button", { name: /^Close the tab/ })).toBeNull();
  });

  it("a custom close label and title", () => {
    render(
      <WindowTabs aria-label="Open chats">
        <WindowTab
          label="Pulse"
          accessibleName="Pulse, working"
          closeLabel='Close the tab "Pulse"'
          closeTitle="Close tab (Alt+W)"
          onSelect={() => {}}
          onClose={() => {}}
        />
      </WindowTabs>,
    );
    expect(screen.getByRole("button", { name: 'Close the tab "Pulse"' })).toHaveAttribute(
      "title",
      "Close tab (Alt+W)",
    );
  });

  it("the mark and the cross share one trailing spot, and touch shows the cross after the mark", () => {
    const css = readFileSync(
      join(import.meta.dirname, "../src/components/WindowTabs/WindowTabs.css"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//g, "");
    // The body of the block that opens at `start`, matching braces.
    const block = (source: string, start: number) => {
      const open = source.indexOf("{", start);
      let depth = 0;
      for (let i = open; i < source.length; i++) {
        if (source[i] === "{") depth++;
        else if (source[i] === "}" && --depth === 0) return source.slice(open + 1, i);
      }
      return "";
    };
    const decls = (source: string, sel: string) => {
      const out = new Map<string, string>();
      for (const m of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (m[1]!.trim().replace(/\s+/g, " ") !== sel) continue;
        for (const d of m[2]!.split(";")) {
          const i = d.indexOf(":");
          if (i > 0) out.set(d.slice(0, i).trim(), d.slice(i + 1).trim());
        }
      }
      return out;
    };
    const touchAt = css.indexOf("@media (hover: none)");
    expect(touchAt).toBeGreaterThan(-1);
    const touch = block(css, touchAt);
    const touchEnd = css.indexOf("{", touchAt) + touch.length + 2;
    const base = css.slice(0, touchAt) + css.slice(touchEnd);

    // At rest, no mark: the padding is one 24px spot plus its margins, room for the cross.
    const tabBox = decls(base, ".polvo-window-tab[data-closable] .polvo-window-tab__tab");
    expect(tabBox.get("position")).toBe("relative");
    expect(tabBox.get("padding-right")).toBe("calc(24px + var(--polvo-space-2) * 2)");
    expect(decls(base, ".polvo-window-tab[data-closable]").get("min-width")).toBe("120px");
    // With a mark: the mark is the spot, in flow, so a mark wider than 24px pushes the label.
    const withMark = decls(
      base,
      ".polvo-window-tab[data-closable] .polvo-window-tab__tab:has(> .polvo-window-tab__mark)",
    );
    expect(withMark.get("padding-right")).toBe("var(--polvo-space-2)");
    const mark = decls(base, ".polvo-window-tab[data-closable] .polvo-window-tab__mark");
    expect(mark.get("min-width")).toBe("24px");
    expect(mark.get("justify-content")).toBe("center");
    expect(mark.has("position")).toBe(false);
    expect(mark.has("right")).toBe(false);
    expect(mark.has("width")).toBe(false);
    expect(base).not.toMatch(/__mark[^{]*\{[^}]*position:\s*absolute/);
    // The cross sits at right 0 with a space-2 margin: where the mark ends.
    const cross = decls(base, ".polvo-window-tab__close");
    expect(cross.get("position")).toBe("absolute");
    expect(cross.get("right")).toBe("0");
    expect(cross.get("width")).toBe("24px");
    expect(cross.get("margin")).toBe("0 var(--polvo-space-2) 0 0");
    // Hidden by visibility, so swapping the mark for the cross never resizes the tab.
    expect(base).not.toMatch(/__mark\s*\{[^}]*display:\s*none/);
    expect(base).toMatch(/:hover \.polvo-window-tab__mark\s*\{\s*visibility:\s*hidden/);

    // Touch: the selected tab keeps its mark visible, in flow, ending a space-2 before the
    // 32px cross (which has its own space-2 margin).
    expect(touch).not.toMatch(/__mark\s*\{[^}]*visibility:\s*hidden/);
    const selected = ".polvo-window-tab[data-closable][data-selected]";
    const touchSelected = decls(touch, selected);
    const touchMark = decls(touch, `${selected} .polvo-window-tab__mark`);
    expect(touchMark.get("margin-right")).toBe("calc(32px + var(--polvo-space-2))");
    expect(touchMark.has("right")).toBe(false);
    const touchTab = decls(touch, `${selected} .polvo-window-tab__tab`);
    expect(touchTab.get("padding-right")).toBe("calc(32px + var(--polvo-space-2) * 2)");
    const touchWithMark = decls(
      touch,
      `${selected} .polvo-window-tab__tab:has(> .polvo-window-tab__mark)`,
    );
    expect(touchWithMark.get("padding-right")).toBe("var(--polvo-space-2)");
    expect(touchSelected.get("min-width")).toBe("160px");
    const touchCross = decls(touch, ".polvo-window-tab[data-selected] > .polvo-window-tab__close");
    expect(touchCross.get("width")).toBe("32px");
  });

  it("a mark wider than 24px (a CountBadge 99+) sits in the tab's own row, after the label", () => {
    render(
      <WindowTabs aria-label="Open chats">
        <WindowTab
          selected
          label="Pulse"
          mark={<CountBadge count={120} />}
          accessibleName="Pulse, 120 unread"
          onSelect={() => {}}
          onClose={() => {}}
        />
        <WindowTab label="Polvo" accessibleName="Polvo" onSelect={() => {}} onClose={() => {}} />
      </WindowTabs>,
    );
    const marked = tab("Pulse, 120 unread");
    // A direct child of the tab, so `:has(> .polvo-window-tab__mark)` hands it the spot and it
    // takes part in the flex row: the label shrinks for it instead of being drawn over.
    const mark = marked.querySelector(":scope > .polvo-window-tab__mark");
    expect(mark).not.toBeNull();
    expect(mark).toHaveTextContent("99+");
    expect(marked.lastElementChild).toBe(mark);
    expect(marked.querySelector(":scope > .polvo-window-tab__text")!.nextElementSibling).toBe(mark);
    // A tab without a mark has none, so it keeps the padding that is the cross's spot.
    expect(tab("Polvo").querySelector(":scope > .polvo-window-tab__mark")).toBeNull();
  });

  it("scrolls a tab into view when it becomes selected", () => {
    const spy = vi.fn();
    const original = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
    Object.defineProperty(Element.prototype, "scrollIntoView", { value: spy, configurable: true });
    try {
      const { rerender } = render(<Strip selected="a" />);
      expect(spy).toHaveBeenCalledTimes(1);
      rerender(<Strip selected="c" />);
      expect(spy).toHaveBeenCalledTimes(2);
      expect(spy).toHaveBeenLastCalledWith({ block: "nearest", inline: "nearest" });
    } finally {
      if (original) Object.defineProperty(Element.prototype, "scrollIntoView", original);
      else delete (Element.prototype as Partial<Element>).scrollIntoView;
    }
  });
});

describe("WindowTab: count, rename, context menu", () => {
  const one = (props: Partial<React.ComponentProps<typeof WindowTab>> = {}) =>
    render(
      <WindowTabs aria-label="Open chats">
        <WindowTab
          label="Ayan + tabs.ts"
          accessibleName="Ayan + tabs.ts, group of 3"
          selected
          onSelect={() => {}}
          {...props}
        />
      </WindowTabs>,
    );

  it("renders as before without the new props", () => {
    const { container } = one();
    expect(container.querySelector(".polvo-window-tab__count")).toBeNull();
    expect(container.querySelector(".polvo-window-tab__rename")).toBeNull();
    expect(tab("Ayan + tabs.ts, group of 3").tagName).toBe("BUTTON");
  });

  it("shows the pane count after the label, titled, and out of the accessible name", () => {
    const { container } = one({ count: 3 });
    const chip = container.querySelector(".polvo-window-tab__count")!;
    expect(chip).toHaveTextContent("3");
    expect(chip).toHaveAttribute("title", "3 panes");
    expect(chip.previousElementSibling).toHaveClass("polvo-window-tab__text");
    expect(tab("Ayan + tabs.ts, group of 3")).toBeInTheDocument();
  });

  it("a count of 1 reads '1 pane'; 0 shows nothing", () => {
    const { container, rerender } = one({ count: 1 });
    expect(container.querySelector(".polvo-window-tab__count")).toHaveAttribute("title", "1 pane");
    rerender(
      <WindowTabs aria-label="Open chats">
        <WindowTab label="x" accessibleName="x" onSelect={() => {}} count={0} />
      </WindowTabs>,
    );
    expect(container.querySelector(".polvo-window-tab__count")).toBeNull();
  });

  it("passes onContextMenu through to the tab", () => {
    const onContextMenu = vi.fn();
    one({ onContextMenu });
    fireEvent.contextMenu(tab("Ayan + tabs.ts, group of 3"));
    expect(onContextMenu).toHaveBeenCalledTimes(1);
  });

  describe("editing", () => {
    const input = () => screen.getByRole("textbox", { name: "Group name" });

    it("swaps the label for a focused input with the name selected, and keeps the media", () => {
      one({
        editing: true,
        onRename: () => {},
        media: <i data-testid="glyph" />,
        renameLabel: "Group name",
      });
      expect(input()).toHaveValue("Ayan + tabs.ts");
      expect(input()).toHaveFocus();
      expect((input() as HTMLInputElement).selectionStart).toBe(0);
      expect((input() as HTMLInputElement).selectionEnd).toBe("Ayan + tabs.ts".length);
      expect(screen.getByTestId("glyph")).toBeInTheDocument();
      // an input is never inside the tab button
      expect(input().closest("button")).toBeNull();
      expect(screen.getByRole("tab")).toHaveAttribute("aria-selected", "true");
    });

    it("Enter commits the trimmed name once", async () => {
      const u = userEvent.setup();
      const onRename = vi.fn();
      one({ editing: true, onRename, renameLabel: "Group name" });
      await u.clear(input());
      await u.type(input(), "  Review pair  {Enter}");
      expect(onRename).toHaveBeenCalledTimes(1);
      expect(onRename).toHaveBeenCalledWith("Review pair");
    });

    it("Escape cancels with null, and the blur that follows does not commit", async () => {
      const u = userEvent.setup();
      const onRename = vi.fn();
      const { rerender } = one({ editing: true, onRename, renameLabel: "Group name" });
      await u.type(input(), "zzz{Escape}");
      expect(onRename).toHaveBeenCalledTimes(1);
      expect(onRename).toHaveBeenCalledWith(null);
      rerender(
        <WindowTabs aria-label="Open chats">
          <WindowTab
            label="Ayan + tabs.ts"
            accessibleName="n"
            onSelect={() => {}}
            editing={false}
            onRename={onRename}
          />
        </WindowTabs>,
      );
      expect(onRename).toHaveBeenCalledTimes(1);
    });

    it("blur commits", async () => {
      const u = userEvent.setup();
      const onRename = vi.fn();
      render(
        <>
          <button type="button">Elsewhere</button>
          <WindowTabs aria-label="Open chats">
            <WindowTab
              label="Old"
              accessibleName="Old"
              onSelect={() => {}}
              editing
              onRename={onRename}
              renameLabel="Group name"
            />
          </WindowTabs>
        </>,
      );
      await u.clear(input());
      await u.type(input(), "New");
      await u.click(screen.getByRole("button", { name: "Elsewhere" }));
      expect(onRename).toHaveBeenCalledTimes(1);
      expect(onRename).toHaveBeenCalledWith("New");
    });

    it("a blank name is committed as an empty string; only Escape gives null", async () => {
      const u = userEvent.setup();
      const onRename = vi.fn();
      one({ editing: true, onRename, renameLabel: "Group name" });
      await u.clear(input());
      await u.keyboard("   {Enter}");
      expect(onRename).toHaveBeenCalledTimes(1);
      expect(onRename).toHaveBeenCalledWith("");
    });

    it("Enter and Escape put focus back on the tab; a blur does not", async () => {
      const u = userEvent.setup();
      function Host({ how }: { how: "Enter" | "Escape" | "blur" }) {
        const [editing, setEditing] = useState(true);
        return (
          <>
            <button type="button">Elsewhere</button>
            <WindowTabs aria-label="Open chats">
              <WindowTab
                label="Old"
                accessibleName="Old"
                selected
                onSelect={() => {}}
                editing={editing}
                onRename={() => setEditing(false)}
                renameLabel="Group name"
                data-how={how}
              />
            </WindowTabs>
          </>
        );
      }
      for (const how of ["Enter", "Escape"] as const) {
        const { unmount } = render(<Host how={how} />);
        await u.keyboard(`{${how}}`);
        expect(screen.queryByRole("textbox")).toBeNull();
        expect(screen.getByRole("tab", { name: "Old" })).toHaveFocus();
        unmount();
      }
      render(<Host how="blur" />);
      const elsewhere = screen.getAllByRole("button", { name: "Elsewhere" }).at(-1)!;
      await u.click(elsewhere);
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(elsewhere).toHaveFocus();
    });

    it("keeps the tab button (ref, rest, role) while editing, with the input outside it", () => {
      const ref = { current: null as HTMLButtonElement | null };
      one({
        editing: true,
        onRename: () => {},
        renameLabel: "Group name",
        ref,
        "data-x": "1",
      } as never);
      const t = screen.getByRole("tab");
      expect(ref.current).toBe(t);
      expect(t).toHaveAttribute("data-x", "1");
      expect(t.contains(input())).toBe(false);
      expect(t).not.toHaveTextContent("Ayan");
    });

    it("if the app ignores onRename and keeps editing, the next Enter and Escape still count", async () => {
      const u = userEvent.setup();
      const onRename = vi.fn();
      one({ editing: true, onRename, renameLabel: "Group name" });
      await u.keyboard("{Enter}");
      await u.keyboard("{Enter}");
      expect(onRename).toHaveBeenCalledTimes(2);
      await u.keyboard("{Escape}");
      expect(onRename).toHaveBeenCalledTimes(3);
      expect(onRename).toHaveBeenLastCalledWith(null);
    });

    it("limits the length (40 by default)", () => {
      one({ editing: true, onRename: () => {}, renameLabel: "Group name" });
      expect(input()).toHaveAttribute("maxlength", "40");
    });

    it("typing keys do not move the strip's focus, select, or close the tab", async () => {
      const u = userEvent.setup();
      const onSelect = vi.fn();
      const onClose = vi.fn();
      render(
        <WindowTabs aria-label="Open chats">
          <WindowTab
            label="A"
            accessibleName="A"
            onSelect={onSelect}
            onClose={onClose}
            editing
            onRename={() => {}}
            renameLabel="Group name"
          />
          <WindowTab label="B" accessibleName="B" onSelect={() => {}} />
        </WindowTabs>,
      );
      await u.type(input(), "{ArrowRight}{ArrowLeft}{Home}{End} {Delete}");
      expect(input()).toHaveFocus();
      expect(onSelect).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
    });

    it("the name is the label when it is text, else renameValue", () => {
      one({
        editing: true,
        onRename: () => {},
        label: <b>Styled</b>,
        renameValue: "Plain",
        renameLabel: "Group name",
      });
      expect(input()).toHaveValue("Plain");
    });
  });
});
