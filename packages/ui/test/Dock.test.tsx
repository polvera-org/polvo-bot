import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { Dock, DockItem } from "../src/index.js";

describe("Dock", () => {
  it("is a navigation landmark with labelled links; one is current", () => {
    render(
      <Dock>
        <DockItem icon={<svg />} label="Chats" href="/" current badge={3} badgeLabel="unread" />
        <DockItem icon={<svg />} label="Automations" href="/automations" />
        <DockItem icon={<svg />} label="Settings" href="/settings" />
      </Dock>,
    );
    const nav = screen.getByRole("navigation", { name: "Main" });
    const links = within(nav).getAllByRole("link");
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["/", "/automations", "/settings"]);
    const chats = within(nav).getByRole("link", { name: /Chats/ });
    expect(chats).toHaveAttribute("aria-current", "page");
    expect(chats).toHaveClass("polvo-dock__item--current");
    expect(chats).toHaveAccessibleName("Chats, 3 unread");
    expect(chats.querySelector(".polvo-count-badge")).toHaveTextContent("3");
    const settings = within(nav).getByRole("link", { name: "Settings" });
    expect(settings).not.toHaveAttribute("aria-current");
    expect(settings.querySelector(".polvo-count-badge")).toBeNull();
  });

  it("takes a custom name and lets onClick take over navigation", async () => {
    const onClick = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    render(
      <Dock aria-label="Places">
        <DockItem icon={<svg />} label="Pages" href="/pages" onClick={onClick} />
      </Dock>,
    );
    await userEvent.click(
      within(screen.getByRole("navigation", { name: "Places" })).getByRole("link", {
        name: "Pages",
      }),
    );
    expect(onClick).toHaveBeenCalledOnce();
  });
});

describe("DockItem bare", () => {
  it("draws the link without its own list item, for a parent that wraps it", () => {
    render(
      <Dock>
        <li data-testid="cell" className="polvo-dock__cell">
          <DockItem bare icon={<svg />} label="Chats" href="/" />
        </li>
      </Dock>,
    );
    const cell = screen.getByTestId("cell");
    expect(cell.querySelector("li")).toBeNull();
    expect(within(cell).getByRole("link", { name: "Chats" })).toBeInTheDocument();
  });
});
