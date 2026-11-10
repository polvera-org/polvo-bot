import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";

import { Tab, TabList, TabPanel, Tabs } from "../src/index.js";

function Demo(props: Partial<React.ComponentProps<typeof Tabs>> = {}) {
  return (
    <Tabs defaultValue="one" {...props}>
      <TabList aria-label="Sections">
        <Tab value="one">One</Tab>
        <Tab value="two">Two</Tab>
        <Tab value="three" disabled>
          Three
        </Tab>
        <Tab value="four">Four</Tab>
      </TabList>
      <TabPanel value="one">Panel one</TabPanel>
      <TabPanel value="two">Panel two</TabPanel>
      <TabPanel value="three">Panel three</TabPanel>
      <TabPanel value="four">Panel four</TabPanel>
    </Tabs>
  );
}

describe("Tabs", () => {
  it("renders tablist, tabs and the selected panel with correct ARIA", () => {
    render(<Demo />);
    const list = screen.getByRole("tablist", { name: "Sections" });
    expect(list).toHaveClass("polvo-tabs__list");
    expect(list).toHaveAttribute("aria-orientation", "horizontal");

    const one = screen.getByRole("tab", { name: "One" });
    expect(one).toHaveClass("polvo-tabs__tab");
    expect(one).toHaveAttribute("aria-selected", "true");
    expect(one).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("tab", { name: "Two" })).toHaveAttribute("tabindex", "-1");

    const panel = screen.getByRole("tabpanel");
    expect(panel).toHaveClass("polvo-tabs__panel");
    expect(panel).toHaveTextContent("Panel one");
    expect(panel).toHaveAttribute("id", one.getAttribute("aria-controls") ?? "");
    expect(panel).toHaveAttribute("aria-labelledby", one.id);
  });

  it("hides inactive panels", () => {
    render(<Demo />);
    expect(screen.getAllByRole("tabpanel")).toHaveLength(1);
    const panels = screen.getAllByRole("tabpanel", { hidden: true });
    expect(panels).toHaveLength(4);
    expect(panels[1]).toHaveTextContent("Panel two");
    expect(panels[1]).toHaveAttribute("hidden");
  });

  it("click activates a tab and reports the change (uncontrolled)", async () => {
    const onValueChange = vi.fn();
    render(<Demo onValueChange={onValueChange} />);
    await userEvent.setup().click(screen.getByRole("tab", { name: "Two" }));
    expect(onValueChange).toHaveBeenCalledWith("two");
    expect(screen.getByRole("tab", { name: "Two" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Panel two");
  });

  it("does not change when clicking a disabled tab", async () => {
    const onValueChange = vi.fn();
    render(<Demo onValueChange={onValueChange} />);
    await userEvent.setup().click(screen.getByRole("tab", { name: "Three" }));
    expect(onValueChange).not.toHaveBeenCalled();
    expect(screen.getByRole("tab", { name: "One" })).toHaveAttribute("aria-selected", "true");
  });

  it("controlled: reports changes but follows the value prop", async () => {
    const onValueChange = vi.fn();
    const { rerender } = render(
      <Tabs value="one" onValueChange={onValueChange}>
        <TabList>
          <Tab value="one">One</Tab>
          <Tab value="two">Two</Tab>
        </TabList>
        <TabPanel value="one">Panel one</TabPanel>
        <TabPanel value="two">Panel two</TabPanel>
      </Tabs>,
    );
    await userEvent.setup().click(screen.getByRole("tab", { name: "Two" }));
    expect(onValueChange).toHaveBeenCalledWith("two");
    expect(screen.getByRole("tab", { name: "One" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Panel one");

    rerender(
      <Tabs value="two" onValueChange={onValueChange}>
        <TabList>
          <Tab value="one">One</Tab>
          <Tab value="two">Two</Tab>
        </TabList>
        <TabPanel value="one">Panel one</TabPanel>
        <TabPanel value="two">Panel two</TabPanel>
      </Tabs>,
    );
    expect(screen.getByRole("tab", { name: "Two" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Panel two");
  });

  it("keyboard: arrows move + activate, skipping disabled, with wrap and Home/End", async () => {
    const user = userEvent.setup();
    render(<Demo />);
    screen.getByRole("tab", { name: "One" }).focus();

    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Two" })).toHaveFocus();
    expect(screen.getByRole("tab", { name: "Two" })).toHaveAttribute("aria-selected", "true");

    await user.keyboard("{ArrowRight}"); // skips disabled Three
    expect(screen.getByRole("tab", { name: "Four" })).toHaveAttribute("aria-selected", "true");

    await user.keyboard("{ArrowRight}"); // wraps
    expect(screen.getByRole("tab", { name: "One" })).toHaveAttribute("aria-selected", "true");

    await user.keyboard("{ArrowLeft}"); // wraps backwards
    expect(screen.getByRole("tab", { name: "Four" })).toHaveAttribute("aria-selected", "true");

    await user.keyboard("{Home}");
    expect(screen.getByRole("tab", { name: "One" })).toHaveAttribute("aria-selected", "true");

    await user.keyboard("{End}");
    expect(screen.getByRole("tab", { name: "Four" })).toHaveAttribute("aria-selected", "true");
  });

  it("vertical orientation uses up/down and ignores left/right", async () => {
    const user = userEvent.setup();
    const { container } = render(<Demo orientation="vertical" />);
    expect(container.querySelector(".polvo-tabs")).toHaveClass("polvo-tabs--vertical");
    expect(screen.getByRole("tablist")).toHaveAttribute("aria-orientation", "vertical");

    screen.getByRole("tab", { name: "One" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "One" })).toHaveAttribute("aria-selected", "true");

    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("tab", { name: "Two" })).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{ArrowUp}");
    expect(screen.getByRole("tab", { name: "One" })).toHaveAttribute("aria-selected", "true");
  });

  it("forwards refs, className and native props", () => {
    const tabsRef = createRef<HTMLDivElement>();
    const listRef = createRef<HTMLDivElement>();
    const tabRef = createRef<HTMLButtonElement>();
    const panelRef = createRef<HTMLDivElement>();
    render(
      <Tabs ref={tabsRef} className="mine" data-x="1" defaultValue="one">
        <TabList ref={listRef} className="l">
          <Tab ref={tabRef} value="one" className="t">
            One
          </Tab>
        </TabList>
        <TabPanel ref={panelRef} value="one" className="p">
          P
        </TabPanel>
      </Tabs>,
    );
    expect(tabsRef.current).toHaveClass("polvo-tabs", "mine");
    expect(tabsRef.current).toHaveAttribute("data-x", "1");
    expect(listRef.current).toHaveClass("polvo-tabs__list", "l");
    expect(tabRef.current).toHaveClass("polvo-tabs__tab", "t");
    expect(tabRef.current).toHaveAttribute("type", "button");
    expect(panelRef.current).toHaveClass("polvo-tabs__panel", "p");
  });
});
