// The phone's navigation drawer: no dock, a hamburger on every screen, the place strip beside the
// place's sidebar in saved order, a history entry of its own (back closes it), focus kept inside,
// and a swipe from the left edge to open it.
import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { resetNavLedger } from "../src/lib/navLedger";
import { SPACE } from "../src/mock/fixtures/ids";
import { user } from "./chat-helpers";
import { renderApp } from "./helpers";

const phone = { spaceId: SPACE.polvera, resume: false, viewport: "phone" as const };
const path = (router: { state: { location: { pathname: string } } }) =>
  router.state.location.pathname;
const menu = async () =>
  (await screen.findAllByRole("button", { name: /^Open navigation/ }, { timeout: 3000 }))[0]!;
const strip = () => screen.findByRole("navigation", { name: "Main" }, { timeout: 3000 });
const dialog = () => screen.queryByRole("dialog", { name: "Navigation" });

function touch(type: string, x: number, y: number) {
  const event = new Event(type, { bubbles: true });
  Object.defineProperty(event, "touches", {
    value: type === "touchend" ? [] : [{ clientX: x, clientY: y }],
  });
  act(() => void document.dispatchEvent(event));
}

describe("phone navigation drawer", () => {
  beforeEach(resetNavLedger);

  it("has no dock on any screen, and a menu button on a root and a deep screen", async () => {
    for (const to of ["/", "/review", "/settings/general"]) {
      const { unmount } = renderApp(to, phone);
      await menu();
      expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();
      expect(document.querySelector(".polvo-dock")).toBeNull();
      unmount();
    }
  });

  it("is not there at tablet or desktop", async () => {
    renderApp("/review", { ...phone, viewport: "tablet" });
    await strip();
    expect(screen.queryByRole("button", { name: /^Open navigation/ })).toBeNull();
    expect(dialog()).toBeNull();
  });

  it("lists every place in the saved order, Settings last, the current one marked", async () => {
    const u = user();
    renderApp("/review", phone);
    await u.click(await menu());
    const nav = within(await strip());
    expect(dialog()).toHaveAttribute("aria-modal", "true");
    await waitFor(() =>
      expect(nav.getAllByRole("link").map((a) => a.getAttribute("data-place"))).toEqual([
        "overview",
        "chats",
        "review",
        "automations",
        "github",
        "settings",
      ]),
    );
    const current = nav.getAllByRole("link").filter((a) => a.getAttribute("aria-current"));
    expect(current.map((a) => a.getAttribute("data-place"))).toEqual(["review"]);
    // No hover names on a phone, and focus starts on the current place.
    expect(nav.getAllByRole("link").every((a) => !a.hasAttribute("data-tip"))).toBe(true);
    expect(current[0]).toHaveFocus();
  });

  it("shows the place's own sidebar: Settings; the agents elsewhere", async () => {
    const u = user();
    const { router } = renderApp("/review", phone);
    await u.click(await menu());
    // The drawer's side is the agents' list (named "Agents", like the list inside it).
    await screen.findAllByRole("region", { name: "Agents" });
    expect(within(dialog()!).getAllByRole("region", { name: "Agents" })).toHaveLength(2);
    await u.click(within(await strip()).getByRole("link", { name: "Settings" }));
    await waitFor(() => expect(path(router)).toBe("/settings"));
    await u.click(await menu());
    expect(await screen.findByRole("region", { name: "Settings" })).toBeInTheDocument();
    await u.click(within(await strip()).getByRole("link", { name: /^Review/ }));
    await u.click(await menu());
    await screen.findAllByRole("region", { name: "Agents" });
    expect(within(dialog()!).getAllByRole("region", { name: "Agents" })).toHaveLength(2);
  });

  it("goes to a place and closes; the current place just closes", async () => {
    const u = user();
    const { router } = renderApp("/review", phone);
    await u.click(await menu());
    await u.click(within(await strip()).getByRole("link", { name: /^Review/ }));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(path(router)).toBe("/review");
    await u.click(await menu());
    await u.click(within(await strip()).getByRole("link", { name: "Automations" }));
    await waitFor(() => expect(path(router)).toBe("/automations"));
    await waitFor(() => expect(dialog()).toBeNull());
  });

  it("is a history entry: back closes it and stays on the page; going somewhere replaces it", async () => {
    const u = user();
    const { router } = renderApp("/review", phone);
    const before = window.history.length;
    await u.click(await menu());
    expect(dialog()).not.toBeNull();
    expect(path(router)).toBe("/review");
    await act(() => router.navigate(-1)); // the system or browser back
    await waitFor(() => expect(dialog()).toBeNull());
    expect(path(router)).toBe("/review");
    expect(window.history.length).toBeGreaterThanOrEqual(before);

    // Open, go to Automations (replace), back: Review, not an open drawer.
    await u.click(await menu());
    await u.click(within(await strip()).getByRole("link", { name: "Automations" }));
    await waitFor(() => expect(path(router)).toBe("/automations"));
    await act(() => router.navigate(-1));
    await waitFor(() => expect(path(router)).toBe("/review"));
    expect(dialog()).toBeNull();
  });

  it("closes on Escape and on the scrim, and focus goes back to the button", async () => {
    const u = user();
    renderApp("/review", phone);
    await u.click(await menu());
    await strip();
    await u.keyboard("{Escape}");
    await waitFor(() => expect(dialog()).toBeNull());
    expect(await menu()).toHaveFocus();

    await u.click(await menu());
    await strip();
    await u.click(document.querySelector(".polvo-drawer__scrim")!);
    await waitFor(() => expect(dialog()).toBeNull());
    expect(await menu()).toHaveFocus();
  });

  it("keeps Tab inside, and the page behind it inert", async () => {
    const u = user();
    renderApp("/review", phone);
    await u.click(await menu());
    await strip();
    const panel = dialog()!;
    for (let i = 0; i < 30; i++) {
      await u.tab();
      expect(panel.contains(document.activeElement)).toBe(true);
    }
    expect(document.querySelector("body > div:not(.polvo-drawer)")).toHaveAttribute("inert");
  });

  it("opens on a swipe from the left edge, but not from the very edge or mid-screen", async () => {
    renderApp("/review", phone);
    await menu();
    // iOS Safari's back swipe lives at the very edge: leave it alone.
    touch("touchstart", 4, 300);
    touch("touchmove", 120, 302);
    touch("touchend", 120, 302);
    expect(dialog()).toBeNull();
    touch("touchstart", 150, 300);
    touch("touchmove", 260, 302);
    touch("touchend", 260, 302);
    expect(dialog()).toBeNull();
    // A vertical drag from the zone is a scroll.
    touch("touchstart", 24, 300);
    touch("touchmove", 30, 420);
    touch("touchmove", 120, 425);
    touch("touchend", 120, 425);
    expect(dialog()).toBeNull();
    touch("touchstart", 24, 300);
    touch("touchmove", 60, 303);
    touch("touchmove", 100, 304);
    await waitFor(() => expect(dialog()).not.toBeNull());
  });
});
