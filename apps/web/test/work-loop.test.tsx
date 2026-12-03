// The Work loop's first run (work loop first run design 2.5, 2.6): the goals on the routine's page,
// read-only, with the button that opens the main agent's chat with a draft; the toast when it is
// switched on without goals; and a routine's prompt shown as one line in the owner's chat.
import type { AutomationDto } from "@polvo/shared";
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
 * before goals, with no `requireGoals` and no `notify`.
 */
async function makeWorkLoop(
  server: MockServer,
  spaceId: string,
  agentId: string,
  { v2 = false }: { v2?: boolean } = {},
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
            input: { dailyChildCap: 8, awaitingOwnerCap: 6, fromHour: 6, toHour: 22, ...(v2 ? {} : { requireGoals: true }) },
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

async function openWorkLoop(spaceId: string, agentId: string, opts: { v2?: boolean } = {}) {
  const app = renderApp("/automations", { spaceId });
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
    const { router } = await openWorkLoop(SPACE.mavu, AGENT.mavuBuilder);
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
    await openWorkLoop(SPACE.mavu, AGENT.mavuBuilder, { v2: true });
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
    const { router } = await openWorkLoop(SPACE.mavu, AGENT.mavuBuilder);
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

describe("the routine's Its chat row", () => {
  it("says what will post there: nothing before goals, the first run that starts work when on with no chat", () => {
    const words = (thread: boolean, enabled: boolean, waitsForGoals = false) =>
      chatRowWords({ thread, enabled, waitsForGoals });
    expect(words(true, true, true)).toBe("Runs post here once you have goals.");
    expect(words(false, false, true)).toBe("Runs post here once you have goals.");
    expect(words(true, true)).toBe("Each run posts here, and you can answer from there.");
    expect(words(false, true)).toBe("Its first run that starts work will post here.");
    expect(words(false, false)).toBe("Switch it on and each run will post in your chats.");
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
