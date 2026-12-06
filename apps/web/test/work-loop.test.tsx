// The Work loop's first run (work loop first run design 2.5, 2.6): the goals on the routine's page,
// read-only, with the button that opens the main agent's chat with a draft; the toast when it is
// switched on without goals; and a routine's prompt shown as one line in the owner's chat. Before
// the goals, a banner when the loop's agent can't lead (Can lead off) or is gone, and the toast to
// match.
import { MAIN_AGENT_REF, type AutomationDto } from "@polvo/shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MockServer } from "../src/mock";
import { AGENT, SPACE, threadOf } from "../src/mock/fixtures/ids";
import { mid } from "../src/mock/fixtures/chat";
import { T } from "../src/mock/types";
import { chatRowWords } from "../src/routes/automations/AutomationDetail";
import { readDraft } from "../src/routes/chat/drafts";
import { renderApp } from "./helpers";

// xyflow (the editor, one tap away) measures with ResizeObserver, which jsdom lacks.
beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

/**
 * A Work loop as the bundle ships it, asking `agentId` (the space's main agent). `v2`: as it was
 * before goals, with no `requireGoals` and no `notify`. `v3`: before the lead gate, with
 * `requireGoals` and no `requireLead`.
 */
async function makeWorkLoop(
  server: MockServer,
  spaceId: string,
  agentId: string,
  { v2 = false, v3 = false }: { v2?: boolean; v3?: boolean } = {},
): Promise<AutomationDto> {
  const res = await server.fetch("/api/automations", {
    method: "POST",
    headers: { "x-space-id": spaceId, "content-type": "application/json" },
    body: JSON.stringify({
      name: "Work loop",
      enabled: false,
      nodes: [
        { id: "when", type: "core.schedule", kind: "trigger", label: "Every hour", config: { at: "every 1h" }, position: { x: 0, y: 0 } },
        {
          id: "status",
          type: "core.call_tool",
          kind: "action",
          label: "Read the work status",
          config: {
            tool: "work_status",
            input: {
              dailyChildCap: 8,
              awaitingOwnerCap: 6,
              fromHour: 6,
              toHour: 22,
              ...(v2 ? {} : { requireGoals: true }),
              ...(v2 || v3 ? {} : { requireLead: true }),
            },
          },
          position: { x: 240, y: 0 },
        },
        {
          id: "go",
          type: "core.branch",
          kind: "action",
          label: "Free to start work?",
          config: { left: "{{nodes.status.output.go}}", op: "eq", right: "true" },
          position: { x: 480, y: 0 },
        },
        {
          id: "loop",
          type: "core.prompt_agent",
          kind: "action",
          label: "Ask your main agent",
          config: { agentId, thread: "agent", prompt: "Work loop round. Follow the skill.", ...(v2 ? {} : { notify: false }) },
          position: { x: 720, y: 0 },
        },
      ],
      edges: [
        { id: "e1", source: "when", target: "status" },
        { id: "e2", source: "status", target: "go" },
        { id: "e3", source: "go", sourcePort: "true", target: "loop" },
      ],
    }),
  });
  expect(res.status).toBe(201);
  return (await res.json()) as AutomationDto;
}

/**
 * Opens a Work loop asking `agentId`. `canLead` sets the agent's Can lead first (Builder, Mavu's
 * main agent in the fixtures, has it off; Lesson Writer has it on).
 */
async function openWorkLoop(
  spaceId: string,
  agentId: string,
  opts: { v2?: boolean; v3?: boolean; canLead?: boolean } = {},
) {
  const app = renderApp("/automations", { spaceId });
  if (opts.canLead !== undefined)
    app.server.db.table<{ id: string; canLead: boolean }>(T.agents).update(agentId, { canLead: opts.canLead });
  const made = await makeWorkLoop(app.server, spaceId, agentId, opts);
  await act(() => app.router.navigate(`/automations/${made.id}`));
  await screen.findByRole("heading", { level: 1, name: "Work loop" });
  return { ...app, made };
}

describe("the work loop's goals on its page", () => {
  it("lists the goals read-only, and Re-plan opens the agent's chat with a draft, unsent", async () => {
    const user = userEvent.setup();
    const { router } = await openWorkLoop(SPACE.polvera, AGENT.polLesson);
    const group = await screen.findByRole("region", { name: /Goals/ });
    // Lesson Writer can lead: no banner about it.
    expect(screen.queryByText(/can't lead yet/)).toBeNull();
    expect(
      within(group)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual([
      "Finish chapter 4. Done when: milestone Chapter 4 has no open issues",
      "Print-ready PDF build. Done when: #31 closed",
    ]);
    expect(within(group).getByText("Goals change only in your chat with Lesson Writer.")).toBeInTheDocument();
    // No way to type goals here: no text box in the group.
    expect(within(group).queryByRole("textbox")).toBeNull();
    await user.click(within(group).getByRole("button", { name: /Re-plan with Lesson Writer/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/chat/${threadOf(AGENT.polLesson)}`));
    expect(readDraft(threadOf(AGENT.polLesson))).toBe("Let's re-plan the work loop's goals.");
  });

  it("with no goals, says the loop starts nothing until they are agreed, and offers to set them", async () => {
    const user = userEvent.setup();
    const { router } = await openWorkLoop(SPACE.mavu, AGENT.mavuBuilder, { canLead: true });
    expect(await screen.findByText("No goals yet")).toBeInTheDocument();
    expect(
      screen.getByText(/The work loop starts nothing until you and Builder agree on your first goals\./),
    ).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /Goals/ })).toBeNull();
    // Its chat says nothing until there are goals, and the row says so.
    expect(screen.getByText("Runs post here once you have goals.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Set goals with Builder" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/chat/${threadOf(AGENT.mavuBuilder)}`));
    expect(readDraft(threadOf(AGENT.mavuBuilder))).toBe("Let's set the work loop's first goals.");
  });

  it("an older Work loop that does not wait for goals says updating it makes it wait", async () => {
    await openWorkLoop(SPACE.mavu, AGENT.mavuBuilder, { v2: true, canLead: true });
    expect(await screen.findByText("No goals yet")).toBeInTheDocument();
    expect(
      screen.getByText(
        "This copy starts work without goals. Update it from the Market and it waits until you and Builder agree on your first goals.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/checks quietly/)).toBeNull();
    // It runs as before, so its chat row is the usual one.
    expect(screen.queryByText("Runs post here once you have goals.")).toBeNull();
  });

  /** Opens the loop's editor, then its agent step's Advanced fields, and gives the Notify switch. */
  async function notifySwitch(opts: { v2?: boolean }) {
    const user = userEvent.setup();
    const { server, router } = renderApp("/automations", { spaceId: SPACE.polvera, viewport: "phone" });
    const made = await makeWorkLoop(server, SPACE.polvera, AGENT.polLesson, opts);
    await act(() => router.navigate(`/automations/${made.id}/edit`));
    await user.click(await screen.findByRole("button", { name: /^Ask your main agent\./ }, { timeout: 5000 }));
    await user.click(await screen.findByText("Advanced"));
    return screen.findByRole("switch", { name: /Notify me when it is done/ });
  }

  it("the agent step's Notify switch reads on when the field is left out, as the push does", async () => {
    expect(await notifySwitch({ v2: true })).toBeChecked();
  });

  it("the Work loop's agent step has Notify off", async () => {
    expect(await notifySwitch({})).not.toBeChecked();
  });

  it("a note the server could not read says so, with the same way to set goals", async () => {
    const app = renderApp("/automations", { spaceId: SPACE.polvera });
    app.server.db.table<{ id: string; state: string }>("workLoopGoals").update(SPACE.polvera, { state: "unreadable" });
    const made = await makeWorkLoop(app.server, SPACE.polvera, AGENT.polLesson);
    await act(() => app.router.navigate(`/automations/${made.id}`));
    expect(await screen.findByText("Couldn't read your goals")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Set goals with Lesson Writer" })).toBeInTheDocument();
  });

  it("switched on without goals: the toast says it starts nothing, offers Set goals, and suggests the brief", async () => {
    const user = userEvent.setup();
    const { router } = await openWorkLoop(SPACE.mavu, AGENT.mavuBuilder, { canLead: true });
    await screen.findByText("No goals yet");
    await user.click(await screen.findByRole("switch"));
    const toast = await screen.findByText("Work loop is on");
    const box = toast.closest(".polvo-toast") as HTMLElement;
    expect(
      within(box).getByText(
        "It starts nothing until you set goals with Builder. Add the Morning brief too: it asks for goals each morning.",
      ),
    ).toBeInTheDocument();
    await user.click(within(box).getByRole("button", { name: "Set goals" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/chat/${threadOf(AGENT.mavuBuilder)}`));
    expect(readDraft(threadOf(AGENT.mavuBuilder))).toBe("Let's set the work loop's first goals.");
  });

  it("switched on with goals set: the plain toast, and no Set goals", async () => {
    const user = userEvent.setup();
    await openWorkLoop(SPACE.polvera, AGENT.polLesson);
    await screen.findByRole("region", { name: /Goals/ });
    await user.click(await screen.findByRole("switch"));
    expect(await screen.findByText("Work loop is on")).toBeInTheDocument();
    expect(
      screen.getByText("It will report in your chats. Add the Morning brief too: it sums up the board each morning."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Set goals" })).toBeNull();
  });
});

describe("the work loop's agent can't lead", () => {
  it("says so before the goals, and the button opens the agent's settings on Advanced", async () => {
    const user = userEvent.setup();
    const { router } = await openWorkLoop(SPACE.mavu, AGENT.mavuBuilder);
    const title = await screen.findByText("Builder can't lead yet");
    const banner = title.closest(".polvo-banner") as HTMLElement;
    expect(
      within(banner).getByText("So the work loop starts nothing. Switch on Can lead in its settings, under Advanced."),
    ).toBeInTheDocument();
    // Before the goals state, which still shows below it.
    const goals = await screen.findByText("No goals yet");
    expect(banner.compareDocumentPosition(goals) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Its runs wake no one, so its chat says nothing until it can lead.
    expect(screen.getByText("Runs post here once Builder can lead.")).toBeInTheDocument();
    await user.click(within(banner).getByRole("button", { name: "Open Builder's settings" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/agents/${AGENT.mavuBuilder}/edit`));
    expect(router.state.location.search).toBe("?focus=advanced");
  });

  it("an agent whose Can lead is absent reads as off, as its settings show it", async () => {
    const app = renderApp("/automations", { spaceId: SPACE.polvera });
    app.server.db.table<{ id: string; canLead?: boolean }>(T.agents).update(AGENT.polLesson, { canLead: undefined });
    const made = await makeWorkLoop(app.server, SPACE.polvera, AGENT.polLesson);
    await act(() => app.router.navigate(`/automations/${made.id}`));
    expect(await screen.findByText("Lesson Writer can't lead yet")).toBeInTheDocument();
  });

  it("a deleted agent reads as gone: the banner, its chat row, and Choose an agent opens its step", async () => {
    const user = userEvent.setup();
    const app = renderApp("/automations", { spaceId: SPACE.polvera });
    const made = await makeWorkLoop(app.server, SPACE.polvera, AGENT.polLesson);
    app.server.db.table(T.agents).remove(AGENT.polLesson);
    await act(() => app.router.navigate(`/automations/${made.id}`));
    const title = await screen.findByText("The agent this routine asks is gone");
    const banner = title.closest(".polvo-banner") as HTMLElement;
    expect(
      within(banner).getByText("So the work loop starts nothing. Choose another agent in the step that asks it."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/can't lead yet/)).toBeNull();
    // Its runs wake no one, so its chat says nothing until there is an agent to ask.
    expect(screen.getByText("Runs post here once you choose an agent for it.")).toBeInTheDocument();
    await user.click(within(banner).getByRole("button", { name: "Choose an agent" }));
    await waitFor(() => expect(app.router.state.location.pathname).toBe(`/automations/${made.id}/edit`));
    expect(app.router.state.location.search).toBe("?step=loop");
    // The editor opens on the step that asks the agent.
    expect(
      await screen.findByRole("complementary", { name: "Ask your main agent" }, { timeout: 5000 }),
    ).toBeInTheDocument();
  });

  it("an unswapped agent key (core/lead) reads as gone, and it can't be switched on", async () => {
    const app = renderApp("/automations", { spaceId: SPACE.polvera });
    const made = await makeWorkLoop(app.server, SPACE.polvera, "core/lead");
    await act(() => app.router.navigate(`/automations/${made.id}`));
    expect(await screen.findByText("The agent this routine asks is gone")).toBeInTheDocument();
    expect(screen.getByText("Runs post here once you choose an agent for it.")).toBeInTheDocument();
    // The server refuses to switch it on while its agent is gone, so no switch-on toast can say so.
    expect(await screen.findByRole("switch")).toBeDisabled();
  });

  it("says nothing about a gone agent while the agents list is still loading", async () => {
    const app = renderApp("/automations", { spaceId: SPACE.polvera });
    const made = await makeWorkLoop(app.server, SPACE.polvera, AGENT.polLesson);
    app.server.db.table(T.agents).remove(AGENT.polLesson);
    // Hold the agents list: every agent looks missing until it comes.
    const real = app.server.fetch;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    app.server.fetch = async (url, init) => {
      if (/\/agents$/.test(String(url)) && (init?.method ?? "GET") === "GET") await held;
      return real(url, init);
    };
    await act(() => app.queryClient.resetQueries({ predicate: (q) => q.queryKey.at(-1) === "agents" }));
    await act(() => app.router.navigate(`/automations/${made.id}`));
    await screen.findByRole("heading", { level: 1, name: "Work loop" });
    await screen.findByRole("region", { name: /Goals/ });
    expect(screen.queryByText("The agent this routine asks is gone")).toBeNull();
    expect(screen.queryByText("Runs post here once you choose an agent for it.")).toBeNull();
    // Once it has come, the gone agent shows.
    release();
    expect(await screen.findByText("The agent this routine asks is gone")).toBeInTheDocument();
  });

  it("an older copy without the lead gate shows the banner, and its chat row stays the usual one", async () => {
    await openWorkLoop(SPACE.mavu, AGENT.mavuBuilder, { v3: true });
    expect(await screen.findByText("Builder can't lead yet")).toBeInTheDocument();
    expect(screen.queryByText("Runs post here once Builder can lead.")).toBeNull();
    expect(screen.getByText("Runs post here once you have goals.")).toBeInTheDocument();
  });

  it("switched on: the toast says it starts nothing until the agent can lead, and opens its settings", async () => {
    const user = userEvent.setup();
    const { router } = await openWorkLoop(SPACE.mavu, AGENT.mavuBuilder);
    await screen.findByText("Builder can't lead yet");
    await user.click(await screen.findByRole("switch"));
    const toast = await screen.findByText("Work loop is on");
    const box = toast.closest(".polvo-toast") as HTMLElement;
    expect(
      within(box).getByText("It starts nothing until Builder can lead. Switch on Can lead in Builder's settings."),
    ).toBeInTheDocument();
    expect(within(box).queryByRole("button", { name: "Set goals" })).toBeNull();
    await user.click(within(box).getByRole("button", { name: "Open settings" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/agents/${AGENT.mavuBuilder}/edit`));
  });

  it("the Morning brief, which starts no work, shows no banner", async () => {
    const app = renderApp("/automations", { spaceId: SPACE.mavu });
    const res = await app.server.fetch("/api/automations", {
      method: "POST",
      headers: { "x-space-id": SPACE.mavu, "content-type": "application/json" },
      body: JSON.stringify({
        name: "Morning brief",
        enabled: false,
        nodes: [
          { id: "when", type: "core.schedule", kind: "trigger", label: "Daily", config: { at: "daily 08:00" }, position: { x: 0, y: 0 } },
          { id: "status", type: "core.call_tool", kind: "action", label: "Read the work status", config: { tool: "work_status", input: {} }, position: { x: 240, y: 0 } },
          { id: "brief", type: "core.prompt_agent", kind: "action", label: "Brief", config: { agentId: AGENT.mavuBuilder, thread: "agent", prompt: "Brief me." }, position: { x: 480, y: 0 } },
        ],
        edges: [
          { id: "e1", source: "when", target: "status" },
          { id: "e2", source: "status", target: "brief" },
        ],
      }),
    });
    const made = (await res.json()) as AutomationDto;
    await act(() => app.router.navigate(`/automations/${made.id}`));
    await screen.findByRole("heading", { level: 1, name: "Morning brief" });
    await screen.findByText("No goals yet");
    expect(screen.queryByText(/can't lead yet/)).toBeNull();
  });
});

describe("a work loop that asks the main agent by reference (MAIN_AGENT_REF)", () => {
  it("reads the main agent: its name on the step, its goals chat, and Can lead from it", async () => {
    const user = userEvent.setup();
    // Lesson Writer is Polvera's main agent (the only one that can lead).
    const { router } = await openWorkLoop(SPACE.polvera, MAIN_AGENT_REF);
    const group = await screen.findByRole("region", { name: /Goals/ });
    expect(screen.queryByText(/can't lead yet/)).toBeNull();
    expect(screen.queryByText("The agent this routine asks is gone")).toBeNull();
    // The step says what it asks, not "Pick who to ask".
    const steps = screen.getByRole("region", { name: "What it does" });
    expect(within(steps).queryByText("Pick who to ask")).toBeNull();
    expect(within(steps).getByText("Work loop round. Follow the skill.")).toBeInTheDocument();
    await user.click(within(group).getByRole("button", { name: /Re-plan with Lesson Writer/ }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/chat/${threadOf(AGENT.polLesson)}`),
    );
  });

  it("follows a change of main agent with no edit: the new one's Can lead is read", async () => {
    const app = renderApp("/automations", { spaceId: SPACE.mavu });
    const made = await makeWorkLoop(app.server, SPACE.mavu, MAIN_AGENT_REF);
    // Making Builder the main agent turns its Can lead on; then the owner turns it off.
    const res = await app.server.fetch(`/api/agents/${AGENT.mavuBuilder}/main`, {
      method: "POST",
      headers: { "x-space-id": SPACE.mavu },
    });
    expect(res.ok).toBe(true);
    app.server.db
      .table<{ id: string; canLead: boolean }>(T.agents)
      .update(AGENT.mavuBuilder, { canLead: false });
    await act(() => app.router.navigate(`/automations/${made.id}`));
    expect(await screen.findByText("Builder can't lead yet")).toBeInTheDocument();
    expect(screen.getByText("Runs post here once Builder can lead.")).toBeInTheDocument();
  });

  it("with no main agent in the space, says so, and the button opens the agents list", async () => {
    const user = userEvent.setup();
    // Mavu has no agent with Can lead and none stored as main.
    const { router } = await openWorkLoop(SPACE.mavu, MAIN_AGENT_REF);
    const title = await screen.findByText("This space has no main agent");
    const banner = title.closest(".polvo-banner") as HTMLElement;
    expect(
      within(banner).getByText(
        "So the work loop starts nothing. Open an agent and choose Make main agent.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("The agent this routine asks is gone")).toBeNull();
    expect(screen.getByText("Runs post here once the space has a main agent.")).toBeInTheDocument();
    await user.click(within(banner).getByRole("button", { name: "Open agents" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/agents"));
  });
});

describe("the routine's Its chat row", () => {
  it("says what will post there: nothing before goals, the first run that starts work when on with no chat", () => {
    const words = (thread: boolean, enabled: boolean, waitsForGoals = false) =>
      chatRowWords({ thread, enabled, waitsForGoals });
    expect(words(true, true, true)).toBe("Runs post here once you have goals.");
    expect(words(false, false, true)).toBe("Runs post here once you have goals.");
    expect(words(true, true)).toBe("Each run posts here, and you can answer from there.");
    expect(words(false, true)).toBe("Its first run that starts work will post here.");
    expect(words(false, false)).toBe("Switch it on and each run will post in your chats.");
    // Waiting for its agent to lead comes first.
    expect(chatRowWords({ thread: true, enabled: true, waitsForGoals: true, waitsForLead: "Ori" })).toBe(
      "Runs post here once Ori can lead.",
    );
    // An agent that is gone comes before both.
    expect(chatRowWords({ thread: false, enabled: true, waitsForGoals: true, agentGone: true })).toBe(
      "Runs post here once you choose an agent for it.",
    );
  });
});

describe("a routine's turn in the owner's chat", () => {
  it("shows the routine's prompt as one line until Show all", async () => {
    const user = userEvent.setup();
    const prompt = [
      "Work loop, today at 10:00 (today is 2026-12-03). Follow the \"Run the work loop\" skill.",
      "Gate: dailyChildCap 8, awaitingOwnerCap 6, fromHour 6, toHour 22, requireGoals true.",
    ].join("\n");
    const { server, router } = renderApp("/", { spaceId: SPACE.mavu });
    server.db.table<{ id: string; author: string; text: string }>(T.messages).update(mid(302, 0), { author: "automation", text: prompt });
    await act(() => router.navigate(`/chat/${threadOf(AGENT.mavuBuilder)}`));
    const from = await screen.findByText("From an automation");
    const bubble = from.closest(".bubble") as HTMLElement;
    expect(bubble.querySelector(".bubble__text--line")).not.toBeNull();
    const more = within(bubble).getByRole("button", { name: "Show all" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    await user.click(more);
    expect(bubble.querySelector(".bubble__text--line")).toBeNull();
    expect(within(bubble).getByRole("button", { name: "Show less" })).toHaveAttribute("aria-expanded", "true");
  });

  it("an automation's post that started no run (a summary, a plan) stays whole", async () => {
    const post = [
      "Morning summary, Thursday.",
      "Three pull requests wait for you; the release branch is green.",
      "Today: the date bug, then the onboarding copy.",
    ].join("\n");
    const { server, router } = renderApp("/", { spaceId: SPACE.mavu });
    server.db
      .table<{ id: string; author: string; text: string; runId: string | null }>(T.messages)
      .update(mid(302, 0), { author: "automation", text: post, runId: null });
    await act(() => router.navigate(`/chat/${threadOf(AGENT.mavuBuilder)}`));
    const from = await screen.findByText("From an automation");
    const bubble = from.closest(".bubble") as HTMLElement;
    expect(bubble.querySelector(".bubble__text--line")).toBeNull();
    expect(within(bubble).queryByRole("button", { name: "Show all" })).toBeNull();
    expect(bubble).toHaveTextContent("Today: the date bug, then the onboarding copy.");
  });

  it("the owner's own message is not clamped to a line", async () => {
    renderApp(`/chat/${threadOf(AGENT.mavuBuilder)}`, { spaceId: SPACE.mavu });
    const own = await screen.findByText("Fix the date formatting bug on the history screen");
    const bubble = own.closest(".bubble") as HTMLElement;
    expect(bubble.querySelector(".bubble__text--line")).toBeNull();
    expect(within(bubble).queryByRole("button", { name: "Show all" })).toBeNull();
  });
});
