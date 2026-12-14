import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { setHelperAvailable } from "../src/mock/domains/agentHelp";
import { AGENT, SPACE } from "../src/mock/fixtures/ids";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { clickToEnd, mountApp, renderApp, startMockServer, warmMarkdownEditor } from "./helpers";

beforeAll(warmMarkdownEditor);

const polvera = { spaceId: SPACE.polvera };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

afterEach(() => setHelperAvailable(true));

async function fillBasics(user: ReturnType<typeof userEvent.setup>, name: string, job: string) {
  await user.type(await screen.findByRole("textbox", { name: "Name" }), name);
  await user.type(screen.getByRole("textbox", { name: "What is it for?" }), job);
}

/** The instructions field: a markdown editor, which shows the text formatted. */
const instructions = () => screen.findByRole("textbox", { name: "Instructions" });
const instructionsText = async () => (await instructions()).textContent;
async function typeInstructions(user: ReturnType<typeof userEvent.setup>, text: string) {
  await clickToEnd(user, await instructions());
  await user.keyboard(text);
}

describe("agent editor: new agent", () => {
  it("a name and a sentence make a good agent, then you are in its chat", async () => {
    const user = userEvent.setup();
    const { router, server } = renderApp("/agents/new", polvera);
    await fillBasics(user, "Scribe", "Keeps the meeting notes tidy");
    expect(screen.getByTestId("agent-caption")).toHaveTextContent(
      "I'm Scribe. Keeps the meeting notes tidy.",
    );
    expect(await instructionsText()).toBe("");

    await user.click(screen.getByRole("button", { name: "Create Scribe" }));
    await user.click(await screen.findByRole("button", { name: "Say hello" }, { timeout: 3000 }));

    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/chat\//));
    const res = await server.fetch("/api/agents", { headers: { "x-space-id": SPACE.polvera } });
    const made = (
      (await res.json()) as {
        items: { name: string; instructions: string; job: string; avatarSeed: string | null }[];
      }
    ).items.find((a) => a.name === "Scribe");
    expect(made?.job).toBe("Keeps the meeting notes tidy");
    expect(made?.instructions).toMatch(/You are Scribe/);
    expect(made?.avatarSeed).toBeTruthy();
  });

  it("asks for what is missing, next to the field", async () => {
    const user = userEvent.setup();
    renderApp("/agents/new", polvera);
    await user.click(await screen.findByRole("button", { name: "Create agent" }));
    expect(await screen.findByText(/Give it a name/)).toBeInTheDocument();
    expect(screen.getByText(/Say in one sentence/)).toBeInTheDocument();
  });

  it("refuses a name that is taken", async () => {
    const user = userEvent.setup();
    renderApp("/agents/new", polvera);
    await fillBasics(user, "researcher", "Does research");
    await user.click(screen.getByRole("button", { name: "Create researcher" }));
    expect(await screen.findByText(/already have an agent with that name/)).toBeInTheDocument();
  });

  it("keeps Advanced closed, with the engine up top and tools only inside it", async () => {
    const user = userEvent.setup();
    renderApp("/agents/new", polvera);
    await screen.findByRole("textbox", { name: "Name" });
    expect(screen.queryByText("What it thinks with")).toBeNull();
    expect(screen.queryByText("Read files")).toBeNull();
    // The engine is first on the page, outside Advanced, and not twice.
    expect(screen.getAllByText("Let polvo choose").length).toBeGreaterThan(0);
    expect(screen.getAllByRole("combobox", { name: "Engine" })).toHaveLength(1);
    expect(screen.queryByText("Program")).toBeNull();
    await user.click(screen.getByRole("button", { name: /Advanced/ }));
    expect(screen.queryByText("What it thinks with")).toBeNull();
    expect(screen.getAllByRole("combobox", { name: "Engine" })).toHaveLength(1);
    expect(await screen.findByText("Read files")).toBeInTheDocument();
    // Keys reach it through polvo's tools and proxy; it never holds one (#330, #393).
    expect(screen.getByText(/It never sees the secret itself/)).toBeInTheDocument();
  });

  it("a look from the strip or Randomize changes the drawn look", async () => {
    const user = userEvent.setup();
    renderApp("/agents/new", polvera);
    await screen.findByRole("textbox", { name: "Name" });
    const looks = screen.getByRole("group", { name: "Pick a look" });
    const chosen = () => within(looks).getAllByRole("button", { pressed: true });
    expect(chosen()).toHaveLength(1);
    const seedField = screen.getByRole("textbox", { name: "Look seed" });
    // A new agent starts on a random seed, so naming it never changes its look.
    const first = (seedField as HTMLInputElement).value;
    expect(first).toMatch(/^[a-z0-9]{8}$/);
    await user.type(screen.getByRole("textbox", { name: "Name" }), "Night Owl");
    expect(seedField).toHaveValue(first);

    await user.click(within(looks).getByRole("button", { name: /^Look 2/ }));
    expect(within(looks).getByRole("button", { name: /^Look 2: / })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(seedField).not.toHaveValue(first);

    await user.click(screen.getByRole("button", { name: "Randomize" }));
    const rolled = (seedField as HTMLInputElement).value;
    expect(rolled).toMatch(/^[a-z0-9]{8}$/);
    expect(screen.getByTestId("agent-character")).toHaveAttribute("data-seed", rolled);
  });

  it("a typed seed draws its character live; Reset goes back to the name", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/agents/new", polvera);
    await fillBasics(user, "Night Owl", "Watches the logs");
    const seedField = screen.getByRole("textbox", { name: "Look seed" });
    await user.clear(seedField);
    await user.type(seedField, "Polvo");
    // normalised, so "Polvo" is the lagoon octopus, Polvo itself
    expect(screen.getByTestId("agent-character")).toHaveAttribute("data-seed", "polvo");
    expect(screen.getByRole("img", { name: "Night Owl: Polvo's own" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Reset to name" }));
    expect(seedField).toHaveValue("night-owl");
    expect(screen.getByRole("button", { name: "Reset to name" })).toBeDisabled();

    await user.clear(seedField);
    await user.type(seedField, "!!!");
    await user.click(screen.getByRole("button", { name: "Create Night Owl" }));
    expect(await screen.findByText(/Use at least one letter or digit/)).toBeInTheDocument();

    await user.clear(seedField);
    await user.type(seedField, "Moon Moth");
    await user.click(screen.getByRole("button", { name: "Create Night Owl" }));
    await screen.findByRole("button", { name: "Say hello" }, { timeout: 3000 });
    const res = await server.fetch("/api/agents", { headers: { "x-space-id": SPACE.polvera } });
    const made = (
      (await res.json()) as { items: { name: string; avatarSeed: string | null }[] }
    ).items.find((a) => a.name === "Night Owl");
    expect(made?.avatarSeed).toBe("moon-moth");
  });

  it("traits write a line into the instructions and take it out again", async () => {
    const user = userEvent.setup();
    renderApp("/agents/new", polvera);
    await screen.findByRole("textbox", { name: "Name" });
    await user.click(screen.getByRole("button", { name: "Warm" }));
    expect(await instructionsText()).toContain("Keep a warm, encouraging tone.");
    expect(
      screen.getByText("Friendly and encouraging, like a good colleague."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Warm" }));
    expect(await instructionsText()).toBe("");
  });
});

describe("agent editor: writing help", () => {
  it("drafts as a suggestion and never overwrites until accepted", async () => {
    const user = userEvent.setup();
    renderApp("/agents/new", polvera);
    await fillBasics(user, "Scribe", "Keeps the notes tidy");
    await typeInstructions(user, "My own words.");
    await user.click(screen.getByRole("button", { name: "Write it for me" }));
    const card = await screen.findByRole("group", { name: "Suggestion" }, { timeout: 3000 });
    expect(await instructionsText()).toBe("My own words.");

    await user.click(within(card).getByRole("button", { name: "Not this" }));
    expect(await instructionsText()).toBe("My own words.");

    await user.click(screen.getByRole("button", { name: "Write it for me" }));
    const again = await screen.findByRole("group", { name: "Suggestion" }, { timeout: 3000 });
    await user.click(within(again).getByRole("button", { name: "Use this instead" }));
    expect(await instructionsText()).toMatch(/You are Scribe/);

    // Undo is offered.
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    expect(await instructionsText()).toBe("My own words.");
  });

  it("revises on a short request", async () => {
    const user = userEvent.setup();
    renderApp(`/agents/${AGENT.polZine}/edit`, polvera);
    await screen.findByRole("textbox", { name: "Instructions" });
    await user.click(screen.getByRole("button", { name: "Change it" }));
    await user.type(
      screen.getByRole("textbox", { name: "What should change?" }),
      "add a rule about tone",
    );
    await user.click(screen.getByRole("button", { name: "Suggest a change" }));
    const card = await screen.findByRole("group", { name: "Suggestion" }, { timeout: 3000 });
    expect(within(card).getByText(/Tone/)).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Use this instead" }));
    expect(
      within(await instructions()).getByRole("heading", { level: 2, name: /Tone/ }),
    ).toBeInTheDocument();
  });

  it("copes when the writing help is off: nothing lost, a hand-written way on", async () => {
    setHelperAvailable(false);
    const user = userEvent.setup();
    renderApp("/agents/new", polvera);
    await fillBasics(user, "Scribe", "Keeps the notes tidy");
    await typeInstructions(user, "Mine.");
    await user.click(screen.getByRole("button", { name: "Write it for me" }));
    expect(
      await screen.findByText("Writing help isn't switched on here", {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(await instructionsText()).toBe("Mine.");
    await user.click(screen.getByRole("button", { name: "Use an outline" }));
    const card = await screen.findByRole("group", { name: "Suggestion" });
    await user.click(within(card).getByRole("button", { name: "Use this instead" }));
    expect(await instructionsText()).toMatch(/You are Scribe/);
  });

  it("still creates a good agent when the help is off and the instructions were left empty", async () => {
    setHelperAvailable(false);
    const user = userEvent.setup();
    const { server } = renderApp("/agents/new", polvera);
    await fillBasics(user, "Scribe", "Keeps the notes tidy");
    await user.click(screen.getByRole("button", { name: "Create Scribe" }));
    await screen.findByRole("button", { name: "Say hello" }, { timeout: 3000 });
    const res = await server.fetch("/api/agents", { headers: { "x-space-id": SPACE.polvera } });
    const items = ((await res.json()) as { items: { name: string; instructions: string }[] }).items;
    expect(items.find((a) => a.name === "Scribe")?.instructions).toMatch(/You are Scribe/);
  });
});

describe("agent editor: drafts and leaving", () => {
  it("restores a half-made agent after leaving the screen", async () => {
    const user = userEvent.setup();
    const { unmount } = renderApp("/agents/new", polvera);
    await fillBasics(user, "Scribe", "Keeps the notes tidy");
    await wait(450);
    unmount();

    mountApp("/agents/new");
    expect(await screen.findByText("Picked up where you left off")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Scribe");
    await user.click(screen.getByRole("button", { name: "Start over" }));
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("");
  });

  it("asks before leaving unsaved work, and can keep the draft or throw it away", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/agents/new", polvera);
    await fillBasics(user, "Scribe", "Keeps the notes tidy");
    await user.click(screen.getByRole("button", { name: "Back" }));
    const dialog = await screen.findByRole("dialog", { name: "Leave this agent half-made?" });
    expect(router.state.location.pathname).toBe("/agents/new");

    await user.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Scribe");

    await user.click(screen.getByRole("button", { name: "Back" }));
    await user.click(await screen.findByRole("button", { name: "Throw the draft away" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/agents"));
  });

  it("goes to write a skill and attaches it when you come back", async () => {
    const user = userEvent.setup();
    const { router, server, queryClient } = renderApp("/agents/new", polvera);
    await fillBasics(user, "Scribe", "Keeps the notes tidy");
    await user.click(screen.getByRole("button", { name: "Add a skill" }));
    await user.click(await screen.findByRole("button", { name: "Write a new skill" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/skills/new"));

    // The skill is written elsewhere…
    const created = await server.fetch("/api/skills", {
      method: "POST",
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      body: JSON.stringify({ name: "meeting-notes", description: "Tidy notes", body: "x" }),
    });
    expect(created.status).toBe(201);
    await queryClient.invalidateQueries(); // what the skill editor's save does

    // …and the half-made agent is still there on return, with the skill attached.
    await router.navigate("/agents/new");
    expect(await screen.findByRole("textbox", { name: "Name" })).toHaveValue("Scribe");
    expect(await screen.findByText("Meeting notes")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove Meeting notes" })).toBeInTheDocument();
  });

  it("asks before a back gesture right after typing in long instructions, and keeps the keys", async () => {
    // Long instructions are written back once typing pauses; a back swipe gives no blur first.
    const long = Array.from({ length: 400 }, (_, i) => `Rule ${i}: keep it short.`).join("\n\n");
    const user = userEvent.setup();
    const { router, server, queryClient } = renderApp("/agents", polvera);
    const res = await server.fetch(`/api/agents/${AGENT.polZine}`, {
      method: "PATCH",
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      body: JSON.stringify({ instructions: long }),
    });
    expect(res.status).toBe(200);
    await queryClient.invalidateQueries();
    await act(() => router.navigate(`/agents/${AGENT.polZine}/edit`));

    await typeInstructions(user, "!");
    await act(() => router.navigate(-1));
    const dialog = await screen.findByRole("dialog", { name: "Leave without saving?" });
    expect(router.state.location.pathname).toBe(`/agents/${AGENT.polZine}/edit`);

    await user.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await instructionsText()).toMatch(/Rule 399: keep it short\.!$/);
    expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();
  });
});

describe("agent editor: editing", () => {
  it("renaming keeps the look; a new seed is saved and listed as a change", async () => {
    const user = userEvent.setup();
    const { router, server } = renderApp(`/agents/${AGENT.polZine}/edit`, polvera);
    await screen.findByRole("heading", { level: 1, name: "Edit Zine Editor" });
    const seedField = screen.getByRole("textbox", { name: "Look seed" });
    const before = (seedField as HTMLInputElement).value;
    expect(before).toBeTruthy();
    const name = screen.getByRole("textbox", { name: "Name" });
    await user.clear(name);
    await user.type(name, "Zine Maker");
    expect(seedField).toHaveValue(before);

    await user.click(screen.getByRole("button", { name: "Randomize" }));
    const after = (seedField as HTMLInputElement).value;
    expect(after).not.toBe(before);
    await user.click(await screen.findByRole("button", { name: /2 changes/ }));
    const sheet = await screen.findByRole("dialog", { name: "What you changed" });
    expect(within(sheet).getByText("Look")).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Back to editing" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/agents/${AGENT.polZine}`));
    const res = await server.fetch(`/api/agents/${AGENT.polZine}`, {
      headers: { "x-space-id": SPACE.polvera },
    });
    expect(await res.json()).toMatchObject({ name: "Zine Maker", avatarSeed: after });
  });

  it("an emptied seed field draws and saves the slug, not the new name", async () => {
    const user = userEvent.setup();
    const { router, server } = renderApp(`/agents/${AGENT.polZine}/edit`, polvera);
    await screen.findByRole("heading", { level: 1, name: "Edit Zine Editor" });
    const read = async () =>
      (await (
        await server.fetch(`/api/agents/${AGENT.polZine}`, { headers: { "x-space-id": SPACE.polvera } })
      ).json()) as { slug: string; avatarSeed: string | null };
    const { slug } = await read();
    const name = screen.getByRole("textbox", { name: "Name" });
    await user.clear(name);
    await user.type(name, "Night Owl");
    const seedField = screen.getByRole("textbox", { name: "Look seed" });
    await user.click(screen.getByRole("button", { name: "Randomize" }));
    await user.clear(seedField);
    expect(seedField).toHaveAttribute("placeholder", slug);
    expect(screen.getByTestId("agent-character")).toHaveAttribute("data-seed", slug);
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/agents/${AGENT.polZine}`));
    // saved as no seed of its own, so every view draws it from the slug
    expect((await read()).avatarSeed ?? slug).toBe(slug);
  });

  it("a saved agent's Reset says default and goes back to the slug, not the new name", async () => {
    const user = userEvent.setup();
    const { server } = renderApp(`/agents/${AGENT.polZine}/edit`, polvera);
    await screen.findByRole("heading", { level: 1, name: "Edit Zine Editor" });
    const { slug } = (await (
      await server.fetch(`/api/agents/${AGENT.polZine}`, { headers: { "x-space-id": SPACE.polvera } })
    ).json()) as { slug: string };
    const name = screen.getByRole("textbox", { name: "Name" });
    await user.clear(name);
    await user.type(name, "Night Owl");
    expect(screen.queryByRole("button", { name: "Reset to name" })).toBeNull();
    const seedField = screen.getByRole("textbox", { name: "Look seed" });
    await user.click(screen.getByRole("button", { name: "Randomize" }));
    await user.click(screen.getByRole("button", { name: "Reset to default" }));
    expect(seedField).toHaveValue(slug);
    expect(screen.getByRole("button", { name: "Reset to default" })).toBeDisabled();

    await user.clear(seedField);
    await user.type(seedField, "!!!");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(
      await screen.findByText(
        "Use at least one letter or digit, or leave it empty for the default.",
      ),
    ).toBeInTheDocument();
  });

  it("opens at the top with Engine and Model before Instructions, and nothing focused", async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    renderApp(`/agents/${AGENT.polZine}/edit`, polvera);
    const text = await instructions();
    const engine = await screen.findByRole("combobox", { name: "Engine" });
    const before = (a: Element, b: Element) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(before(engine, text)).toBe(true);
    expect(document.body).toHaveFocus();
    expect(scrolled).not.toHaveBeenCalled();
    // Picking an engine brings its models, still before the instructions.
    const user = userEvent.setup();
    await user.click(engine);
    await user.click((await screen.findAllByRole("option"))[1]!);
    const model = await screen.findByRole("combobox", { name: "Model" });
    expect(before(engine, model)).toBe(true);
    expect(before(model, text)).toBe(true);
  });

  it("an edit link with ?focus=instructions still goes to the instructions", async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    renderApp(`/agents/${AGENT.polZine}/edit?focus=instructions`, polvera);
    await instructions();
    expect(scrolled).toHaveBeenCalled();
  });

  it("opens at the top, shows what changed, saves", async () => {
    const user = userEvent.setup();
    const { router, server } = renderApp(`/agents/${AGENT.polZine}/edit`, polvera);
    expect(
      await screen.findByRole("heading", { level: 1, name: "Edit Zine Editor" }),
    ).toBeInTheDocument();
    expect(await screen.findByText("No changes yet.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();

    await typeInstructions(user, " Always end with a title.");
    await user.click(await screen.findByRole("button", { name: /1 change/ }));
    const sheet = await screen.findByRole("dialog", { name: "What you changed" });
    expect(within(sheet).getByText("Instructions")).toBeInTheDocument();
    expect(within(sheet).getByText(/Always end with a title/)).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Back to editing" }));

    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/agents/${AGENT.polZine}`));
    const res = await server.fetch(`/api/agents/${AGENT.polZine}`, {
      headers: { "x-space-id": SPACE.polvera },
    });
    expect(((await res.json()) as { instructions: string }).instructions).toMatch(
      /Always end with a title/,
    );
  });

  it("saves an agent whose unchanged name another agent shares, and still refuses a rename onto it", async () => {
    // Live 0.2.1: the Market installed a second "Ori"; the owner's own Ori could not be saved.
    const server = startMockServer();
    setActiveSpaceId(SPACE.polvera);
    await server.fetch(`/api/agents/${AGENT.polResearch}`, {
      method: "PATCH",
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      body: JSON.stringify({ name: "Zine Editor" }),
    });
    const user = userEvent.setup();
    const { router } = mountApp(`/agents/${AGENT.polZine}/edit`);
    await screen.findByRole("heading", { level: 1, name: "Edit Zine Editor" });

    await typeInstructions(user, " Keep it short.");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/agents/${AGENT.polZine}`));
    expect(screen.queryByText(/already have an agent with that name/)).toBeNull();
    const res = await server.fetch(`/api/agents/${AGENT.polZine}`, {
      headers: { "x-space-id": SPACE.polvera },
    });
    expect(((await res.json()) as { instructions: string }).instructions).toMatch(/Keep it short/);

    // The other one: renaming it onto a name another agent has is still refused.
    cleanup();
    mountApp(`/agents/${AGENT.polReview}/edit`);
    const name = await screen.findByRole("textbox", { name: "Name" });
    await user.clear(name);
    await user.type(name, "zine editor");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText(/already have an agent with that name/)).toBeInTheDocument();
  });

  it("several folders: ticks them, marks one default, saves both", async () => {
    const user = userEvent.setup();
    const mavu = { spaceId: SPACE.mavu };
    const { server } = renderApp(`/agents/${AGENT.mavuReviewer}/edit`, mavu);
    await screen.findByRole("heading", { level: 1, name: "Edit Code Reviewer" });
    await user.click(screen.getByRole("button", { name: /Advanced/ }));
    const folders = await screen.findByRole("group", { name: "Folders" });
    // The saved folder is ticked and the default; no native select for it.
    expect(within(folders).getByRole("checkbox", { name: "mavu-app" })).toBeChecked();
    expect(within(folders).getByText("Default")).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Folder" })).toBeNull();

    await user.click(within(folders).getByRole("checkbox", { name: "mavu-docs" }));
    await user.click(within(folders).getByRole("button", { name: "Make mavu-docs the default" }));
    expect(
      within(folders).getByRole("button", { name: "Make mavu-app the default" }),
    ).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: /1 change/ }));
    const sheet = await screen.findByRole("dialog", { name: "What you changed" });
    expect(within(sheet).getByText("mavu-docs (default) and mavu-app")).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Back to editing" }));

    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(async () => {
      const res = await server.fetch(`/api/agents/${AGENT.mavuReviewer}`, {
        headers: { "x-space-id": SPACE.mavu },
      });
      expect(await res.json()).toMatchObject({
        defaultWorkspaceId: expect.any(String),
        workspaceIds: [expect.any(String), expect.any(String)],
      });
    });
    const saved = (await (
      await server.fetch(`/api/agents/${AGENT.mavuReviewer}`, {
        headers: { "x-space-id": SPACE.mavu },
      })
    ).json()) as { defaultWorkspaceId: string; workspaceIds: string[] };
    expect(saved.workspaceIds[0]).toBe(saved.defaultWorkspaceId);
  });

  it("Scratch is always there and can be the default beside other folders", async () => {
    const user = userEvent.setup();
    const mavu = { spaceId: SPACE.mavu };
    const { server } = renderApp(`/agents/${AGENT.mavuReviewer}/edit`, mavu);
    await screen.findByRole("heading", { level: 1, name: "Edit Code Reviewer" });
    await user.click(screen.getByRole("button", { name: /Advanced/ }));
    const folders = await screen.findByRole("group", { name: "Folders" });
    expect(within(folders).getByRole("checkbox", { name: /Scratch/ })).toBeChecked();

    await user.click(within(folders).getByRole("checkbox", { name: "mavu-docs" }));
    await user.click(within(folders).getByRole("button", { name: "Make Scratch the default" }));
    expect(within(folders).getByRole("checkbox", { name: "mavu-app" })).toBeChecked();
    expect(within(folders).getByRole("checkbox", { name: "mavu-docs" })).toBeChecked();
    await user.click(await screen.findByRole("button", { name: /1 change/ }));
    const sheet = await screen.findByRole("dialog", { name: "What you changed" });
    expect(within(sheet).getByText("Scratch (default), mavu-app and mavu-docs")).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Back to editing" }));

    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(async () => {
      const res = await server.fetch(`/api/agents/${AGENT.mavuReviewer}`, {
        headers: { "x-space-id": SPACE.mavu },
      });
      expect(await res.json()).toMatchObject({
        defaultWorkspaceId: null,
        workspaceIds: [expect.any(String), expect.any(String)],
      });
    });
  });

  it("says a harness that cannot reach more folders works in the default one only", async () => {
    const user = userEvent.setup();
    renderApp(`/agents/${AGENT.mavuBuilder}/edit`, { spaceId: SPACE.mavu });
    await screen.findByRole("heading", { level: 1, name: "Edit Builder" });
    await user.click(screen.getByRole("button", { name: /Advanced/ }));
    const folders = await screen.findByRole("group", { name: "Folders" });
    expect(screen.queryByText(/works in the default folder only/)).toBeNull();
    await user.click(within(folders).getByRole("checkbox", { name: "mavu-docs" }));
    expect(await screen.findByText(/Cursor works in the default folder only/)).toBeInTheDocument();
  });

  it("says when an agent came from the marketplace and whether it was edited", async () => {
    const user = userEvent.setup();
    renderApp(`/agents/${AGENT.polResearch}/edit`, polvera);
    expect(await screen.findByText("From the marketplace")).toBeInTheDocument();
    expect(screen.getByText(/You haven't changed it yet/)).toBeInTheDocument();
    await typeInstructions(user, " Cite twice.");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(screen.queryByText("Save changes")).toBeNull());
    mountApp(`/agents/${AGENT.polResearch}/edit`);
    expect(await screen.findByText(/You have changed it since/)).toBeInTheDocument();
  });

  it("deletes after asking, and says what is lost", async () => {
    const user = userEvent.setup();
    const { router } = renderApp(`/agents/${AGENT.polZine}/edit`, polvera);
    await user.click(await screen.findByRole("button", { name: /Delete Zine Editor/ }));
    const dialog = await screen
      .findByRole("alertdialog", { name: "Delete Zine Editor?" })
      .catch(() => screen.findByRole("dialog", { name: "Delete Zine Editor?" }));
    expect(within(dialog).getByText(/Its chat stays to read/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Delete Zine Editor" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/agents"));
  });

  it("refuses to delete an agent that is working, and says why", async () => {
    const user = userEvent.setup();
    const { router } = renderApp(`/agents/${AGENT.polResearch}/edit`, {
      ...polvera,
      resume: false,
    });
    await user.click(await screen.findByRole("button", { name: /Delete Researcher/ }));
    const dialog = await screen
      .findByRole("alertdialog", { name: "Delete Researcher?" })
      .catch(() => screen.findByRole("dialog", { name: "Delete Researcher?" }));
    await user.click(within(dialog).getByRole("button", { name: "Delete Researcher" }));
    expect(await screen.findByText("Couldn't delete Researcher")).toBeInTheDocument();
    expect(screen.getByText(/is working right now/)).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(`/agents/${AGENT.polResearch}/edit`);
  });

  it("works at phone width", async () => {
    const { stubViewport } = await import("./helpers");
    stubViewport("phone");
    renderApp(`/agents/${AGENT.polZine}/edit`, polvera);
    expect(await screen.findByRole("button", { name: "Save changes" })).toBeInTheDocument();
  });
});

describe("agent editor: work without asking", () => {
  it("is on by default on a new agent that lets polvo pick, and says each run decides", async () => {
    const user = userEvent.setup();
    renderApp("/agents/new", polvera);
    await screen.findByRole("textbox", { name: "Name" });
    await user.click(screen.getByRole("button", { name: /Advanced/ }));
    const toggle = await screen.findByRole("switch", { name: /Work without asking/ });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(toggle).toBeEnabled();
    expect(screen.getByText(/^Each run decides once polvo picks its harness/)).toBeInTheDocument();
  });

  it("is off and unavailable on a Cursor agent, and says why", async () => {
    const user = userEvent.setup();
    renderApp(`/agents/${AGENT.mavuBuilder}/edit`, { spaceId: SPACE.mavu });
    await screen.findByRole("heading", { level: 1, name: "Edit Builder" });
    await user.click(screen.getByRole("button", { name: /Advanced/ }));
    const toggle = await screen.findByRole("switch", { name: /Work without asking/ });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(toggle).toBeDisabled();
    expect(
      screen.getByText(/^Not available\. Cursor cannot work without asking in polvo\./),
    ).toBeInTheDocument();
  });

  it("a Claude Code agent can turn it on; the change is listed and saved", async () => {
    const user = userEvent.setup();
    const { router, server } = renderApp(`/agents/${AGENT.polZine}/edit`, polvera);
    await screen.findByRole("heading", { level: 1, name: "Edit Zine Editor" });
    await user.click(screen.getByRole("button", { name: /Advanced/ }));
    const toggle = await screen.findByRole("switch", { name: /Work without asking/ });
    expect(toggle).toBeEnabled();
    expect(screen.getByText(/Damage stays inside this space's files on this server/)).toBeInTheDocument();
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "true");
    await user.click(await screen.findByRole("button", { name: /1 change/ }));
    const sheet = await screen.findByRole("dialog", { name: "What you changed" });
    expect(within(sheet).getByText("Works without asking")).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Back to editing" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/agents/${AGENT.polZine}`));
    const res = await server.fetch(`/api/agents/${AGENT.polZine}`, {
      headers: { "x-space-id": SPACE.polvera },
    });
    expect(((await res.json()) as { autonomy: boolean }).autonomy).toBe(true);
    // Claude Code reaches its model through polvo's proxy: no sign-in warning under the switch.
    expect(screen.queryByText(/can read and copy this space's/)).toBeNull();
  });

  it.each([
    ["codex", "Codex", "Antigravity"],
    ["antigravity", "Antigravity", "Codex"],
  ])("%s: the one switch is available, and under it, on or off, a warning that the agent can copy the own sign-ins", async (id, name, other) => {
    const user = userEvent.setup();
    const { server } = renderApp("/", polvera);
    // Switched on in Plugins, nothing else: no plugin setting stands between the owner and the switch.
    const on = await server.fetch(`/api/plugins/${id}`, {
      method: "PATCH",
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    expect(on.status).toBe(200);
    cleanup();
    mountApp(`/agents/${AGENT.polZine}/edit`);
    await screen.findByRole("heading", { level: 1, name: "Edit Zine Editor" });
    await user.click(screen.getByRole("button", { name: /Advanced/ }));
    await user.click(await screen.findByRole("combobox", { name: "Engine" }));
    await user.click(await screen.findByRole("option", { name: new RegExp(`^${name}`) }));
    const toggle = await screen.findByRole("switch", { name: /Work without asking/ });
    expect(toggle).toBeEnabled();
    expect(toggle).toHaveAttribute("aria-checked", "false");
    const warning = `${name} works without asking: it can read and copy this space's ${name} sign-in, and this space's ${other} sign-in too. polvo's sandbox and network rules are the only boundary.`;
    expect(screen.getByText(warning).closest(".warn-line")).toHaveAttribute("role", "status");
    expect(screen.queryByText(/^Not available\./)).toBeNull();
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText(warning)).toBeInTheDocument();
  });
});

describe("agent editor: keys it may use (#393)", () => {
  it("says polvo's tools and proxy use them, and names the proxy's variables for an inference key", async () => {
    const user = userEvent.setup();
    renderApp(`/agents/${AGENT.mavuBuilder}/edit`, { spaceId: SPACE.mavu });
    await screen.findByRole("heading", { level: 1, name: "Edit Builder" });
    await user.click(screen.getByRole("button", { name: /Advanced/ }));
    const keys = await screen.findByRole("region", { name: /Keys & logins it may use/ });
    expect(
      within(keys).getByText("polvo's tools and proxy use these for it. It never sees the secret itself."),
    ).toBeInTheDocument();
    const openai = within(keys).getByRole("switch", { name: /^OpenAI/ });
    expect(openai).toHaveAccessibleDescription(
      "Only for api.openai.com. Its runs get OPENAI_BASE_URL and OPENAI_API_KEY: a token, never the key.",
    );
    expect(within(keys).getByRole("switch", { name: /^Package registry/ })).toHaveAccessibleDescription(
      "Only for registry.example.com",
    );
  });

  it("a Codex agent is told its runs don't get OPENAI_*; with no harness chosen, the caveat stays", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/", { spaceId: SPACE.mavu });
    const on = await server.fetch("/api/plugins/codex", {
      method: "PATCH",
      headers: { "x-space-id": SPACE.mavu, "content-type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    expect(on.status).toBe(200);
    cleanup();
    mountApp(`/agents/${AGENT.mavuBuilder}/edit`);
    await screen.findByRole("heading", { level: 1, name: "Edit Builder" });
    await user.click(screen.getByRole("button", { name: /Advanced/ }));
    await user.click(await screen.findByRole("combobox", { name: "Engine" }));
    await user.click(await screen.findByRole("option", { name: /^Codex/ }));
    const keys = await screen.findByRole("region", { name: /Keys & logins it may use/ });
    expect(within(keys).getByRole("switch", { name: /^OpenAI/ })).toHaveAccessibleDescription(
      "Only for api.openai.com. Codex runs don't get OPENAI_* yet.",
    );
    await user.click(screen.getByRole("combobox", { name: "Engine" }));
    await user.click(await screen.findByRole("option", { name: "Let polvo choose" }));
    expect(within(keys).getByRole("switch", { name: /^OpenAI/ })).toHaveAccessibleDescription(
      "Only for api.openai.com. Its runs get OPENAI_BASE_URL and OPENAI_API_KEY: a token, never the key. Codex runs don't get them yet, nor crabagent runs on their own sandbox or on this provider.",
    );
  });

  it.each([
    // pi's gate lets a granted key's proxy token through (#417).
    [
      "pi",
      "Only for api.openai.com. Its runs get OPENAI_BASE_URL and OPENAI_API_KEY: a token, never the key.",
    ],
    [
      "crabagent",
      "Only for api.openai.com. Its runs get OPENAI_BASE_URL and OPENAI_API_KEY: a token, never the key. Not on crabagent's own sandbox, or when crabagent uses this provider itself.",
    ],
  ])("a %s agent is told which of its runs get a proxied key (#394, #417)", async (id, line) => {
    const user = userEvent.setup();
    const { server } = renderApp("/", { spaceId: SPACE.mavu });
    const on = await server.fetch(`/api/plugins/${id}`, {
      method: "PATCH",
      headers: { "x-space-id": SPACE.mavu, "content-type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    expect(on.status).toBe(200);
    cleanup();
    mountApp(`/agents/${AGENT.mavuBuilder}/edit`);
    await screen.findByRole("heading", { level: 1, name: "Edit Builder" });
    await user.click(screen.getByRole("button", { name: /Advanced/ }));
    await user.click(await screen.findByRole("combobox", { name: "Engine" }));
    await user.click(await screen.findByRole("option", { name: new RegExp(`^${id}`) }));
    const keys = await screen.findByRole("region", { name: /Keys & logins it may use/ });
    expect(within(keys).getByRole("switch", { name: /^OpenAI/ })).toHaveAccessibleDescription(line);
  });
});
