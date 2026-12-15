import { agentProfileSchema, agentStatusSchema } from "@polvo/shared";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import type { MockServer } from "../src/mock";
import { AGENT, SPACE, threadOf } from "../src/mock/fixtures/ids";
import { renderApp } from "./helpers";

const polvera = { spaceId: SPACE.polvera };
const mavu = { spaceId: SPACE.mavu };

const api = (server: MockServer, path: string, init: RequestInit = {}, space = SPACE.polvera) =>
  server.fetch(`/api${path}`, {
    ...init,
    headers: { "x-space-id": space, "content-type": "application/json" },
  });

const profile = async (server: MockServer, id: string, space = SPACE.polvera) => {
  const res = await api(server, `/agents/${id}/profile`, {}, space);
  expect(res.status).toBe(200);
  return agentProfileSchema.parse(await res.json());
};

describe("agent profile: the mock API", () => {
  it("joins what an owner wants to know, and parses with the shared contract", async () => {
    const { server } = renderApp("/agents", polvera);
    const p = await profile(server, AGENT.polLesson);
    expect(p.skills.map((s) => s.name)).toEqual(["lesson-outline"]);
    expect(p.skills[0]!.summary.length).toBeGreaterThan(0);
    expect(p.access.workspace?.name).toBe("book");
    expect(p.canAsk.map((x) => x.name).sort()).toEqual(["Researcher", "Reviewer"]);
    expect(p.askedBy).toEqual([]);
    expect(p.thinksWith).toEqual(
      expect.objectContaining({ harnessName: "Claude", modelName: "Claude Opus" }),
    );
    expect(p.readiness.status).toBe("ready");
    expect(p.spend.limitFrom).toBe("space");
    expect(p.recentWork.length).toBeGreaterThan(0);
    expect(p.source.kind).toBe("yours");
  });

  it("says who can ask an agent, and that a ready-made one has an update", async () => {
    const { server } = renderApp("/agents", polvera);
    const p = await profile(server, AGENT.polResearch);
    expect(p.askedBy.map((x) => x.name)).toEqual(["Lesson Writer"]);
    expect(p.source).toEqual(
      expect.objectContaining({ kind: "marketplace", updateAvailable: true, version: "1.0.0" }),
    );
    expect(p.source.updateNote).toBeTruthy();
  });

  it("explains why an agent cannot work: its program is not signed in", async () => {
    const { server } = renderApp("/agents", mavu);
    const p = await profile(server, AGENT.mavuBuilder, SPACE.mavu);
    expect(p.readiness).toEqual(
      expect.objectContaining({
        status: "blocked",
        reason: "Its program, Cursor, isn't signed in.",
        fixTo: "/plugins/cursor",
      }),
    );
  });

  it("pauses and resumes, and the list of statuses follows", async () => {
    const { server } = renderApp("/agents", polvera);
    const post = (paused: boolean) =>
      api(server, `/agents/${AGENT.polZine}/pause`, {
        method: "POST",
        body: JSON.stringify({ paused }),
      });
    const res = await post(true);
    expect(agentStatusSchema.parse(await res.json()).readiness.status).toBe("paused");
    const list = (await (await api(server, "/agent-status")).json()) as {
      items: { agentId: string; paused: boolean }[];
    };
    expect(list.items.find((s) => s.agentId === AGENT.polZine)?.paused).toBe(true);
    await post(false);
    expect((await profile(server, AGENT.polZine)).paused).toBe(false);
  });

  it("answers 404 for an agent of another space", async () => {
    const { server } = renderApp("/agents", polvera);
    const res = await api(server, `/agents/${AGENT.mavuBuilder}/profile`);
    expect(res.status).toBe(404);
  });
});

describe("agents list", () => {
  it("shows everyone as people, helpers apart, with no last message or unread", async () => {
    renderApp("/agents", { ...polvera, resume: false });
    expect(await screen.findByRole("heading", { name: "Your agents", level: 2 })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Helpers", level: 2 })).toBeTruthy();
    // The chat list sits beside the stage and has the same names: look only at the stage.
    const stage = within(document.querySelector<HTMLElement>(".agents-page")!);
    const tile = stage.getByRole("link", { name: /Zine Editor/ });
    expect(tile.getAttribute("href")).toBe(`/agents/${AGENT.polZine}`);
    // Researcher is mid-run in the fixtures: its tile says so.
    expect(await stage.findByRole("link", { name: /Researcher.*Working/s })).toBeTruthy();
    // Reviewer is delegate-only: it is listed, under Helpers.
    const helpers = stage.getByRole("heading", { name: "Helpers" }).closest("section")!;
    expect(within(helpers).getByRole("link", { name: /Reviewer/ })).toBeTruthy();
    expect(stage.queryByText(/unread/i)).toBeNull();
  });

  it("leads to the editor's new agent and to the marketplace", async () => {
    const { router } = renderApp("/agents", polvera);
    await screen.findByRole("heading", { name: "Your agents" });
    expect(screen.getByRole("link", { name: /Add a ready-made agent/ }).getAttribute("href")).toBe(
      "/plugins?show=agents",
    );
    await userEvent.click(screen.getAllByRole("button", { name: /New agent/ })[0]!);
    await waitFor(() => expect(router.state.location.pathname).toBe("/agents/new"));
  });

  it("says Paused and Can't start on the tiles that cannot work", async () => {
    renderApp("/agents", mavu);
    expect(await screen.findByRole("link", { name: /Release Manager.*Paused/s })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Builder.*Can't start/s })).toBeTruthy();
  });
});

describe("agent profile screen", () => {
  it("has Message as the primary and Edit as the secondary, above everything else", async () => {
    const { router } = renderApp(`/agents/${AGENT.polZine}`, polvera);
    const message = await screen.findByRole("button", { name: /^Message Zine Editor/ });
    // Message leads: the one filled button (sky, the colour of the conversation). Edit is an
    // edged pill beside it.
    expect(message.className).toContain("polvo-button--sky");
    const edit = screen.getByRole("button", { name: "Edit" });
    expect(edit.className).not.toMatch(/polvo-button--(sky|primary)/);
    // Reachable from the keyboard.
    message.focus();
    expect(document.activeElement).toBe(message);
    await userEvent.click(message);
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/chat/${threadOf(AGENT.polZine)}`),
    );
  });

  it("goes to the editor from Edit", async () => {
    const { router } = renderApp(`/agents/${AGENT.polZine}`, polvera);
    await userEvent.click(await screen.findByRole("button", { name: "Edit" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/agents/${AGENT.polZine}/edit`),
    );
  });

  it("describes what it knows, what it may touch and who it works with, in plain words", async () => {
    renderApp(`/agents/${AGENT.polLesson}`, polvera);
    expect(await screen.findByRole("heading", { name: "What it knows how to do" })).toBeTruthy();
    expect(await screen.findByRole("link", { name: /Lesson outline/ })).toBeTruthy();
    const stage = within(document.querySelector<HTMLElement>(".agent-profile")!);
    expect(stage.getByText("Works in book, a folder you gave it.")).toBeTruthy();
    expect(stage.getByRole("link", { name: /Researcher/ }).getAttribute("href")).toBe(
      `/agents/${AGENT.polResearch}`,
    );
    expect(stage.getByRole("link", { name: /Change who asks whom/ }).getAttribute("href")).toBe(
      `/team?agent=${AGENT.polLesson}`,
    );
    expect(stage.getByText(/Thinks with Claude Opus/)).toBeTruthy();
    // No raw ids or program jargon above the fold.
    expect(screen.queryByText(/harness/i)).toBeNull();
    expect(screen.queryByText("edit_file")).toBeNull();
  });

  it("shows a ready-made agent's update", async () => {
    renderApp(`/agents/${AGENT.polResearch}`, polvera);
    expect(await screen.findByText("An update is available.")).toBeTruthy();
    expect(screen.getByText(/From the marketplace, version 1.0.0/)).toBeTruthy();
  });

  it("says why an agent cannot work and how to fix it", async () => {
    const { router } = renderApp(`/agents/${AGENT.mavuBuilder}`, mavu);
    expect(await screen.findByText("Its program, Cursor, isn't signed in.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Open Cursor" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/plugins/cursor"));
  });

  it("opens the instructions only when asked", async () => {
    renderApp(`/agents/${AGENT.polZine}`, polvera);
    await screen.findByRole("button", { name: /^Message/ });
    expect(screen.queryByText(/One idea per page/)).toBeNull();
    await userEvent.click(await screen.findByRole("button", { name: /Read its instructions/ }));
    expect(await screen.findByText(/One idea per page/)).toBeTruthy();
  });

  it("pauses from the menu, with a way back", async () => {
    renderApp(`/agents/${AGENT.polZine}`, polvera);
    await screen.findByRole("button", { name: /^Message/ });
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Pause" }));
    expect(
      await screen.findByText("Zine Editor is paused.", { selector: ".polvo-banner__title" }),
    ).toBeTruthy();
    const banner = document.querySelector<HTMLElement>(".polvo-banner")!;
    await userEvent.click(within(banner).getByRole("button", { name: "Resume" }));
    await waitFor(() =>
      expect(
        screen.queryByText("Zine Editor is paused.", { selector: ".polvo-banner__title" }),
      ).toBeNull(),
    );
  });

  it("asks before deleting, says what is lost and kept, and then leaves", async () => {
    const { router, server } = renderApp(`/agents/${AGENT.polZine}`, polvera);
    await screen.findByRole("button", { name: /^Message/ });
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: /Delete Zine Editor/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/Its chat stays/)).toBeTruthy();
    expect(within(dialog).getByText("Delete Zine Editor?")).toBeTruthy();
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/agents"));
    const left = (await (await api(server, "/agents")).json()) as { items: { id: string }[] };
    expect(left.items.some((a) => a.id === AGENT.polZine)).toBe(false);
  });

  it("makes a copy that starts with the same setup", async () => {
    const { router, server } = renderApp(`/agents/${AGENT.polLesson}`, polvera);
    await screen.findByRole("button", { name: /^Message/ });
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Make a copy" }));
    await waitFor(() =>
      expect(router.state.location.pathname).not.toBe(`/agents/${AGENT.polLesson}`),
    );
    const list = (await (await api(server, "/agents")).json()) as {
      items: { name: string; skills: string[]; defaultWorkspaceId: string | null }[];
    };
    const copy = list.items.find((a) => a.name === "Lesson Writer copy");
    expect(copy?.skills).toHaveLength(1);
    expect(copy?.defaultWorkspaceId).not.toBeNull();
  });

  it("a delegate-only agent has no Message, and Edit leads", async () => {
    renderApp(`/agents/${AGENT.polReview}`, polvera);
    expect(await screen.findByRole("button", { name: "Edit" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Message/ })).toBeNull();
    expect(screen.getByText(/Only other agents ask it/)).toBeTruthy();
  });

  it("shows a banner with Try again when the agent cannot be loaded", async () => {
    renderApp(`/agents/${"00000000-0000-4000-8000-000000000000"}`, polvera);
    expect(await screen.findByText(/Couldn't load this agent/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});
