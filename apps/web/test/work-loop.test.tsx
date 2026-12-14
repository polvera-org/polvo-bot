// The Work loop on its page (#643): an ordinary routine, read steps and branches the owner can read
// and change, with no goals editor and no banner of its own; its agent step's Notify switch; and a
// routine's prompt shown as one line in the owner's chat.
import { MAIN_AGENT_REF, type AutomationDto } from "@polvo/shared";
import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MockServer } from "../src/mock";
import { AGENT, SPACE, threadOf } from "../src/mock/fixtures/ids";
import { mid } from "../src/mock/fixtures/chat";
import { T } from "../src/mock/types";
import { chatRowWords } from "../src/routes/automations/AutomationDetail";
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

const read = (id: string, type: string, label: string, x: number) => ({
  id,
  type,
  kind: "action",
  label,
  config: {},
  position: { x, y: 0 },
});
const branch = (id: string, label: string, left: string, op: string, right: string, x: number) => ({
  id,
  type: "core.branch",
  kind: "action",
  label,
  config: { left, op, right },
  position: { x, y: 0 },
});

/**
 * A Work loop as the bundle ships it (v6), asking `agentId`. `notify`: the agent step's field, left
 * out when undefined (a routine saved before the field).
 */
async function makeWorkLoop(
  server: MockServer,
  spaceId: string,
  agentId: string,
  o: { notify?: boolean | "left out" } = {},
): Promise<AutomationDto> {
  const res = await server.fetch("/api/automations", {
    method: "POST",
    headers: { "x-space-id": spaceId, "content-type": "application/json" },
    body: JSON.stringify({
      name: "Work loop",
      enabled: false,
      nodes: [
        { id: "when", type: "core.schedule", kind: "trigger", label: "Every hour", config: { at: "every 1h" }, position: { x: 0, y: 0 } },
        read("working", "core.read_agents_working", "Who is working now", 240),
        read("runs", "core.read_agent_runs", "Today's agent runs", 480),
        read("waiting", "core.read_waiting_on_owner", "What waits on you", 720),
        branch("idle", "Nobody working?", "{{nodes.working.output.idle}}", "eq", "true", 960),
        branch("from", "06:00 or later?", "{{nodes.runs.output.localHour}}", "gt", "5", 1200),
        branch("until", "Before 22:00?", "{{nodes.runs.output.localHour}}", "lt", "22", 1440),
        branch("cap", "Fewer than 8 children today?", "{{nodes.runs.output.childrenStarted}}", "lt", "8", 1680),
        branch("owner", "Fewer than 6 waiting on you?", "{{nodes.waiting.output.count}}", "lt", "6", 1920),
        {
          id: "loop",
          type: "core.prompt_agent",
          kind: "action",
          label: "Ask your main agent",
          config: { agentId, thread: "agent", prompt: "Work loop round. Follow the skill.", ...(o.notify === "left out" ? {} : { notify: o.notify ?? false }) },
          position: { x: 2160, y: 0 },
        },
      ],
      edges: [
        { id: "e1", source: "when", target: "working" },
        { id: "e2", source: "working", target: "runs" },
        { id: "e3", source: "runs", target: "waiting" },
        { id: "e4", source: "waiting", target: "idle" },
        { id: "e5", source: "idle", sourcePort: "true", target: "from" },
        { id: "e6", source: "from", sourcePort: "true", target: "until" },
        { id: "e7", source: "until", sourcePort: "true", target: "cap" },
        { id: "e8", source: "cap", sourcePort: "true", target: "owner" },
        { id: "e9", source: "owner", sourcePort: "true", target: "loop" },
      ],
    }),
  });
  expect(res.status).toBe(201);
  return (await res.json()) as AutomationDto;
}

describe("the Work loop's page (#643)", () => {
  it("is a routine like any other: its read steps and branches in the flow, no goals editor, no banner", async () => {
    const user = userEvent.setup();
    const app = renderApp("/automations", { spaceId: SPACE.polvera });
    const made = await makeWorkLoop(app.server, SPACE.polvera, MAIN_AGENT_REF);
    expect(made.issues ?? []).toEqual([]);
    await act(() => app.router.navigate(`/automations/${made.id}`));
    await screen.findByRole("heading", { level: 1, name: "Work loop" });
    const steps = screen.getByRole("region", { name: "What it does" });
    await user.click(await within(steps).findByRole("button", { name: /Show all 9 steps/ }));
    for (const label of ["Who is working now", "Today's agent runs", "What waits on you", "Nobody working?", "Fewer than 6 waiting on you?"])
      expect(within(steps).getByText(label)).toBeInTheDocument();
    // The step says what it asks, not "Pick who to ask".
    expect(within(steps).queryByText("Pick who to ask")).toBeNull();
    expect(within(steps).getByText("Work loop round. Follow the skill.")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /Goals/ })).toBeNull();
    expect(screen.queryByText(/No goals yet|can't lead yet|This space has no main agent/)).toBeNull();
    expect(screen.getByText("Switch it on and each run will post in your chats.")).toBeInTheDocument();
  });

  it("switched on: the plain toast, with no goals to set", async () => {
    const user = userEvent.setup();
    const app = renderApp("/automations", { spaceId: SPACE.polvera });
    const made = await makeWorkLoop(app.server, SPACE.polvera, MAIN_AGENT_REF);
    await act(() => app.router.navigate(`/automations/${made.id}`));
    await user.click(await screen.findByRole("switch"));
    expect(await screen.findByText("Work loop is on")).toBeInTheDocument();
    expect(screen.getByText("It will report in your chats.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Set goals" })).toBeNull();
  });

  /** Opens the loop's editor, then its agent step's Advanced fields, and gives the Notify switch. */
  async function notifySwitch(notify: boolean | "left out") {
    const user = userEvent.setup();
    const { server, router } = renderApp("/automations", { spaceId: SPACE.polvera, viewport: "phone" });
    const made = await makeWorkLoop(server, SPACE.polvera, AGENT.polLesson, { notify });
    await act(() => router.navigate(`/automations/${made.id}/edit`));
    await user.click(await screen.findByRole("button", { name: /^Ask your main agent\./ }, { timeout: 5000 }));
    await user.click(await screen.findByText("Advanced"));
    return screen.findByRole("switch", { name: /Notify me when it is done/ });
  }

  it("the agent step's Notify switch reads on when the field is left out, as the push does", async () => {
    expect(await notifySwitch("left out")).toBeChecked();
  });

  it("the Work loop's agent step has Notify off", async () => {
    expect(await notifySwitch(false)).not.toBeChecked();
  });
});

describe("the routine's Its chat row", () => {
  it("says what will post there: the first run that starts work when on with no chat", () => {
    expect(chatRowWords({ thread: true, enabled: true })).toBe("Each run posts here, and you can answer from there.");
    expect(chatRowWords({ thread: false, enabled: true })).toBe("Its first run that starts work will post here.");
    expect(chatRowWords({ thread: false, enabled: false })).toBe("Switch it on and each run will post in your chats.");
  });
});

describe("a routine's turn in the owner's chat", () => {
  it("shows the routine's prompt as one line until Show all", async () => {
    const user = userEvent.setup();
    const prompt = [
      "Work loop, today at 10:00 (today is 2026-12-03). Follow the \"Run the work loop\" skill.",
      "This routine's limits: it wakes you only from 06:00 to 22:00, when nobody is working.",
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
