import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { sidebarOf } from "../src/layout/sidebars";
import { SPACE } from "../src/mock/fixtures/ids";
import { currentSetting } from "../src/routes/settings/nav";
import { renderApp } from "./helpers";

const polvera = { spaceId: SPACE.polvera };
const h1 = () => screen.findByRole("heading", { level: 1 }, { timeout: 3000 });
const side = (name: string) => screen.findByRole("complementary", { name }, { timeout: 3000 });
const path = (router: { state: { location: { pathname: string } } }) =>
  router.state.location.pathname;

describe("contextual sidebar: which one a place shows", () => {
  it("Settings and the screens tucked into it have their own; every other place keeps the agents", () => {
    for (const p of ["/settings", "/settings/general", "/agents", "/agents/a/edit", "/skills"])
      expect(sidebarOf(p)?.label).toBe("Settings");
    for (const p of ["/team", "/plugins/github", "/market"]) expect(sidebarOf(p)?.label).toBe("Settings");
    for (const p of ["/", "/chat/t1", "/office", "/review", "/automations/x", "/pages/home", "/nope"])
      expect(sidebarOf(p)).toBeNull();
  });
});

describe("contextual sidebar: the settings row that is open", () => {
  const rows = [
    "/settings/account",
    "/settings/ai",
    "/settings/general",
    "/agents",
    "/skills",
    "/plugins",
    "/settings/advanced",
  ];

  it("lights the row of the page, and of the pages under it", () => {
    expect(currentSetting("/settings/general", rows)).toBe("/settings/general");
    expect(currentSetting("/settings/general/", rows)).toBe("/settings/general");
    expect(currentSetting("/agents/a1/edit", rows)).toBe("/agents");
    expect(currentSetting("/plugins/github", rows)).toBe("/plugins");
  });

  it("lights Advanced for the pages behind it, unless one has a row of its own", () => {
    expect(currentSetting("/settings/leads", rows)).toBe("/settings/advanced");
    expect(currentSetting("/settings/security", rows)).toBe("/settings/advanced");
    expect(currentSetting("/settings/spaces", rows)).toBe("/settings/advanced");
    expect(currentSetting("/settings/spaces", [...rows, "/settings/spaces"])).toBe(
      "/settings/spaces",
    );
  });

  it("lights nothing on the overview or on a page with no row", () => {
    expect(currentSetting("/settings", rows)).toBeNull();
    expect(currentSetting("/settings/github", rows)).toBeNull();
    // A prefix of a word is not a parent: /agentsx is not under /agents.
    expect(currentSetting("/agentsx", rows)).toBeNull();
  });
});

describe("contextual sidebar: Settings on a wide screen", () => {
  it("shows the settings sections beside the page instead of the agents", async () => {
    renderApp("/settings/general", polvera);
    expect(await h1()).toHaveTextContent("General");
    const aside = await side("Settings");
    const nav = within(aside).getByRole("navigation", { name: "Settings sections" });
    for (const group of ["Basics", "Your team", "Connections", "More"])
      expect(within(nav).getByRole("heading", { name: group })).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: "General" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(within(nav).getByRole("link", { name: "Your account" })).not.toHaveAttribute(
      "aria-current",
    );
    // The agents are not listed here, and the chat list's "New agent" is not in the band.
    expect(screen.queryByRole("complementary", { name: "Chats" })).toBeNull();
    expect(within(aside).queryByRole("button", { name: "New agent" })).toBeNull();
    // The band stays: the space and the search.
    expect(within(aside).getByRole("button", { name: /Space: polvera/ })).toBeInTheDocument();
    expect(within(aside).getByRole("button", { name: "Search" })).toBeInTheDocument();
  });

  it("a section's page needs no back arrow: the list is beside it", async () => {
    renderApp("/settings/general", polvera);
    expect(await h1()).toHaveTextContent("General");
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });

  it("a page deeper than a section keeps its back arrow", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/settings/leads", polvera);
    expect(await h1()).toHaveTextContent("Helpers and merging");
    const nav = within(await side("Settings")).getByRole("navigation", {
      name: "Settings sections",
    });
    expect(within(nav).getByRole("link", { name: "Advanced" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await user.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(path(router)).toBe("/settings/advanced"));
  });

  it("moves between sections from the sidebar", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/settings/general", polvera);
    const nav = within(await side("Settings")).getByRole("navigation", {
      name: "Settings sections",
    });
    await user.click(within(nav).getByRole("link", { name: "Spending" }));
    expect(path(router)).toBe("/settings/budgets");
    expect(await h1()).toHaveTextContent("Spending");
    expect(within(nav).getByRole("link", { name: "Spending" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await user.click(within(nav).getByRole("link", { name: "Agents" }));
    expect(path(router)).toBe("/agents");
    expect(await h1()).toHaveTextContent("Agents");
    // Still Settings' sidebar: the agents' own page is one of its sections.
    expect(await side("Settings")).toBeInTheDocument();
  });

  it("finds a section by a word, the pages behind Advanced included", async () => {
    const user = userEvent.setup();
    renderApp("/settings/general", polvera);
    const aside = await side("Settings");
    const box = within(aside).getByRole("searchbox", { name: "Search settings" });
    await user.type(box, "budget");
    const nav = within(aside).getByRole("navigation", { name: "Settings sections" });
    expect(within(nav).getAllByRole("link").map((l) => l.textContent)).toEqual(["Spending"]);
    await user.clear(box);
    await user.type(box, "helpers");
    expect(within(nav).getByRole("link", { name: "Helpers and merging" })).toBeInTheDocument();
    await user.clear(box);
    await user.type(box, "zzzz");
    expect(within(aside).getByText('Nothing called "zzzz"')).toBeInTheDocument();
  });

  it("shows GitHub under Connections while its plugin is on", async () => {
    renderApp("/settings/github", polvera);
    const nav = within(await side("Settings")).getByRole("navigation", {
      name: "Settings sections",
    });
    const github = await within(nav).findByRole("link", { name: "GitHub" });
    expect(github).toHaveAttribute("aria-current", "page");
  });

  it("chats keep the agents' sidebar", async () => {
    renderApp("/", polvera);
    await h1();
    const aside = await side("Chats");
    expect(await within(aside).findByRole("link", { name: /^Zine Editor/ })).toBeInTheDocument();
    expect(within(aside).getByRole("button", { name: "New agent" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Settings sections" })).toBeNull();
  });

  it("a tablet screen that took the whole width keeps its back arrow", async () => {
    renderApp("/team", { ...polvera, viewport: "tablet" });
    expect(await h1()).toHaveTextContent("Who can ask whom");
    expect(screen.getByRole("button", { name: "Back" })).toBeInTheDocument();
  });
});

describe("contextual sidebar: on a phone nothing changes", () => {
  it("Settings is still the list, and a section has its back arrow", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/settings", { ...polvera, viewport: "phone" });
    expect(await h1()).toHaveTextContent("Settings");
    expect(screen.queryByRole("navigation", { name: "Settings sections" })).toBeNull();
    await user.click(await screen.findByRole("link", { name: /^General/ }));
    expect(await h1()).toHaveTextContent("General");
    await user.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(path(router)).toBe("/settings"));
  });
});
