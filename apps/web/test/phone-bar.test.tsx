// The phone's bar: the menu on every screen, up only on deep ones, the waiting count on the menu.
import { screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { resetNavLedger } from "../src/lib/navLedger";
import { SPACE } from "../src/mock/fixtures/ids";
import { CHAT, CHILD_CHAT } from "../src/mock/fixtures/orchestration";
import { renderApp } from "./helpers";

const phone = { spaceId: SPACE.polvera, resume: false, viewport: "phone" as const };
const MENU = /^Open navigation/;
const stage = async () => within(await screen.findByRole("main", {}, { timeout: 3000 }));

describe("the phone bar", () => {
  beforeEach(resetNavLedger);

  it("a root has the menu and no back", async () => {
    renderApp("/review", phone);
    const main = await stage();
    expect(await main.findByRole("button", { name: MENU })).toBeInTheDocument();
    expect(main.queryByRole("button", { name: /^Back/ })).toBeNull();
  });

  it("a deep screen has the menu, then back, in that order", async () => {
    renderApp("/settings/general", phone);
    const main = await stage();
    const menu = await main.findByRole("button", { name: MENU });
    const back = main.getByRole("button", { name: "Back" });
    expect(menu.compareDocumentPosition(back) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(menu.closest("header")).toBe(back.closest("header"));
  });

  it("a thread has the menu and back", async () => {
    renderApp(`/chat/${CHAT.leadSprint}`, phone);
    const main = await stage();
    expect(await main.findByRole("button", { name: MENU })).toBeInTheDocument();
    expect(await main.findByRole("button", { name: /^Back/ })).toBeInTheDocument();
  });

  it("a helper's chat has the menu and one 'Back to …'", async () => {
    renderApp(`/chat/${CHILD_CHAT.running}`, phone);
    const main = await stage();
    expect(await main.findByRole("button", { name: MENU })).toBeInTheDocument();
    expect(await main.findAllByRole("button", { name: /^Back/ })).toHaveLength(1);
    expect(main.getByRole("button", { name: /^Back to / })).toBeInTheDocument();
  });

  it("the waiting count is on the menu and not on back at phone", async () => {
    renderApp("/settings/general", phone);
    const main = await stage();
    expect(await main.findByTestId("menu-waiting")).toHaveTextContent("3 chats waiting for you");
    expect(main.queryByTestId("back-waiting")).toBeNull();
  });

  it("on a tablet screen that took the whole width, the count stays on back; no menu", async () => {
    renderApp("/team", { ...phone, viewport: "tablet" });
    const main = await stage();
    expect(await main.findByTestId("back-waiting")).toHaveTextContent("3 chats waiting for you");
    expect(screen.queryByRole("button", { name: MENU })).toBeNull();
  });

  it("every control in the bar is at least 44px (the kit's md box, 44px on touch widths)", async () => {
    renderApp("/settings/general", phone);
    const main = await stage();
    for (const control of [
      await main.findByRole("button", { name: MENU }),
      main.getByRole("button", { name: "Back" }),
    ]) {
      expect(control).toHaveClass("polvo-icon-button");
      expect(control).toHaveClass("polvo-icon-button--md");
    }
  });
});
