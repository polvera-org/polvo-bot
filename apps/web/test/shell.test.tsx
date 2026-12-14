import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { matchesQuery } from "../src/layout/JumpSheet";
import {
  ACCOUNT_DESTINATION,
  ADVANCED_GROUP,
  ALL_DESTINATIONS,
  SETTINGS_GROUPS,
} from "../src/layout/destinations";
import { isRoot, placeOf, subjectOf } from "../src/layout/places";
import { readViewport } from "../src/lib/viewport";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { AGENT, SPACE, WORKSPACE, threadOf } from "../src/mock/fixtures/ids";
import { CHAT } from "../src/mock/fixtures/orchestration";
import { mountApp, renderApp, startMockServer, stubViewport } from "./helpers";

const polvera = { spaceId: SPACE.polvera };
const h1 = () => screen.findByRole("heading", { level: 1 }, { timeout: 3000 });
const dock = () => screen.findByRole("navigation", { name: "Main" }, { timeout: 3000 });
const roster = () => screen.findByRole("complementary", { name: "Chats" }, { timeout: 3000 });
/** Settings' own sidebar, which takes the chat list's place in Settings on wider screens. */
const settingsSide = () =>
  screen.findByRole("complementary", { name: "Settings" }, { timeout: 3000 });
const main = () => screen.findByRole("main", {}, { timeout: 3000 });
const path = (router: { state: { location: { pathname: string } } }) =>
  router.state.location.pathname;

describe("places", () => {
  it("every path belongs to one of the places; setup is tucked into Settings", () => {
    expect(placeOf("/office")).toBe("overview");
    expect(placeOf("/")).toBe("chats");
    expect(placeOf("/chat/abc")).toBe("chats");
    expect(placeOf("/automations/abc/edit")).toBe("automations");
    // Pages were removed (#620): an old link is no place of the app.
    expect(placeOf("/pages/home")).toBeNull();
    for (const p of ["/settings", "/settings/budgets", "/agents", "/agents/a/edit", "/skills"])
      expect(placeOf(p)).toBe("settings");
    for (const p of ["/team", "/plugins/x", "/market"]) expect(placeOf(p)).toBe("settings");
    expect(placeOf("/nope")).toBeNull();
  });

  it("a root screen is a place's own page: the strip is the way across, so no back arrow", () => {
    for (const p of [
      "/",
      "/office",
      "/review",
      "/automations",
      "/folders",
      "/settings",
      "/settings/",
    ])
      expect(isRoot(p)).toBe(true);
    for (const p of ["/chat/abc", "/settings/general", "/agents", "/automations/new", "/folders/x"])
      expect(isRoot(p)).toBe(false);
  });

  it("knows which chat row a screen is about", () => {
    expect(subjectOf("/chat/t1")).toEqual({ threadId: "t1" });
    expect(subjectOf("/chat/t1/work/s1")).toEqual({ threadId: "t1" });
    expect(subjectOf("/agents/a1/edit")).toEqual({ agentId: "a1" });
    expect(subjectOf("/automations/x1")).toEqual({ automationId: "x1" });
    expect(subjectOf("/agents/new")).toEqual({});
    expect(subjectOf("/settings/general")).toEqual({});
  });
});

describe("viewport", () => {
  it("reads phone, tablet and desktop from the media queries", () => {
    expect(readViewport()).toBe("desktop"); // jsdom has no matchMedia
    stubViewport("phone");
    expect(readViewport()).toBe("phone");
    stubViewport("tablet");
    expect(readViewport()).toBe("tablet");
    stubViewport("desktop");
    expect(readViewport()).toBe("desktop");
  });
});

describe("shell: the strip of places", () => {
  it("moves between the places and marks the current one", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/", polvera);
    expect(await h1()).toHaveTextContent("polvera");
    const nav = await dock();
    const current = () =>
      within(nav)
        .getAllByRole("link")
        .filter((l) => l.getAttribute("aria-current") === "page")
        .map((l) => l.getAttribute("data-tip"));
    expect(current()).toEqual(["Chats"]);
    expect(within(nav).getAllByRole("link")[0]).toHaveAccessibleName("Home");

    for (const [label, to, title] of [
      ["Home", "/office", "Home"],
      ["Automations", "/automations", "Automations"],
      ["Settings", "/settings", "Settings"],
    ] as const) {
      await user.click(within(await dock()).getByRole("link", { name: label }));
      expect(path(router)).toBe(to);
      expect(await h1()).toHaveTextContent(title);
      expect(current()).toEqual([label]);
    }
    await user.click(within(await dock()).getByRole("link", { name: /^Chats/ }));
    expect(path(router)).toBe("/");
  });

  it("is one tab stop; the arrow keys, Home and End move along it", async () => {
    const user = userEvent.setup();
    renderApp("/automations", polvera);
    const nav = await dock();
    const links = within(nav).getAllByRole("link");
    expect(links.filter((l) => l.tabIndex === 0).map((l) => l.dataset.tip)).toEqual([
      "Automations",
    ]);
    links[3]!.focus();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(links[4]);
    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(document.activeElement).toBe(links[2]);
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(links[links.length - 1]);
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(links[0]);
  });

  it("on a phone there is no dock: the places are in the drawer, Home and Folders too", async () => {
    const user = userEvent.setup();
    renderApp("/", { ...polvera, viewport: "phone" });
    await h1();
    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();
    await user.click((await screen.findAllByRole("button", { name: /^Open navigation/ }))[0]!);
    const nav = await dock();
    expect(
      within(nav)
        .getAllByRole("link")
        .map((l) => l.getAttribute("href")),
    ).toEqual(["/office", "/", "/review", "/automations", "/folders", "/settings"]);
    expect(nav).not.toHaveClass("polvo-dock");
  });

  it("keeps Settings current on the screens tucked into it", async () => {
    renderApp("/skills", polvera);
    expect(await h1()).toHaveTextContent("Skills");
    expect(within(await dock()).getByRole("link", { name: "Settings" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("away from Chats, says how many conversations are waiting", async () => {
    renderApp("/settings", { ...polvera, resume: false });
    // Zine Editor and the digest routine are unread; Lesson Writer waits for an OK.
    expect(
      await within(await dock()).findByRole("link", { name: "Chats, 3 waiting for you" }),
    ).toBeInTheDocument();
  });

  it("on a phone, a deep screen says what waits, on its menu button", async () => {
    renderApp("/settings/general", { ...polvera, resume: false, viewport: "phone" });
    expect(await h1()).toHaveTextContent("General");
    const count = (await screen.findAllByTestId("menu-waiting"))[0]!;
    expect(count).toHaveTextContent("3 chats waiting for you");
    // One of them is a question, so it is in the "needs you" colour.
    expect(count).toHaveClass("polvo-count-badge--warning");
    expect(screen.getByRole("button", { name: "Back" })).toBeInTheDocument();
  });

  it("on a phone, Folders is reachable from the drawer", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/", { ...polvera, viewport: "phone" });
    await h1();
    await user.click((await screen.findAllByRole("button", { name: /^Open navigation/ }))[0]!);
    await user.click(within(await dock()).getByRole("link", { name: "Folders" }));
    await waitFor(() => expect(path(router)).toBe("/folders"));
    expect(await screen.findByRole("heading", { name: "Folders" })).toBeInTheDocument();
  });

  it("on a phone, a folder's file screen has a back arrow to the Folders list", async () => {
    renderApp(`/folders/${WORKSPACE.polBook}/README.md`, { ...polvera, viewport: "phone" });
    expect(await screen.findByRole("button", { name: "Back" })).toBeInTheDocument();
  });

  it("does not count the chat that is open", async () => {
    renderApp(`/chat/${threadOf(AGENT.polLesson)}`, {
      ...polvera,
      resume: false,
      viewport: "phone",
    });
    expect((await screen.findAllByTestId("menu-waiting"))[0]).toHaveTextContent(
      "2 chats waiting for you",
    );
  });

  it("with the chat list on screen, the arrow carries nothing", async () => {
    renderApp("/settings/general", { ...polvera, resume: false });
    expect(await h1()).toHaveTextContent("General");
    await within(await dock()).findByRole("link", { name: "Chats, 3 waiting for you" });
    expect(screen.queryByTestId("back-waiting")).toBeNull();
  });
});

describe("shell: the chat list", () => {
  it("lists agents you can talk to, with what each is doing, and no routines", async () => {
    renderApp("/", { ...polvera, resume: false });
    const agents = await within(await roster()).findByRole("region", { name: "Agents" });
    const names = within(agents)
      .getAllByRole("listitem")
      .map((li) => li.querySelector(".polvo-chat-row__name")?.textContent);
    expect(names).toEqual(expect.arrayContaining(["Lesson Writer", "Researcher", "Zine Editor"]));
    // Reviewer only takes work from other agents: no row.
    expect(names).not.toContain("Reviewer");

    expect(within(agents).getByRole("link", { name: "Researcher, working" })).toBeInTheDocument();
    expect(
      within(agents).getByRole("link", { name: "Lesson Writer, needs your OK" }),
    ).toBeInTheDocument();
    expect(
      within(agents).getByRole("link", { name: /^Zine Editor, \d+ new$/ }),
    ).toBeInTheDocument();

    const working = within(agents).getByRole("link", {
      name: "Researcher, working",
    }).parentElement!;
    // the second line is the chat count; "working" lives in the typing dots and the face
    expect(working.querySelector(".polvo-chat-row__preview")).toHaveTextContent(/^\d+ chats?$/);
    expect(working.querySelector(".polvo-chat-row__time")).toBeNull();
    expect(working.querySelector('[data-state="working"]')).not.toBeNull();
    // The face of an agent that waits for you says so too.
    const asking = within(agents).getByRole("link", {
      name: "Lesson Writer, needs your OK",
    }).parentElement!;
    expect(asking.querySelector('[data-state="needs-you"]')).not.toBeNull();

    expect(within(await roster()).queryByRole("region", { name: "Routines" })).toBeNull();
    expect(within(await roster()).queryByText(/Morning research digest/)).toBeNull();
  });

  it("says how many things need you at the top of the list, as the Review badge, and takes you there", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/", { ...polvera, resume: false });
    const pill = await within(await roster()).findByTestId("needs-you");
    const strip = screen.getByRole("navigation", { name: "Main" });
    const badge = within(strip).getByRole("link", { name: /^Review, \d+ to review$/ });
    const count = /(\d+) to review/.exec(badge.getAttribute("aria-label") ?? "")?.[1];
    expect(pill).toHaveTextContent(`${count} things need you`);
    await user.click(pill);
    expect(path(router)).toBe("/review");
    // On the page it would open, the pill steps aside; the badge still counts.
    await waitFor(() => expect(screen.queryByTestId("needs-you")).toBeNull());
  });

  it("names the one thing that needs you, and takes you to it", async () => {
    const user = userEvent.setup();
    const server = startMockServer({ resume: false });
    setActiveSpaceId(SPACE.polvera);
    // Everything but Lesson Writer's question is answered: the queue holds one entry.
    const headers = { "x-space-id": SPACE.polvera, "content-type": "application/json" };
    // A rejected proposal hands its child back to the queue: a second pass answers that too.
    for (let pass = 0; pass < 2; pass++) {
      const queue = (await (await server.fetch("/api/review", { headers })).json()) as {
        entries: { kind: string; sourceId: string; actions: string[]; from: { label: string } }[];
      };
      for (const e of queue.entries) {
        if (e.from.label === "Lesson Writer") continue;
        // An approval names the commit and text the owner saw.
        const seen =
          e.kind === "proposal"
            ? ((await (await server.fetch(`/api/proposals/${e.sourceId}`, { headers })).json()) as {
                tipSha: string;
                textVersion: string;
              })
            : null;
        const [to, body] =
          e.kind === "approval"
            ? [`/approvals/${e.sourceId}/decision`, { decision: "deny" }]
            : e.kind === "merge"
              ? [`/review/${e.sourceId}/decision`, { decision: "reject" }]
              : e.kind === "pr_tick"
                ? [`/review/${e.sourceId}/decision`, { decision: "done" }]
                : e.kind === "proposal"
                  ? [
                      `/proposals/${e.sourceId}/decision`,
                      // An open pull request's new commits are sent; anything else is rejected.
                      e.actions.includes("reject")
                        ? { decision: "reject" }
                        : {
                            decision: "approve",
                            tipSha: seen?.tipSha,
                            textVersion: seen?.textVersion,
                          },
                    ]
                  : [null, null];
        if (to)
          await server.fetch(`/api${to}`, { method: "POST", headers, body: JSON.stringify(body) });
      }
    }
    const { router } = mountApp("/");
    const pill = await within(await roster()).findByTestId("needs-you");
    await waitFor(() => expect(pill).toHaveTextContent("Lesson Writer needs you"));
    await user.click(pill);
    expect(path(router)).toBe(`/chat/${threadOf(AGENT.polLesson)}`);
    await waitFor(() => expect(screen.queryByTestId("needs-you")).toBeNull());
  });

  it("opens a thread and keeps its row lit; the agent's profile lights Agents in Settings' sidebar", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/", polvera);
    const row = await within(await roster()).findByRole("link", { name: /^Zine Editor/ });
    await user.click(row);
    // A plain click opens the agent's last chat, not its main one.
    expect(path(router)).toBe(`/chat/${CHAT.zineCover}`);
    await screen.findByRole("heading", { level: 1, name: /Cover ideas for issue 3/ });
    const list = await roster();
    const lit = () => within(list).getByRole("link", { name: /^Zine Editor/ });
    expect(lit()).toHaveAttribute("aria-current", "page");

    // From "I talk to this agent" to "I change how it is set up": the chat's "…", then Edit.
    await user.click(await screen.findByRole("button", { name: "Chat options" }));
    await user.click(await screen.findByRole("menuitem", { name: "View profile" }));
    expect(path(router)).toBe(`/agents/${AGENT.polZine}`);
    // The profile is in Settings (the strip lights it), so on a wide screen Settings' sidebar is
    // beside it, with Agents lit, in place of the chat list.
    const side = await settingsSide();
    expect(within(side).getByRole("link", { name: "Agents" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    expect(path(router)).toBe(`/agents/${AGENT.polZine}/edit`);
    expect(await h1()).toHaveTextContent("Edit Zine Editor");
  });

  it("switching space starts from that space's chat list", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/settings", polvera);
    await user.click(
      await within(await settingsSide()).findByRole("button", { name: /Space: polvera/ }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "COBU" }));
    expect(path(router)).toBe("/");
    expect(
      await within(await roster()).findByRole("link", { name: /^Shop Assistant/ }),
    ).toBeInTheDocument();
    expect(within(await roster()).queryByRole("link", { name: /^Zine Editor/ })).toBeNull();
  });
});

describe("shell: Settings leads to everything tucked away", () => {
  it("has one row per destination, in plain words", async () => {
    renderApp("/settings", polvera);
    const stage = await main();
    await within(stage).findByRole("heading", { level: 1, name: "Settings" });
    for (const group of SETTINGS_GROUPS) {
      const region = within(stage).getByRole("region", { name: group.title });
      // GitHub is on in the demo space: its screen closes Connections.
      const extra = group.title === "Connections" ? ["/settings/github"] : [];
      await waitFor(() =>
        expect(
          within(region)
            .getAllByRole("link")
            .map((l) => l.getAttribute("href")),
        ).toEqual([...group.items.map((d) => d.to), ...extra]),
      );
      for (const d of group.items) expect(within(region).getByText(d.gloss)).toBeInTheDocument();
    }
    expect(SETTINGS_GROUPS.map((g) => g.title)).toEqual([
      "Basics",
      "Your team",
      "Connections",
      "More",
    ]);
    // The owner on top, and (the demo has three spaces) the current space under them.
    const you = within(stage).getByRole("region", { name: "You" });
    expect(within(you).getAllByRole("link")[0]).toHaveAttribute("href", "/settings/account");
    expect(you).toHaveTextContent("polvera");
    // No row on the home needs an engineer: those wait behind Advanced.
    for (const d of ADVANCED_GROUP.items)
      expect(within(stage).queryByRole("link", { name: new RegExp(`^${d.label}`) })).toBeNull();
  });

  it("gives every destination a scope, and one address each", () => {
    for (const d of ALL_DESTINATIONS) expect(["me", "space", "server"]).toContain(d.scope);
    const to = ALL_DESTINATIONS.map((d) => d.to);
    expect(new Set(to).size).toBe(to.length);
    expect(ACCOUNT_DESTINATION.scope).toBe("me");
  });

  it.each([
    ["budget", "/settings/budgets"],
    ["security", "/settings/security"],
    ["leads and merging", "/settings/leads"],
    ["merging", "/settings/leads"],
    ["programs", "/settings/ai"],
    ["pi", "/settings/ai"],
    ["sign out", "/settings/account"],
    ["spaces", "/settings/spaces"],
  ])("the old word %s still finds its page", (word, to) => {
    const found = ALL_DESTINATIONS.filter((d) =>
      matchesQuery(`${d.label} ${d.gloss} ${d.keywords ?? ""}`.toLowerCase(), word),
    ).map((d) => d.to);
    expect(found).toContain(to);
  });

  // On a phone: on wider screens the settings sidebar is beside each of them, with no Back
  // (contextual-sidebar.test.tsx).
  it.each(SETTINGS_GROUPS.flatMap((g) => g.items).map((d) => [d.label, d.to] as const))(
    "%s opens and Back returns to Settings",
    async (label, to) => {
      const user = userEvent.setup();
      const { router } = renderApp("/settings", { ...polvera, viewport: "phone" });
      const stage = await main();
      await user.click(await within(stage).findByRole("link", { name: new RegExp(`^${label}`) }));
      expect(path(router)).toBe(to);
      await user.click(await within(stage).findByRole("button", { name: "Back" }));
      expect(path(router)).toBe("/settings");
    },
  );
});

describe("shell: back", () => {
  it("opened from a link, Back goes to the screen's parent", async () => {
    const user = userEvent.setup();
    const { router } = renderApp(`/agents/${AGENT.polZine}/edit`, polvera);
    // The editor loads the agent first; wait for it, or the click lands on the loading frame.
    await screen.findByRole("heading", { name: "Edit Zine Editor" });
    await user.click(await screen.findByRole("button", { name: "Back" }));
    expect(path(router)).toBe(`/agents/${AGENT.polZine}`);
    await user.click(await screen.findByRole("button", { name: "Back" }));
    expect(path(router)).toBe("/agents");
    // Its parent is Settings, whose sidebar is beside it on a wide screen: no Back there.
    expect(await h1()).toHaveTextContent("Agents");
    expect(within(await settingsSide()).getByRole("link", { name: "Agents" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });
});

describe("shell: phone or wider", () => {
  it("desktop: the list has a + button, a thread has no Back, a list's action is in the bar", async () => {
    renderApp(`/chat/${threadOf(AGENT.polZine)}`, polvera);
    await screen.findByRole("heading", { level: 1, name: "Zine Editor" });
    expect(within(await roster()).getByRole("button", { name: "New agent" })).not.toHaveClass(
      "polvo-fab",
    );
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });

  it("phone: the list has a floating New agent, a thread has Back to the list", async () => {
    const user = userEvent.setup();
    const { router } = renderApp(`/chat/${threadOf(AGENT.polZine)}`, {
      ...polvera,
      viewport: "phone",
    });
    await screen.findByRole("heading", { level: 1, name: "Zine Editor" });
    expect(within(await roster()).getByRole("button", { name: "New agent" })).toHaveClass(
      "polvo-fab",
    );
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(path(router)).toBe("/");
  });

  it("a screen's primary action is a bar button on desktop and a floating button on a phone", async () => {
    const user = userEvent.setup();
    const desktop = renderApp("/skills", polvera);
    const wide = await within(await main()).findByRole("button", {
      name: "New skill",
    });
    expect(wide).not.toHaveClass("polvo-fab");
    expect(wide.closest(".polvo-screen__actions")).not.toBeNull();
    desktop.unmount();

    const phone = renderApp("/skills", { ...polvera, viewport: "phone" });
    const fab = await within(await main()).findByRole("button", { name: "New skill" });
    expect(fab).toHaveClass("polvo-fab");
    await user.click(fab);
    expect(path(phone.router)).toBe("/skills/new");
  });

  it("marks the frame for CSS: home, and screens that want the whole tablet", async () => {
    const { container, router } = renderApp("/", polvera);
    await h1();
    const shell = () => container.querySelector(".shell")!;
    expect(shell()).toHaveClass("shell--home");
    await router.navigate("/settings");
    await waitFor(() => expect(shell()).not.toHaveClass("shell--home"));
    await router.navigate("/team");
    await waitFor(() => expect(shell()).toHaveClass("shell--focus"));
    await router.navigate("/skills");
    await waitFor(() => expect(shell()).not.toHaveClass("shell--focus"));
  });
});

describe("shell: jump sheet", () => {
  it("opens with Ctrl+K, finds a setting by a word, and Enter goes there", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/", polvera);
    await h1();
    await user.keyboard("{Control>}k{/Control}");
    const sheet = await screen.findByRole("dialog", { name: "Jump to" });
    const box = within(sheet).getByRole("textbox");
    expect(box).toHaveFocus();
    // With nothing typed it is a map: chats and places.
    expect(await within(sheet).findByRole("link", { name: /^Zine Editor/ })).toBeInTheDocument();
    await user.type(box, "spend");
    const links = within(sheet).getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveTextContent("Spending");
    await user.keyboard("{Enter}");
    expect(path(router)).toBe("/settings/budgets");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Jump to" })).toBeNull());
  });

  it("finds a page behind Advanced by its name", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/", polvera);
    await h1();
    await user.keyboard("{Control>}k{/Control}");
    const sheet = await screen.findByRole("dialog", { name: "Jump to" });
    await user.type(within(sheet).getByRole("textbox"), "helpers");
    await user.click(within(sheet).getByRole("link", { name: /^Helpers and merging/ }));
    expect(path(router)).toBe("/settings/leads");
  });

  it("opens from the search button; arrows move through results; nothing found says so", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/settings", polvera);
    // The band (the space, Search) is the same over every place's sidebar.
    await user.click(await within(await settingsSide()).findByRole("button", { name: "Search" }));
    const sheet = await screen.findByRole("dialog", { name: "Jump to" });
    const box = within(sheet).getByRole("textbox");
    await user.type(box, "zzzz");
    expect(within(sheet).getByText('Nothing called "zzzz"')).toBeInTheDocument();
    await user.clear(box);
    await user.type(box, "researcher");
    await user.keyboard("{ArrowDown}");
    expect(within(sheet).getByRole("link", { name: /^Researcher/ })).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(box).toHaveFocus();
    await user.keyboard("{ArrowDown}{Enter}");
    expect(path(router)).toBe(`/chat/${threadOf(AGENT.polResearch)}`);
  });
});

describe("shell: signing out and first run", () => {
  it("signs out from Settings › Your account, then back in", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/settings/account", polvera);
    await user.click(await screen.findByRole("button", { name: /^Sign out/ }));
    await waitFor(() => expect(path(router)).toBe("/sign-in"), { timeout: 3000 });
    expect(await h1()).toHaveTextContent("Welcome back");
    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();

    await user.type(screen.getByLabelText("Email"), "sam@example.com");
    await user.type(screen.getByLabelText("Password"), "correct horse");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(path(router)).toBe("/"), { timeout: 3000 });
    expect(await screen.findByRole("navigation", { name: "Main" })).toBeInTheDocument();
  });

  it("a fresh install goes to /welcome, and setup lands in the main agent's chat", async () => {
    const user = userEvent.setup();
    const server = startMockServer();
    await server.fetch("/api/__mock/fresh-install", { method: "POST" });
    const { router } = mountApp("/automations");
    await waitFor(() => expect(path(router)).toBe("/welcome"), { timeout: 3000 });
    expect(await h1()).toHaveTextContent("Hi, I'm Polvo! First, who are you?");

    // The whole first run lives in test/onboarding.test.tsx; here, the shortest way through.
    await user.type(await screen.findByLabelText("Your name"), "Sam Rivera");
    await user.type(screen.getByLabelText("Email"), "sam@example.com");
    await user.type(screen.getByLabelText("Password"), "correct horse");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    // The main agent as suggested, and nobody on its team.
    await user.click(await screen.findByRole("button", { name: /starts with a team of/ }));
    for (const box of await screen.findAllByRole("checkbox")) await user.click(box);
    await user.click(screen.getByRole("button", { name: "Done" }));
    await user.click(await screen.findByRole("button", { name: "Continue" }));
    // Signed in now, outside the app's frame: say hi, or not.
    await waitFor(() => expect(path(router)).toBe("/start"), { timeout: 3000 });
    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();
    await user.click(await screen.findByRole("button", { name: "Open the chat without sending" }));
    await waitFor(() => expect(path(router)).toMatch(/^\/chat\//), { timeout: 3000 });
    // One chat: the main agent's.
    const chats = await screen.findByRole("complementary", { name: "Chats" });
    expect(await within(chats).findByText("Ori")).toBeInTheDocument();
    expect(within(chats).queryByText("Pixel")).toBeNull();
    expect(screen.getByRole("button", { name: /Space: Sam's space/ })).toBeInTheDocument();
  });

  it("a signed-in owner never sees the auth screens", async () => {
    const { router } = renderApp("/welcome", polvera);
    await waitFor(() => expect(path(router)).toBe("/"), { timeout: 3000 });
    expect(await h1()).toHaveTextContent("polvera");
  });
});
