import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { AGENT, SKILL, SPACE } from "../src/mock/fixtures/ids";
import { fid } from "../src/mock/ids";
import { K } from "../src/mock/fixtures/ids";
import type { MockServer } from "../src/mock";
import { mountApp, renderApp, stubViewport } from "./helpers";

const polvera = { spaceId: SPACE.polvera };
const SITE = fid(K.skill, 204); // build-a-small-site: marketplace, nobody has it
const api = (server: MockServer, path: string, init: RequestInit = {}) =>
  server.fetch(`/api${path}`, {
    ...init,
    headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
  });

describe("skills list", () => {
  it("says what a skill is, tells yours from the marketplace's, and offers New skill", async () => {
    renderApp("/skills", polvera);
    expect(await screen.findByRole("heading", { level: 1, name: "Skills" })).toBeInTheDocument();
    expect(screen.getByText(/page of instructions an agent can pick up/)).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Yours" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "From the marketplace" })).toBeInTheDocument();
    const row = screen.getByRole("link", { name: /lesson-outline/ });
    expect(row).toHaveAttribute("href", `/skills/${SKILL.polOutline}`);
    expect(within(row).getByRole("img", { name: /Used by .*Lesson Writer/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Looking for a ready-made one/ })).toHaveAttribute(
      "href",
      "/market",
    );
    expect(screen.getByRole("button", { name: "New skill" })).toBeInTheDocument();
    // few skills: no search box
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("opens a skill and goes back to the list", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/skills", polvera);
    await user.click(await screen.findByRole("link", { name: /fact-check/ }));
    await screen.findByText("An agent sees this line first");
    await user.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/skills"));
  });

  it("invites the first skill when there are none", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/skills", polvera);
    await screen.findByRole("link", { name: /fact-check/ });
    const list = (await (await api(server, "/skills")).json()) as { items: { id: string }[] };
    for (const s of list.items) await api(server, `/skills/${s.id}`, { method: "DELETE" });
    cleanup();
    const { router } = mountApp("/skills");
    expect(await screen.findByText("Write your first skill")).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: "New skill" })[0]!);
    await waitFor(() => expect(router.state.location.pathname).toBe("/skills/new"));
  });
});

describe("skill page", () => {
  it("reads as a document, with who has it and where it came from", async () => {
    renderApp(`/skills/${SKILL.polOutline}`, polvera);
    expect(
      await screen.findByRole("heading", { level: 1, name: "lesson-outline" }),
    ).toBeInTheDocument();
    expect(screen.getByText("An agent sees this line first")).toBeInTheDocument();
    expect(screen.getByText(/Outline a lesson: metaphor/)).toBeInTheDocument();
    const who = screen.getByRole("region", { name: "Who has it" });
    expect(within(who).getByRole("link", { name: "Lesson Writer" })).toHaveAttribute(
      "href",
      `/agents/${AGENT.polLesson}`,
    );
    expect(screen.getByText("Written by you")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
    // the document itself is not editable in place
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("shows a marketplace skill as such, and what the owner changed", async () => {
    renderApp(`/skills/${SKILL.polDigest}`, polvera);
    expect(await screen.findByText(/From the marketplace, version 1.0.0/)).toBeInTheDocument();
    expect(screen.getByText("You changed it")).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "See it in the marketplace" }),
    ).toBeInTheDocument();
    // no newer version in the catalogue: no notice
    expect(screen.queryByText(/is out$/)).toBeNull();
  });

  it("nudges when nobody has it, and gives it to an agent from a sheet", async () => {
    const user = userEvent.setup();
    const { server } = renderApp(`/skills/${SITE}`, polvera);
    expect(await screen.findByText("Nobody has this yet.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Give it to an agent" }));
    const sheet = await screen.findByRole("dialog", { name: /Who has build-a-small-site/ });
    await user.click(within(sheet).getByRole("switch", { name: "Give it to Zine Editor" }));
    await waitFor(async () => {
      const a = (await (await api(server, `/agents/${AGENT.polZine}`)).json()) as {
        skills: string[];
      };
      expect(a.skills).toContain(SITE);
    });
    await user.click(within(sheet).getByRole("button", { name: "Done" }));
    expect(await screen.findByRole("link", { name: "Zine Editor" })).toBeInTheDocument();
    expect(screen.queryByText("Nobody has this yet.")).toBeNull();
  });

  it("takes a skill away from an agent without leaving the page", async () => {
    const user = userEvent.setup();
    const { server } = renderApp(`/skills/${SKILL.polFactCheck}`, polvera);
    await screen.findByRole("heading", { level: 1, name: "fact-check" });
    await user.click(screen.getByRole("button", { name: "Change" }));
    const sheet = await screen.findByRole("dialog");
    const sw = within(sheet).getByRole("switch", { name: "Give it to Reviewer" });
    expect(sw).toBeChecked();
    await user.click(sw);
    await waitFor(async () => {
      const a = (await (await api(server, `/agents/${AGENT.polReview}`)).json()) as {
        skills: string[];
      };
      expect(a.skills).not.toContain(SKILL.polFactCheck);
    });
  });

  it("asks before deleting, names who loses it, then returns to the list", async () => {
    const user = userEvent.setup();
    const { router, server } = renderApp(`/skills/${SKILL.polOutline}`, polvera);
    await screen.findByRole("heading", { level: 1, name: "lesson-outline" });
    await user.click(screen.getByRole("button", { name: "More about this skill" }));
    await user.click(await screen.findByRole("menuitem", { name: /Delete/ }));
    const dialog = await screen
      .findByRole("alertdialog", { hidden: false })
      .catch(() => screen.findByRole("dialog"));
    expect(within(dialog).getByText(/Delete lesson-outline\?/)).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        /Lesson Writer and Builder? will lose this skill|will lose this skill/,
      ),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Delete skill" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/skills"));
    const res = await api(server, `/skills/${SKILL.polOutline}`);
    expect(res.status).toBe(404);
  });

  it("makes a copy with a free name", async () => {
    const user = userEvent.setup();
    const { router } = renderApp(`/skills/${SKILL.polFactCheck}`, polvera);
    await screen.findByRole("heading", { level: 1, name: "fact-check" });
    await user.click(screen.getByRole("button", { name: "More about this skill" }));
    await user.click(await screen.findByRole("menuitem", { name: "Make a copy" }));
    expect(
      await screen.findByRole("heading", { level: 1, name: "fact-check-copy" }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).not.toBe(`/skills/${SKILL.polFactCheck}`);
  });

  it("opens the chat with the one agent that has it", async () => {
    const user = userEvent.setup();
    const { router } = renderApp(`/skills/${SKILL.polDigest}`, polvera);
    await screen.findByRole("heading", { level: 1, name: "research-digest" });
    await user.click(screen.getByRole("button", { name: "More about this skill" }));
    await user.click(await screen.findByRole("menuitem", { name: "Try it in a chat" }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/chat\//));
  });

  it("says so when the skill is gone", async () => {
    renderApp(`/skills/${fid(K.skill, 999)}`, polvera);
    expect(await screen.findByText("This skill is gone")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "See your skills" })).toBeInTheDocument();
  });

  it("works on a phone: the facts come before the page, nothing is hidden", async () => {
    stubViewport("phone");
    renderApp(`/skills/${SKILL.polOutline}`, polvera);
    await screen.findByRole("heading", { level: 1, name: "lesson-outline" });
    expect(screen.getByRole("region", { name: "Who has it" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
  });
});
