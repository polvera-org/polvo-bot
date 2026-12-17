import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { AGENT, SPACE } from "../src/mock/fixtures/ids";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { mountApp, renderApp, startMockServer } from "./helpers";

const polvera = { spaceId: SPACE.polvera };
type Server = ReturnType<typeof renderApp>["server"];

async function call<T = unknown>(
  s: Server,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const res = await s.fetch(`/api${path}`, {
    method,
    headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}
const agentNames = async (s: Server) =>
  (await call<{ items: { name: string }[] }>(s, "GET", "/agents")).items.map((a) => a.name);

describe("marketplace", () => {
  it("is a small shelf: first teammates, then three calm groups, one at a time", async () => {
    renderApp("/plugins", polvera);
    expect(await screen.findByRole("heading", { level: 1, name: "Plugins" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Marketplace" })).toBeInTheDocument();
    expect(screen.getByText(/Everything here is free and ships with polvo/)).toBeInTheDocument();
    const first = await screen.findByRole("region", { name: "Good first teammates" });
    for (const n of ["Iza", "Ayan", "Vero", "Mila"])
      expect(within(first).getByText(n)).toBeInTheDocument();
    const groups = screen.getByRole("radiogroup", { name: "What to look at" });
    expect(within(groups).getByRole("radio", { name: /Agents 11/ })).toBeChecked();
    expect(within(groups).getByRole("radio", { name: /Skills 22/ })).toBeInTheDocument();
    expect(within(groups).getByRole("radio", { name: /Routines 7/ })).toBeInTheDocument();
    // eleven agents: a search box earns its place; see the skills group for a long one
    // (the page's own: the settings sidebar beside it has one too)
    expect(within(screen.getByRole("main")).getByRole("searchbox")).toBeInTheDocument();
    // already added says so quietly, instead of offering to add again
    const shelf = screen.getByRole("region", { name: "Ready-made agents" });
    const researcher = within(shelf).getByText("Researcher").closest(".mk-row") as HTMLElement;
    expect(within(researcher).getByText("Added")).toBeInTheDocument();
    expect(within(researcher).queryByRole("button")).toBeNull();
    // an entry that needs an add-on that is off says so and does not offer Add
    const triage = within(shelf).getByText("Support Triage").closest(".mk-row") as HTMLElement;
    expect(within(triage).getByText("Needs Slack")).toBeInTheDocument();
    expect(within(triage).queryByRole("button")).toBeNull();
  });

  it("switches group without losing the page, with a routine's trigger in its line", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/plugins", polvera);
    await user.click(await screen.findByRole("radio", { name: /Routines/ }));
    expect(router.state.location.search).toBe("?show=routines");
    const shelf = await screen.findByRole("region", { name: "Ready-made routines" });
    expect(within(shelf).getByText("Morning summary")).toBeInTheDocument();
    expect(within(shelf).getByText(/Weekdays at 8/)).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: /Skills/ }));
    expect(
      within(await screen.findByRole("region", { name: "Ready-made skills" })).getByText(
        "Define done",
      ),
    ).toBeInTheDocument();
  });

  it("adds one with a tap, shows the moment, and Undo takes it back", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/plugins", polvera);
    await user.click(await screen.findByRole("button", { name: "Add Ayan" }));
    const moment = await screen.findByRole("status", { name: "Added" });
    expect(moment).toHaveTextContent("Ayan joins your team.");
    expect(within(moment).getByRole("button", { name: "Say hello to Ayan" })).toBeInTheDocument();
    expect(await agentNames(server)).toContain("Ayan");
    // the row now says Added instead of offering Add
    const row = screen.getByText("Ayan", { selector: "a" }).closest(".mk-row") as HTMLElement;
    expect(within(row).getByText("Added")).toBeInTheDocument();
    await user.click(within(moment).getByRole("button", { name: "Undo" }));
    await waitFor(async () => expect(await agentNames(server)).not.toContain("Ayan"));
    expect(await screen.findByRole("button", { name: "Add Ayan" })).toBeInTheDocument();
  });

  it("adds several first teammates and offers who may hand work to whom, unticked", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/plugins", polvera);
    // The catalog's team is hub and spoke: its lines start at the main agent, so add it first.
    await call(server, "POST", "/market/core%2Flead/install");
    const first = await screen.findByRole("region", { name: "Good first teammates" });
    expect(within(first).queryByRole("checkbox", { name: /hand work to each other/ })).toBeNull();
    expect(within(first).getByRole("button", { name: "Pick who to add" })).toBeDisabled();
    await user.click(within(first).getByRole("checkbox", { name: /Iza/ }));
    await user.click(within(first).getByRole("checkbox", { name: /Mila/ }));
    const team = within(first).getByRole("checkbox", { name: /hand work to each other/ });
    expect(team).not.toBeChecked();
    expect(first).toHaveTextContent("Ori can hand work to Iza and Mila.");
    await user.click(team);
    await user.click(within(first).getByRole("button", { name: "Add 2 teammates" }));
    const moment = await screen.findByRole("status", { name: "Added" });
    expect(moment).toHaveTextContent("Iza and Mila join your team.");
    expect(moment).toHaveTextContent("They can hand work to each other now.");
    const agents = (await call<{ items: { id: string; name: string }[] }>(server, "GET", "/agents"))
      .items;
    const id = (n: string) => agents.find((a) => a.name === n)?.id;
    const edges = (
      await call<{ items: { fromAgentId: string; toAgentId: string }[] }>(
        server,
        "GET",
        "/team/edges",
      )
    ).items;
    expect(edges.some((e) => e.fromAgentId === id("Ori") && e.toAgentId === id("Mila"))).toBe(true);
  });

  it("does not make team lines when the box stays unticked", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/plugins", polvera);
    await call(server, "POST", "/market/core%2Flead/install");
    const first = await screen.findByRole("region", { name: "Good first teammates" });
    await user.click(within(first).getByRole("checkbox", { name: /Iza/ }));
    await user.click(within(first).getByRole("checkbox", { name: /Mila/ }));
    const before = (await call<{ items: unknown[] }>(server, "GET", "/team/edges")).items.length;
    await user.click(within(first).getByRole("button", { name: "Add 2 teammates" }));
    await screen.findByRole("status", { name: "Added" });
    expect((await call<{ items: unknown[] }>(server, "GET", "/team/edges")).items.length).toBe(
      before,
    );
  });

  it("shows a long group's search, and finds by a word", async () => {
    const user = userEvent.setup();
    renderApp("/plugins?show=skills", polvera);
    const box = await screen.findByRole("searchbox", { name: "Search skills" });
    await user.type(box, "changelog");
    const shelf = screen.getByRole("region", { name: "Ready-made skills" });
    expect(within(shelf).getAllByText("Write a changelog").length).toBeGreaterThan(0);
    expect(within(shelf).queryByText("Define done")).toBeNull();
    await user.clear(box);
    await user.type(box, "zzzz");
    expect(await screen.findByText("No skill matches that")).toBeInTheDocument();
  });

  it("tells when everything is added, and when a failure happens it keeps the page and offers Try again", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/plugins", polvera);
    await call(server, "POST", "/market/demo", { scenario: "add-fails" });
    await user.click(await screen.findByRole("button", { name: "Add Noor" }));
    expect(await screen.findByText("Couldn't add Noor")).toBeInTheDocument();
    expect(screen.getByText(/Nothing was added/)).toBeInTheDocument();
    expect(await agentNames(server)).not.toContain("Noor");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("status", { name: "Added" })).toHaveTextContent(
      "Noor joins your team.",
    );
  });

  it("reaches every demo state from the page", async () => {
    const user = userEvent.setup();
    renderApp("/plugins", polvera);
    await user.click(await screen.findByRole("button", { name: "Demo states" }));
    await user.click(screen.getByRole("button", { name: "Everything added" }));
    expect(await screen.findByText(/You have everything on this shelf/)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Good first teammates" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Mila has a newer version" }));
    const updates = await screen.findByRole("region", { name: "A newer version is available" });
    expect(within(updates).getByText("Mila")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Nothing added yet" }));
    expect(await screen.findByRole("region", { name: "Good first teammates" })).toBeInTheDocument();
  });
});

describe("the marketplace is a section of the Plugins page", () => {
  const main = () => within(screen.getByRole("main"));

  it("sits under Installed, and nothing on the page links away to a marketplace", async () => {
    renderApp("/plugins", polvera);
    const installed = await screen.findByRole("region", { name: "Installed" });
    const market = await screen.findByRole("region", { name: "Marketplace" });
    // Installed comes first, then the shelf below it.
    expect(
      installed.compareDocumentPosition(market) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(within(market).getByRole("region", { name: "Ready-made agents" })).toBeInTheDocument();
    for (const link of main().getAllByRole("link"))
      expect(link.getAttribute("href") ?? "").not.toMatch(/^\/market/);
  });

  it("has no Marketplace row in Settings: Plugins is the one way in", async () => {
    renderApp("/settings", polvera);
    const plugins = await within(await screen.findByRole("main")).findByRole("link", {
      name: /^Plugins/,
    });
    expect(plugins).toHaveAttribute("href", "/plugins");
    expect(plugins).toHaveTextContent("ready-made agents, skills and routines");
    expect(main().queryByRole("link", { name: /^Marketplace/ })).toBeNull();
  });

  it("takes an old /market link to the Plugins page, on the same group", async () => {
    const { router } = renderApp("/market?show=skills", polvera);
    await waitFor(() => expect(router.state.location.pathname).toBe("/plugins"));
    expect(router.state.location.search).toBe("?show=skills");
    expect(await screen.findByRole("region", { name: "Ready-made skills" })).toBeInTheDocument();
  });

  it("takes an old listing link to the listing's new address", async () => {
    const { router } = renderApp("/market/core/sweep", polvera);
    await waitFor(() => expect(router.state.location.pathname).toBe("/plugins/catalog/core/sweep"));
    expect(await screen.findByRole("heading", { level: 1, name: "Sweep" })).toBeInTheDocument();
  });

  it("takes the bare catalog address to the Plugins page", async () => {
    const { router } = renderApp("/plugins/catalog", polvera);
    await waitFor(() => expect(router.state.location.pathname).toBe("/plugins"));
    expect(await screen.findByRole("region", { name: "Marketplace" })).toBeInTheDocument();
  });

  it("does not scroll when the address names no group of the shelf", async () => {
    const seen: Element[] = [];
    const spy = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
      this: Element,
    ) {
      seen.push(this);
    });
    try {
      renderApp("/plugins", polvera);
      await screen.findByRole("region", { name: "Ready-made agents" });
      await screen.findByRole("region", { name: "Installed" });
      expect(seen.filter((e) => e.id === "marketplace")).toHaveLength(0);
    } finally {
      spy.mockRestore();
    }
  });

  it("scrolls to the shelf once both lists have loaded when the link names a group", async () => {
    const seen: Element[] = [];
    const spy = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
      this: Element,
    ) {
      seen.push(this);
    });
    try {
      const user = userEvent.setup();
      renderApp("/plugins?show=routines", polvera);
      await screen.findByRole("region", { name: "Ready-made routines" });
      await waitFor(() => expect(seen.filter((e) => e.id === "marketplace")).toHaveLength(1));
      // switching group afterwards does not scroll again
      await user.click(screen.getByRole("radio", { name: /Skills/ }));
      await screen.findByRole("region", { name: "Ready-made skills" });
      expect(seen.filter((e) => e.id === "marketplace")).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("goes back from a listing to its group of the shelf", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/plugins/catalog/core/define-done", polvera);
    await screen.findByRole("heading", { level: 1, name: "Define done" });
    await user.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/plugins"));
    expect(router.state.location.search).toBe("?show=skills");
  });

  it("adds a ready-made agent from the Plugins page", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/plugins", polvera);
    const shelf = await screen.findByRole("region", { name: "Ready-made agents" });
    await user.click(within(shelf).getByRole("button", { name: "Add Noor" }));
    expect(await screen.findByRole("status", { name: "Added" })).toHaveTextContent(
      "Noor joins your team.",
    );
    expect(await agentNames(server)).toContain("Noor");
  });
});

describe("the marketplace in direction A", () => {
  const face = (el: Element | null) =>
    el?.querySelector<HTMLElement>(".polvo-agent-avatar") ?? null;

  it("draws each agent in its own look, and a skill as an icon with no face", async () => {
    const user = userEvent.setup();
    renderApp("/plugins", polvera);
    const shelf = await screen.findByRole("region", { name: "Ready-made agents" });
    const rowOf = (name: string) =>
      within(shelf).getByText(name, { selector: "a" }).closest(".mk-row");
    expect(face(rowOf("Ayan"))).toHaveAttribute("data-color", "moss");
    expect(face(rowOf("Noor"))).toHaveAttribute("data-color", "lilac");
    const first = screen.getByRole("region", { name: "Good first teammates" });
    const iza = within(first).getByRole("checkbox", { name: /Iza/ });
    const izaFace = () => face(iza.closest(".mk-pick"));
    expect(izaFace()).toHaveAttribute("data-color", "clay");
    expect(izaFace()).toHaveAttribute("data-expression", "idle");
    // the one you pick looks pleased
    await user.click(iza);
    expect(izaFace()).toHaveAttribute("data-expression", "happy");
    await user.click(screen.getByRole("radio", { name: /Skills/ }));
    const skills = await screen.findByRole("region", { name: "Ready-made skills" });
    const skill = within(skills).getByText("Define done", { selector: "a" }).closest(".mk-row");
    expect(face(skill)).toBeNull();
    expect(skill?.querySelector("svg")).not.toBeNull();
  });

  it("welcomes a new teammate with a smile, and saying hello is the sky button", async () => {
    const user = userEvent.setup();
    renderApp("/plugins", polvera);
    await user.click(await screen.findByRole("button", { name: "Add Ayan" }));
    const moment = await screen.findByRole("status", { name: "Added" });
    const bram = within(moment).getByRole("img", { name: "Ayan" });
    expect(bram).toHaveAttribute("data-color", "moss");
    expect(bram).toHaveAttribute("data-expression", "happy");
    expect(within(moment).getByRole("button", { name: "Say hello to Ayan" })).toHaveClass(
      "polvo-button--sky",
    );
  });

  it("has Polvo report a skill as done in a space with no main agent, since a skill has no face", async () => {
    const user = userEvent.setup();
    const server = startMockServer();
    setActiveSpaceId(SPACE.polvera);
    // The demo's only agent with Can lead would be the main agent: switch it off.
    await server.fetch(`/api/agents/${AGENT.polLesson}`, {
      method: "PATCH",
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      body: JSON.stringify({ canLead: false }),
    });
    mountApp("/plugins?show=skills");
    await user.click(await screen.findByRole("button", { name: "Add Define done" }));
    const moment = await screen.findByRole("status", { name: "Added" });
    expect(face(moment)).toHaveAttribute("data-color", "lagoon");
    expect(face(moment)).toHaveAttribute("data-state", "done");
    expect(within(moment).queryByRole("button", { name: /Say hello/ })).toBeNull();
  });

  it("opens an agent's listing with the agent itself, which smiles once it is added", async () => {
    const user = userEvent.setup();
    renderApp("/plugins/catalog/core/sweep", polvera);
    await screen.findByRole("heading", { level: 1, name: "Sweep" });
    const hero = () => face(document.querySelector(".mk-hero"));
    expect(hero()).toHaveAttribute("data-color", "oat");
    expect(hero()).toHaveAttribute("data-expression", "idle");
    await user.click(screen.getByRole("button", { name: "Add Sweep to polvera" }));
    const moment = await screen.findByRole("status", { name: "Added" });
    expect(hero()).toHaveAttribute("data-expression", "happy");
    // the big picture does the smiling: the moment is words only
    expect(face(moment)).toBeNull();
  });

  it("keeps the mascot off the surfaces where you say yes", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/plugins/catalog/core/juno", polvera);
    await call(server, "POST", "/market/demo", { scenario: "some" });
    await user.click(await screen.findByRole("button", { name: /Take Iza out of polvera/ }));
    const dialog = await screen.findByRole("dialog");
    expect(face(dialog)).toBeNull();
    expect(dialog.querySelector(".polvo-character")).toBeNull();
  });
});

describe("a listing", () => {
  it("promises exactly what adding puts in the space, then one button", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/plugins/catalog/core/bram", polvera);
    expect(await screen.findByRole("heading", { level: 1, name: "Ayan" })).toBeInTheDocument();
    const promise = await screen.findByRole("region", { name: "What adding it does" });
    expect(
      within(promise).getByRole("heading", { name: "Adding this puts the following in polvera" }),
    ).toBeInTheDocument();
    for (const n of [
      "Ayan",
      "Make a code change",
      "Find the root cause",
      "Keep memory tidy",
      "No fluff",
    ])
      expect(within(promise).getByText(n)).toBeInTheDocument();
    expect(promise).toHaveTextContent("This agent, and 4 skills.");
    expect(within(promise).getAllByText("New")).toHaveLength(5);
    // how it behaves, the first message, the instructions behind a disclosure
    expect(screen.getByText("Asks first")).toBeInTheDocument();
    expect(
      screen.getByText(/Suggested limits: .*3[.,]00.* for one task and .*25[.,]00.* a week/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Hi Ayan\. Tell me in a few lines what you can build or fix/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/You are Ayan, the builder/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Read Ayan's instructions" }));
    expect(await screen.findByText(/You are Ayan, the builder/)).toBeInTheDocument();
    // nothing is added until the button
    expect(await agentNames(server)).not.toContain("Ayan");
    await user.click(screen.getByRole("button", { name: "Add Ayan to polvera" }));
    const moment = await screen.findByRole("status", { name: "Added" });
    expect(moment).toHaveTextContent("Ayan joins your team.");
    expect(moment).toHaveTextContent("4 skills came along");
    expect(await agentNames(server)).toContain("Ayan");
    // now it says it is in the space, and the button is gone
    expect(await screen.findByRole("region", { name: "In polvera" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Add Ayan/ })).toBeNull();
  });

  it("says which of the extras you already have", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/plugins/catalog/core/scout", polvera);
    await call(server, "POST", "/market/core%2Fjuno/install");
    const promise = await screen.findByRole("region", { name: "What adding it does" });
    expect(await within(promise).findByText("You already have it")).toBeInTheDocument();
    expect(promise).toHaveTextContent("This agent, and 4 skills, one of which you already have.");
    await user.click(screen.getByRole("button", { name: "Add Mila to polvera" }));
    await screen.findByRole("status", { name: "Added" });
  });

  it("shows a skill as a document an agent will read", async () => {
    renderApp("/plugins/catalog/core/define-done", polvera);
    expect(
      await screen.findByRole("heading", { level: 1, name: "Define done" }),
    ).toBeInTheDocument();
    expect(screen.getByText("An agent sees this line first")).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Steps" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add this skill to polvera" })).toBeInTheDocument();
  });

  it("shows a routine as a sentence and a small picture of its steps, switched off", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/plugins/catalog/core/morning-summary", polvera);
    expect(
      await screen.findByRole("heading", { level: 1, name: "Morning summary" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Every weekday at 08:00/)).toBeInTheDocument();
    const steps = screen.getByRole("list", { name: "Steps in order" });
    // The routine asks the space's main agent (Lesson Writer in Polvera), named once it is known.
    await waitFor(() =>
      expect(
        within(steps)
          .getAllByRole("listitem")
          .map((li) => li.textContent),
      ).toEqual([
        "Weekdays at 8Starts on a schedule",
        "Ask your main agentAsks Lesson Writer, your main agent",
        "Post the summaryPosts it in this routine's thread",
      ]),
    );
    const promise = screen.getByRole("region", { name: "What adding it does" });
    expect(promise).toHaveTextContent("Routine, switched off until you turn it on");
    await user.click(screen.getByRole("button", { name: "Add this routine to polvera" }));
    const moment = await screen.findByRole("status", { name: "Added" });
    expect(moment).toHaveTextContent("Morning summary is in Automations.");
    expect(
      within(moment).getByRole("button", { name: "Open it to switch it on" }),
    ).toBeInTheDocument();
    const auto = (
      await call<{ items: { name: string; enabled: boolean }[] }>(server, "GET", "/automations")
    ).items.find((a) => a.name === "Morning summary");
    expect(auto?.enabled).toBe(false);
  });

  it("lets you switch on a plugin it needs without leaving the page", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/plugins/catalog/agent.support-triage", polvera);
    expect(await screen.findByText("Needs Slack, which is switched off")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add Support Triage to polvera" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Switch on Slack" }));
    expect(await screen.findByRole("region", { name: "In polvera" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/plugins/catalog/agent.support-triage");
  });

  it("walks the update: look, warning when you changed it, a copy offered, then done", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/plugins/catalog/core/house-voice", polvera);
    await call(server, "POST", "/market/demo", { scenario: "edited-update" });
    expect(await screen.findByText("A newer version is available")).toBeInTheDocument();
    expect(
      screen.getByText(/You changed your copy, so taking the new one would replace your changes/),
    ).toBeInTheDocument();
    expect(screen.getByText("You changed it")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Look at version 5" }));
    const sheet = await screen.findByRole("dialog", {
      name: "Take version 5 of Write in the house voice?",
    });
    expect(within(sheet).getByText("You changed your copy")).toBeInTheDocument();
    const copy = within(sheet).getByRole("checkbox", { name: "Keep my version as a copy" });
    expect(copy).toBeChecked();
    await user.click(within(sheet).getByRole("button", { name: "Replace mine" }));
    await waitFor(() => expect(screen.queryByText("A newer version is available")).toBeNull());
    const skills = (await call<{ items: { name: string }[] }>(server, "GET", "/skills")).items.map(
      (s) => s.name,
    );
    expect(skills).toContain("house-voice-my-version");
  });

  it("lets you keep yours, and remembers", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/plugins/catalog/core/scout", polvera);
    await call(server, "POST", "/market/demo", { scenario: "update" });
    await screen.findByText("A newer version is available");
    expect(
      screen.getByText(/You haven't changed yours, so nothing of yours would be lost/),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Keep mine" }));
    expect(screen.queryByText("A newer version is available")).toBeNull();
    expect(screen.getByText(/You are keeping yours/)).toBeInTheDocument();
  });

  it("takes an added entry out only after saying what goes and what stays", async () => {
    const user = userEvent.setup();
    const { server, router } = renderApp("/plugins/catalog/core/juno", polvera);
    await call(server, "POST", "/market/demo", { scenario: "some" });
    await user.click(await screen.findByRole("button", { name: /Take Iza out of polvera/ }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("What goes");
    expect(dialog).toHaveTextContent("Iza, and your conversation with it");
    expect(dialog).toHaveTextContent("What stays");
    expect(dialog).toHaveTextContent("Its skills stay in Skills");
    expect(await agentNames(server)).toContain("Iza");
    await user.click(within(dialog).getByRole("button", { name: "Take out" }));
    await waitFor(async () => expect(await agentNames(server)).not.toContain("Iza"));
    expect(router.state.location.pathname).toBe("/plugins/catalog/core/juno");
    expect(await screen.findByRole("button", { name: "Add Iza to polvera" })).toBeInTheDocument();
  });

  it("says plainly when the link is not on the shelf", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/plugins/catalog/core/nope", polvera);
    expect(await screen.findByText("That isn't on the shelf")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back to the marketplace" }));
    expect(router.state.location.pathname).toBe("/plugins");
    expect(router.state.location.search).toBe("?show=agents");
  });

  it("lets other screens link to a listing by its plain id", async () => {
    renderApp("/plugins/catalog/skill.research-digest", polvera);
    expect(
      await screen.findByRole("heading", { level: 1, name: "Research digest" }),
    ).toBeInTheDocument();
    expect(await screen.findByText("You changed it")).toBeInTheDocument();
  });
});
