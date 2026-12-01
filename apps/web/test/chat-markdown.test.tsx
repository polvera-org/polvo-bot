import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { AGENT, SPACE, threadOf } from "../src/mock/fixtures/ids";
import { box, idle, user } from "./chat-helpers";
import { renderApp } from "./helpers";

const SOURCE = "**Bold claim**\n\n| Item | Amount |\n|---|---:|\n| Open | 5 |\n\n$$x^2$$";

describe("messages render markdown as rich text", () => {
  it("shows bold, a table and math as elements, and no raw syntax in the sidebar preview", async () => {
    const u = user();
    renderApp(`/chat/${threadOf(AGENT.cobuShop)}`, { spaceId: SPACE.cobu });
    const input = await box();
    await u.click(input);
    await u.paste(SOURCE);
    await u.keyboard("{Enter}");

    await waitFor(() => {
      const own = screen.getAllByTestId("message").at(-1)!;
      expect(within(own).getByText("Bold claim").tagName).toBe("STRONG");
    });
    const own = screen.getAllByTestId("message").at(-1)!;
    expect(within(own).getByRole("table")).toBeInTheDocument();
    expect(within(own).getByRole("cell", { name: "Open" })).toBeInTheDocument();
    await waitFor(() => expect(own.querySelector(".katex")).toBeInTheDocument());
    expect(own).not.toHaveTextContent("**");

    await idle();
    const previews = document.querySelectorAll(".polvo-chat-row__preview");
    expect(previews.length).toBeGreaterThan(0);
    for (const preview of previews) {
      expect(preview.textContent).not.toContain("**");
      expect(preview.textContent).not.toContain("|---");
    }
  });
});
