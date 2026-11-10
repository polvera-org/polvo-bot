import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { setHelperAvailable } from "../src/mock/domains/agentHelp";
import { AGENT, K, SKILL, SPACE } from "../src/mock/fixtures/ids";
import { fid } from "../src/mock/ids";
import { renderApp } from "./helpers";

const polvera = { spaceId: SPACE.polvera };

afterEach(() => {
  setHelperAvailable(true);
  window.localStorage.clear();
});

const page = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "The skill" });
const write = (text: string) => fireEvent.change(page(), { target: { value: text } });

describe("skill editor: new skill", () => {
  it("opens on the writing, and saving happens after name and description", async () => {
    const user = userEvent.setup();
    const { router, server } = renderApp("/skills/new", polvera);
    await screen.findByRole("textbox", { name: "The skill" });
    expect(screen.getByText(/page of instructions an agent can pick up/)).toBeInTheDocument();

    write("# Tidy listings\n\nMake the title short.\n");
    // The name follows the title; the description waits to be asked for.
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Skill name" }).value).toBe(
      "Tidy listings",
    );
    await user.click(screen.getByRole("button", { name: "Save skill" }));
    expect(await screen.findByText(/Say when to use it/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Suggest one" }));
    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", { name: "When should an agent use it?" })
        .value,
    ).toMatch(/^Use this when/);
    await user.click(screen.getByRole("switch", { name: "Give it to Lesson Writer" }));
    await user.click(screen.getByRole("button", { name: "Save skill" }));

    expect(
      await screen.findByRole("dialog", { name: "Tidy listings is saved" }),
    ).toBeInTheDocument();
    const res = await server.fetch("/api/agents", { headers: { "x-space-id": SPACE.polvera } });
    const agents = ((await res.json()) as { items: { id: string; skills: string[] }[] }).items;
    const mine = agents.find((a) => a.id === AGENT.polLesson);
    expect(mine?.skills.length).toBe(2);

    await user.click(screen.getByRole("button", { name: /Try it in a chat with Lesson Writer/ }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/chat\//));
  });

  it("can give the skill to an agent from the confirmation", async () => {
    const user = userEvent.setup();
    renderApp("/skills/new", polvera);
    await screen.findByRole("textbox", { name: "The skill" });
    write("# Weekly note\n\nSummarise the week.");
    await user.type(
      screen.getByRole("textbox", { name: "When should an agent use it?" }),
      "Use this when asked for the weekly note.",
    );
    await user.click(screen.getByRole("button", { name: "Save skill" }));
    await user.click(await screen.findByRole("button", { name: "Give it to an agent" }));
    const sheet = await screen.findByRole("dialog", { name: "Give it to an agent" });
    await user.click(within(sheet).getByRole("switch", { name: "Give it to Researcher" }));
    await user.click(within(sheet).getByRole("button", { name: "Done" }));
    expect(
      await screen.findByRole("button", { name: /Try it in a chat with Researcher/ }),
    ).toBeInTheDocument();
  });

  it("starts from a template and tells you what a taken or badly formed name needs", async () => {
    const user = userEvent.setup();
    renderApp("/skills/new", polvera);
    await screen.findByRole("textbox", { name: "The skill" });
    await user.click(screen.getByRole("button", { name: "A checklist" }));
    expect(page().value).toMatch(/Before you hand it over/);
    expect(screen.queryByRole("button", { name: "A checklist" })).toBeNull();

    const name = screen.getByRole("textbox", { name: "Skill name" });
    await user.clear(name);
    // Plain words are a fine name: nobody is asked for dashes or lowercase.
    await user.type(name, "Weekly Note");
    expect(screen.queryByText(/lowercase|dashes/)).toBeNull();
    await user.clear(name);
    await user.type(name, "???");
    expect(await screen.findByText(/Use letters or numbers in the name/)).toBeInTheDocument();
    await user.clear(name);
    await user.type(name, "Fact Check");
    expect(await screen.findByText(/already have a skill with that name/)).toBeInTheDocument();
  });

  it("offers a build-a-page starting point", async () => {
    const user = userEvent.setup();
    renderApp("/skills/new", polvera);
    await user.click(await screen.findByRole("button", { name: "Build a small site" }));
    expect(page().value).toMatch(/Build a small site/);
  });

  it("the toolbar formats the writing", async () => {
    const user = userEvent.setup();
    renderApp("/skills/new", polvera);
    await screen.findByRole("textbox", { name: "The skill" });
    write("Steps");
    page().setSelectionRange(0, 0);
    await user.click(screen.getByRole("button", { name: "Heading" }));
    expect(page().value).toBe("## Steps");
  });

  it("shows how an agent will read it, and a toggle for a phone", async () => {
    const user = userEvent.setup();
    renderApp("/skills/new", { ...polvera, viewport: "phone" });
    await screen.findByRole("textbox", { name: "The skill" });
    write("# Hello\n\nBody text.");
    const preview = screen.getByRole("complementary", { name: "How an agent will read this" });
    expect(within(preview).getByText("Body text.")).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "How it reads" }));
    expect(screen.getByRole("radio", { name: "How it reads" })).toBeChecked();
  });
});

describe("skill editor: Help me write it", () => {
  it("drafts from the answers as a proposal the owner accepts", async () => {
    const user = userEvent.setup();
    renderApp("/skills/new", polvera);
    await user.click(await screen.findByRole("button", { name: "Help me write it" }));
    const start = screen.getByRole("button", { name: "Write a first version" });
    expect(start).toBeDisabled();
    await user.type(
      screen.getByRole("textbox", { name: "What should the agent be able to do?" }),
      "turn rough notes into a listing",
    );
    await user.click(start);
    const card = await screen.findByRole("group", { name: "Suggestion" }, { timeout: 4000 });
    expect(page().value).toBe("");
    await user.click(within(card).getByRole("button", { name: "Use this" }));
    expect(page().value).toMatch(/Turn rough notes into a listing/);
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Skill name" }).value).not.toBe(
      "",
    );
  });

  it("copes when the helper is off: an outline to fill in", async () => {
    setHelperAvailable(false);
    const user = userEvent.setup();
    renderApp("/skills/new", polvera);
    await screen.findByRole("textbox", { name: "The skill" });
    write("Mine.");
    await user.click(screen.getByRole("button", { name: "Help me write it" }));
    await user.type(
      screen.getByRole("textbox", { name: "What should the agent be able to do?" }),
      "check sources",
    );
    await user.click(screen.getByRole("button", { name: "Write a first version" }));
    expect(
      await screen.findByText("Writing help isn't switched on here", {}, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(page().value).toBe("Mine.");
    await user.click(screen.getByRole("button", { name: "Use an outline" }));
    const card = await screen.findByRole("group", { name: "Suggestion" });
    await user.click(within(card).getByRole("button", { name: "Use this instead" }));
    expect(page().value).toMatch(/## Steps/);
  });
});

describe("skill editor: edit", () => {
  it("says it came from the marketplace, shows changes, and saves", async () => {
    const user = userEvent.setup();
    const { router, server } = renderApp(`/skills/${SKILL.polDigest}/edit`, polvera);
    await screen.findByRole("textbox", { name: "The skill" });
    expect(screen.getByText("From the marketplace")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();

    write("# Research digest\n\nOne line each.\n");
    await user.click(screen.getByRole("button", { name: "Review 1 change" }));
    expect(await screen.findByText("What you changed")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back to editing" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(router.state.location.pathname).toBe(`/skills/${SKILL.polDigest}`));
    const res = await server.fetch(`/api/skills/${SKILL.polDigest}`, {
      headers: { "x-space-id": SPACE.polvera },
    });
    const saved = (await res.json()) as { body: string; editedSinceInstall?: boolean };
    expect(saved.body).toBe("# Research digest\n\nOne line each.\n");
    expect(saved.editedSinceInstall).toBe(true);
  });

  it("deleting names the agents that lose it, and asks first", async () => {
    const user = userEvent.setup();
    const { router } = renderApp(`/skills/${SKILL.polFactCheck}/edit`, polvera);
    await user.click(await screen.findByRole("button", { name: /Delete Fact check/ }));
    const dialog = await screen.findByRole("dialog", { name: "Delete Fact check?" });
    expect(dialog).toHaveTextContent(/Researcher and Reviewer will lose it/);
    await user.click(within(dialog).getByRole("button", { name: "Delete Fact check" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/skills"));
  });

  it("guards unsaved work and keeps it as a draft", async () => {
    const user = userEvent.setup();
    const { router } = renderApp(`/skills/${SKILL.polOutline}/edit`, polvera);
    await screen.findByRole("textbox", { name: "The skill" });
    write("# Changed\n");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText("Leave without saving?")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(router.state.location.pathname).toBe(`/skills/${SKILL.polOutline}/edit`);
  });
});

describe("skill editor: coming from the agent editor", () => {
  it("saves and goes back to the agent editor, whose draft attaches the new skill", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(
      `polvo.agentEditor.draft.v1.${SPACE.polvera}.new`,
      JSON.stringify({
        form: { name: "Scribe", job: "Takes notes" },
        baseUpdatedAt: null,
        skillsSeen: [SKILL.polOutline, SKILL.polFactCheck, SKILL.polDigest, fid(K.skill, 204)],
        savedAt: Date.now(),
      }),
    );
    const { router } = renderApp("/skills/new?from=agent", polvera);
    expect(await screen.findByText("Saving takes you back to your new agent")).toBeInTheDocument();
    expect(screen.queryByText("Who uses it")).toBeNull();

    write("# Meeting notes\n\nKeep them short.");
    await user.type(
      screen.getByRole("textbox", { name: "When should an agent use it?" }),
      "Use this when taking notes.",
    );
    await user.click(screen.getByRole("button", { name: "Save skill" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/agents/new"));
    expect(
      await screen.findByText(/Added Meeting notes/, {}, { timeout: 4000 }),
    ).toBeInTheDocument();
  });

  it("does not offer the way back when the owner came from somewhere else", async () => {
    // A half-made agent from an earlier visit is still on this device.
    window.localStorage.setItem(
      `polvo.agentEditor.draft.v1.${SPACE.polvera}.new`,
      JSON.stringify({
        form: { name: "Scribe", job: "Takes notes" },
        baseUpdatedAt: null,
        skillsSeen: [SKILL.polOutline],
        savedAt: Date.now(),
      }),
    );
    renderApp("/skills/new", polvera);
    await screen.findByRole("textbox", { name: "The skill" });
    expect(screen.queryByText(/Saving takes you back/)).toBeNull();
    expect(screen.getByText("Who uses it")).toBeInTheDocument();
  });
});

describe("skill editor: drafts", () => {
  it("restores a half-written skill", async () => {
    const first = renderApp("/skills/new", polvera);
    await screen.findByRole("textbox", { name: "The skill" });
    write("# Half done\n");
    await new Promise((r) => setTimeout(r, 450));
    first.unmount();
    renderApp("/skills/new", polvera);
    expect(await screen.findByText("Picked up where you left off")).toBeInTheDocument();
    expect(page().value).toBe("# Half done\n");
  });
});
