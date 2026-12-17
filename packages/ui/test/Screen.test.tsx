import { readFileSync } from "node:fs";
import { join } from "node:path";

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { Fab, Screen } from "../src/index.js";

describe("Screen", () => {
  it("renders the title as the h1, with bar slots, description, footer and fab", () => {
    const { container } = render(
      <Screen
        title="Skills"
        subtitle="4 skills"
        leading={<button type="button">Back</button>}
        actions={<button type="button">New skill</button>}
        description="What your agents know how to do."
        footer={<button type="button">Save</button>}
        fab={<Fab icon={<svg />} label="Add" />}
      >
        <p>body</p>
      </Screen>,
    );
    expect(screen.getByRole("heading", { level: 1, name: "Skills" })).toBeInTheDocument();
    expect(screen.getByText("4 skills")).toHaveClass("polvo-screen__subtitle");
    expect(screen.getByText("What your agents know how to do.")).toHaveClass(
      "polvo-screen__description",
    );
    expect(container.querySelector(".polvo-screen__footer")).toContainElement(
      screen.getByRole("button", { name: "Save" }),
    );
    expect(container.querySelector(".polvo-screen__fab")).toContainElement(
      screen.getByRole("button", { name: "Add" }),
    );
    // focus order follows the bar: back, actions, then the body
    const buttons = screen.getAllByRole("button").map((b) => b.textContent || b.ariaLabel);
    expect(buttons.slice(0, 2)).toEqual(["Back", "New skill"]);
  });

  it("the body is the scrolling region and takes the width variant", () => {
    const { container, rerender } = render(<Screen title="A">x</Screen>);
    expect(container.firstElementChild).toHaveClass("polvo-screen", "polvo-screen--reading");
    expect(container.querySelector(".polvo-screen__body")).toHaveClass("polvo-scroll");
    rerender(
      <Screen title="A" width="full" padded={false}>
        x
      </Screen>,
    );
    expect(container.firstElementChild).toHaveClass("polvo-screen--full", "polvo-screen--flush");
    rerender(
      <Screen title="A" width="stepped">
        x
      </Screen>,
    );
    expect(container.firstElementChild).toHaveClass("polvo-screen--stepped");
  });

  it("the stepped column widens with the window in its own stylesheet", () => {
    const css = readFileSync(
      join(import.meta.dirname, "../src/components/Screen/Screen.css"),
      "utf8",
    );
    for (const [min, column] of [
      ["1280px", "820px"],
      ["1600px", "960px"],
      ["1920px", "1100px"],
    ])
      expect(css).toMatch(
        new RegExp(`@media \\(min-width: ${min}\\) \\{\\s*\\.polvo-screen--stepped \\{\\s*--_column: ${column};`),
      );
  });

  it("titleAction turns the heading into one named button", async () => {
    const onClick = vi.fn();
    render(
      <Screen
        title="Researcher"
        subtitle="Working"
        titleAction={{ label: "Researcher, open profile", onClick }}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Researcher, open profile" }));
    expect(onClick).toHaveBeenCalledOnce();
    expect(screen.getByRole("heading", { level: 1, name: "Researcher" })).toBeInTheDocument();
  });

  it("bar={false} draws no bar and keeps the title as a hidden h1", () => {
    const { container } = render(
      <Screen title="Zine Editor" bar={false} actions={<button type="button">More</button>}>
        Body
      </Screen>,
    );
    expect(container.querySelector(".polvo-screen__bar")).toBeNull();
    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
    const h1 = screen.getByRole("heading", { level: 1, name: "Zine Editor" });
    expect(h1).toHaveClass("polvo-sr-only");
    expect(screen.getByText("Body")).toBeInTheDocument();
  });

  it("omits empty slots", () => {
    const { container } = render(<Screen title="Bare" />);
    for (const part of ["leading", "actions", "footer", "fab", "description", "media"]) {
      expect(container.querySelector(`.polvo-screen__${part}`)).toBeNull();
    }
  });

  it("draws belowBar after the bar, outside its row, and only when there is a bar", () => {
    const { container, rerender } = render(
      <Screen title="Chat" actions={<button type="button">More</button>} belowBar="Working">
        <p>body</p>
      </Screen>,
    );
    const bar = container.querySelector(".polvo-screen__bar")!;
    const below = container.querySelector(".polvo-screen__below-bar")!;
    expect(below).toHaveTextContent("Working");
    expect(bar).not.toContainElement(below as HTMLElement);
    expect(bar.nextElementSibling).toBe(below);
    rerender(
      <Screen title="Chat" bar={false} belowBar="Working">
        <p>body</p>
      </Screen>,
    );
    expect(container.querySelector(".polvo-screen__below-bar")).toBeNull();
  });
});
