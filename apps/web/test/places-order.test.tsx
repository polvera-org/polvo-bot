// The app's places in the owner's order: the pure merge of stored and default order, Settings
// pinned last, the same order on the strip and the phone drawer's strip, a keyboard reorder that saves, and
// the strip's arrow keys when nothing is lifted.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { orderPlaces, storedAfterMove } from "../src/layout/places";
import { SPACE } from "../src/mock/fixtures/ids";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { mountApp, renderApp, startMockServer } from "./helpers";

const ids = (list: readonly { id: string }[]) => list.map((p) => p.id);

describe("orderPlaces", () => {
  it("is the default order with nothing stored", () => {
    expect(ids(orderPlaces([]))).toEqual([
      "overview",
      "chats",
      "review",
      "automations",
      "folders",
      "github",
      "settings",
    ]);
  });

  it("puts the stored places first, then the ones it does not name in their default order", () => {
    expect(ids(orderPlaces(["automations", "chats"]))).toEqual([
      "automations",
      "chats",
      "overview",
      "review",
      "folders",
      "github",
      "settings",
    ]);
  });

  it("puts Folders after the stored places and before Settings when the order predates it", () => {
    const stored = ["review", "chats", "overview", "automations"];
    expect(ids(orderPlaces(stored))).toEqual([...stored, "folders", "github", "settings"]);
  });

  it("keeps Settings last even when the list names it, and ignores unknown and repeated ids", () => {
    expect(ids(orderPlaces(["settings", "ghost", "review", "review"])).at(-1)).toBe("settings");
    expect(ids(orderPlaces(["settings", "ghost", "review", "review"]))).toEqual([
      "review",
      "overview",
      "chats",
      "automations",
      "folders",
      "github",
      "settings",
    ]);
  });
});

describe("storedAfterMove", () => {
  it("gives the moved places the seats the shown ones held, and never stores Settings", () => {
    const full = orderPlaces([]);
    const shown = full.filter((p) => p.id !== "overview" && p.id !== "folders").map((p) => p.id);
    // A place that is not among the shown ones keeps its seat when the others are reordered.
    expect(
      storedAfterMove(full, shown, ["automations", "review", "chats", "github", "settings"]),
    ).toEqual(["overview", "automations", "review", "chats", "folders", "github"]);
  });
});

describe("the strip", () => {
  const strip = async () =>
    within(await screen.findByRole("navigation", { name: "Main" }, { timeout: 3000 }));
  const names = (nav: ReturnType<typeof within>) =>
    nav.getAllByRole("link").map((a: HTMLElement) => a.getAttribute("data-place"));

  it("draws the places in the stored order with Settings last", async () => {
    const server = startMockServer({ resume: false });
    setActiveSpaceId(SPACE.polvera);
    const put = await server.fetch("/api/me/nav-prefs", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-space-id": SPACE.polvera },
      body: JSON.stringify({ sectionOrder: ["folders", "review"] }),
    });
    expect(put.ok).toBe(true);
    mountApp("/office");
    const nav = await strip();
    await waitFor(() =>
      expect(names(nav)).toEqual([
        "folders",
        "review",
        "overview",
        "chats",
        "automations",
        "github",
        "settings",
      ]),
    );
  });

  it("lifts a place with Space, moves it with the arrows, saves, and Settings cannot move", async () => {
    const user = userEvent.setup();
    renderApp("/review", { spaceId: SPACE.polvera, resume: false });
    const nav = await strip();
    await waitFor(() =>
      expect(names(nav)).toEqual([
        "overview",
        "chats",
        "review",
        "automations",
        "folders",
        "github",
        "settings",
      ]),
    );
    nav.getByRole("link", { name: /^Review/ }).focus();
    await user.keyboard(" {ArrowUp}{ArrowUp} ");
    await waitFor(() =>
      expect(names(nav)).toEqual([
        "review",
        "overview",
        "chats",
        "automations",
        "folders",
        "github",
        "settings",
      ]),
    );
    expect(nav.getByRole("link", { name: /^Review/ })).toHaveFocus();
    // Settings ignores Space
    nav.getByRole("link", { name: "Settings" }).focus();
    await user.keyboard(" {ArrowUp}");
    expect(names(nav).at(-1)).toBe("settings");
  });

  it("moves focus along the strip with the arrows while nothing is lifted", async () => {
    const user = userEvent.setup();
    renderApp("/review", { spaceId: SPACE.polvera, resume: false });
    const nav = await strip();
    nav.getByRole("link", { name: /^Review/ }).focus();
    await user.keyboard("{ArrowDown}");
    expect(nav.getByRole("link", { name: "Automations" })).toHaveFocus();
    await user.keyboard("{End}");
    expect(nav.getByRole("link", { name: "Settings" })).toHaveFocus();
  });
});

describe("the drawer strip", () => {
  it("shows every place in the stored order, Settings last, and reorders", async () => {
    const user = userEvent.setup();
    renderApp("/", { spaceId: SPACE.polvera, resume: false, viewport: "phone" });
    await user.click((await screen.findAllByRole("button", { name: /^Open navigation/ }))[0]!);
    const nav = within(await screen.findByRole("navigation", { name: "Main" }, { timeout: 3000 }));
    const places = () => nav.getAllByRole("link").map((a) => a.getAttribute("data-place"));
    await waitFor(() =>
      expect(places()).toEqual([
        "overview",
        "chats",
        "review",
        "automations",
        "folders",
        "github",
        "settings",
      ]),
    );
    nav.getByRole("link", { name: /^Folders/ }).focus();
    await user.keyboard(" {ArrowUp} ");
    await waitFor(() =>
      expect(places()).toEqual([
        "overview",
        "chats",
        "review",
        "folders",
        "automations",
        "github",
        "settings",
      ]),
    );
  });
});
