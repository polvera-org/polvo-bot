import { MAIN_AGENT_REF, type AutomationDto } from "@polvo/shared";
import { configure, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AGENT, K, SPACE } from "../src/mock/fixtures/ids";
import { CHAT } from "../src/mock/fixtures/orchestration";
import { fid } from "../src/mock/ids";
import type { MockServer } from "../src/mock";
import { renderApp } from "./helpers";

// The editor arrives as its own chunk and checks the flow before it says "Ready to switch on".
// Waits return the moment their condition holds, so idle they cost nothing; the longer ceiling
// (the same one the chat tests use) only matters when the machine is busy with other suites.
configure({ asyncUtilTimeout: 3000 });

const polvera = { spaceId: SPACE.polvera };
const REVIEW = fid(K.automation, 202);
const ZINE = fid(K.automation, 203);

// xyflow measures with ResizeObserver, which jsdom lacks.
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

async function fetchAutomation(server: MockServer, id: string): Promise<AutomationDto> {
  const res = await server.fetch(`/api/automations/${id}`, {
    headers: { "x-space-id": SPACE.polvera },
  });
  return (await res.json()) as AutomationDto;
}

const pick = async (user: ReturnType<typeof userEvent.setup>, combo: RegExp, option: string) => {
  await user.click(screen.getByRole("combobox", { name: combo }));
  await user.click(await screen.findByRole("option", { name: option }));
};

const card = (label: string) =>
  screen.getByRole("button", { name: new RegExp(`^(Starts: )?${label}\\.`) });

describe("automation editor: a new one starts as a sentence", () => {
  it("When… ask… makes a whole, valid automation, and saving opens it", async () => {
    const user = userEvent.setup();
    const { router, server } = renderApp("/automations/new", { ...polvera, viewport: "phone" });
    expect(await screen.findByRole("heading", { name: "When…" })).toBeInTheDocument();
    expect(await screen.findByText("Or start from a ready-made one")).toBeInTheDocument();

    // Asked for what is missing, in words.
    await user.click(screen.getByRole("button", { name: "Make it" }));
    expect(screen.getByText("Pick who does it.")).toBeInTheDocument();

    await pick(user, /^It starts/, "When I press run");
    await pick(user, /^Ask/, "Researcher");
    await user.type(
      screen.getByRole("textbox", { name: "To" }),
      "Find three things worth a lesson.",
    );
    await user.click(screen.getByRole("button", { name: "Make it" }));

    // The flow opens with the three steps, and the check finds nothing to fix.
    expect(await screen.findByText("Ready to switch on")).toBeInTheDocument();
    expect(card("When I press run")).toBeInTheDocument();
    expect(card("Ask Researcher")).toBeInTheDocument();
    expect(card("Send me the answer")).toBeInTheDocument();
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Automation name" }).value).toBe(
      "Find three things worth a lesson",
    );

    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toMatch(/^\/automations\/[^/]+\/edit$/),
    );
    const id = router.state.location.pathname.split("/")[2]!;
    const saved = await fetchAutomation(server, id);
    expect(saved.enabled).toBe(false);
    expect(saved.issues).toEqual([]);
    expect(saved.nodes.map((n) => n.type)).toEqual([
      "core.manual",
      "core.prompt_agent",
      "core.send_message",
    ]);
    expect(saved.nodes[1]!.config).toMatchObject({ agentId: AGENT.polResearch });
    expect(saved.nodes[2]!.config).toEqual({ text: "{{nodes.ask.output.text}}" });
  });

  it("a ready-made one is added switched off and opens in the editor", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/automations/new", { ...polvera, viewport: "phone" });
    await user.click(await screen.findByRole("button", { name: /Morning summary/i }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/\/edit$/));
    expect(await screen.findByText("Ready to switch on")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "On" })).not.toBeChecked();
  });
});

describe("automation editor: the four ready-made automations", () => {
  it.each([
    "core/friday-changelog",
    "core/morning-summary",
    "core/plan-my-day",
    "core/weekly-memory-tidy",
  ])("%s installs and opens with nothing to fix", async (key) => {
    const { server } = renderApp("/automations", { ...polvera, viewport: "phone" });
    const res = await server.fetch("/api/automations/bundled/install", {
      method: "POST",
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      body: JSON.stringify({ key }),
    });
    expect(res.status).toBe(201);
    const made = (await res.json()) as AutomationDto;
    expect(made.issues).toEqual([]);
    expect(made.source?.edited).toBe(false);
    const { router } = {
      router: (await import("./helpers")).mountApp(`/automations/${made.id}/edit`).router,
    };
    expect(await screen.findAllByText("Ready to switch on")).not.toHaveLength(0);
    expect(router.state.location.pathname).toBe(`/automations/${made.id}/edit`);
  });
});

describe("automation editor: the list (phone)", () => {
  it("shows the steps in order, with add, move and remove on every step", async () => {
    const user = userEvent.setup();
    const { server } = renderApp(`/automations/${REVIEW}/edit`, { ...polvera, viewport: "phone" });
    const list = await screen.findByRole("list", { name: "Steps, in order" });
    expect(
      within(list)
        .getAllByRole("button", { name: /^(Starts: )?[A-Z].*\./ })
        .map((b) => b.getAttribute("aria-label")!.split(".")[0]),
    ).toEqual([
      "Starts: Every Friday at 15:00",
      "Ask Reviewer",
      "Wait for my OK",
      "Ask Lesson Writer",
    ]);
    // No canvas on a phone.
    expect(screen.queryByLabelText("The flow")).toBeNull();

    // Move "Ask Lesson Writer" up past the OK: a menu, no dragging.
    await user.click(screen.getByRole("button", { name: "More for Ask Lesson Writer" }));
    await user.click(await screen.findByRole("menuitem", { name: "Move up" }));
    expect(within(list).getAllByRole("button", { name: /\.\s/ })[2]).toHaveAccessibleName(
      /^Ask Lesson Writer\./,
    );

    // Remove it, then take it back.
    await user.click(screen.getByRole("button", { name: "More for Ask Lesson Writer" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    expect(screen.queryByRole("button", { name: /^Ask Lesson Writer\./ })).toBeNull();
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    expect(await screen.findByRole("button", { name: /^Ask Lesson Writer\./ })).toBeInTheDocument();

    // Add an "If… otherwise…" after the review: two paths appear.
    await user.click(screen.getByRole("button", { name: "Add a step after Ask Reviewer" }));
    await user.click(await screen.findByRole("button", { name: /If… otherwise…/ }));
    expect(await screen.findByText("If yes")).toBeInTheDocument();
    expect(screen.getByText("Otherwise")).toBeInTheDocument();
    // The new step opened, already checking the answer before it.
    await user.click(screen.getByRole("button", { name: "Done" }));

    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(async () => {
      const a = await fetchAutomation(server, REVIEW);
      expect(a.nodes.some((n) => n.type === "core.branch")).toBe(true);
    });
    const a = await fetchAutomation(server, REVIEW);
    const branch = a.nodes.find((n) => n.type === "core.branch")!;
    expect(branch.config).toEqual({ left: "{{nodes.review.output.text}}", op: "not_empty" });
    expect(a.edges.find((e) => e.source === branch.id)?.sourcePort).toBe("true");
    expect(a.edges.find((e) => e.target === branch.id)?.source).toBe("review");
  });
});

describe("automation editor: settings from the schema", () => {
  it("the schedule builder writes the real grammar and reads it back", async () => {
    const user = userEvent.setup();
    const { server } = renderApp(`/automations/${REVIEW}/edit`, { ...polvera, viewport: "phone" });
    await user.click(
      await screen.findByRole("button", { name: /^Starts: Every Friday at 15:00\./ }),
    );
    const when = screen.getByRole("group", { name: "When" });
    expect(within(when).getByText("Every Friday at 15:00")).toBeInTheDocument();
    await user.click(within(when).getByRole("button", { name: "Weekdays" }));
    expect(within(when).getByText("Every weekday at 15:00")).toBeInTheDocument();
    await pick(user, /^Hour/, "08");
    expect(within(when).getByText("Every weekday at 08:00")).toBeInTheDocument();
    // The card follows the settings.
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(card("Every weekday at 08:00")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(async () =>
      expect((await fetchAutomation(server, REVIEW)).nodes[0]!.config).toEqual({
        at: "mon,tue,wed,thu,fri 08:00",
      }),
    );
  });

  it("inserting a result shows a readable name and stores a real reference", async () => {
    const user = userEvent.setup();
    const { server } = renderApp(`/automations/${ZINE}/edit`, { ...polvera, viewport: "phone" });
    await user.click(await screen.findByRole("button", { name: /^Send me a message\./ }));
    const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
    expect(field.value).toBe("The zine's source: ⟨The title from “Read the article”⟩");

    field.setSelectionRange(field.value.length, field.value.length);
    await user.click(screen.getByRole("button", { name: "Insert a result into Message" }));
    await user.click(await screen.findByRole("button", { name: "Zine Editor's answer" }));
    expect(field.value).toBe("The zine's source: ⟨The title from “Read the article”⟩ ⟨Zine Editor's answer⟩");

    // One Backspace takes the whole chip.
    await user.type(field, "{Backspace}");
    expect(field.value).toBe("The zine's source: ⟨The title from “Read the article”⟩ ");
    await user.click(screen.getByRole("button", { name: "Insert a result into Message" }));
    await user.click(await screen.findByRole("button", { name: "Zine Editor's answer" }));

    await user.click(screen.getByRole("button", { name: "Done" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(async () =>
      expect(
        (await fetchAutomation(server, ZINE)).nodes.find((n) => n.id === "tell")!.config,
      ).toEqual({
        text: "The zine's source: {{nodes.publish.output.title}} {{nodes.build.output.text}}",
      }),
    );
  });
});

describe("automation editor: a step that asks the main agent", () => {
  it("shows the main agent on the step, and the picker offers Main agent (its name) first", async () => {
    const user = userEvent.setup();
    const { server, router } = renderApp("/automations", { ...polvera, viewport: "phone" });
    const res = await server.fetch("/api/automations", {
      method: "POST",
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      body: JSON.stringify({
        name: "Daily plan",
        enabled: false,
        nodes: [
          {
            id: "start",
            type: "core.manual",
            kind: "trigger",
            label: "By hand",
            config: {},
            position: { x: 0, y: 0 },
          },
          {
            id: "ask",
            type: "core.prompt_agent",
            kind: "action",
            label: "Plan the day",
            config: { agentId: MAIN_AGENT_REF, prompt: "Plan my day from what you know." },
            position: { x: 240, y: 0 },
          },
        ],
        edges: [{ id: "e1", source: "start", target: "ask" }],
      }),
    });
    expect(res.status).toBe(201);
    const made = (await res.json()) as AutomationDto;
    await router.navigate(`/automations/${made.id}/edit`);
    // Lesson Writer is Polvera's main agent: the step names it, not "Pick who to ask".
    const step = await screen.findByRole("button", { name: /^Plan the day\./ });
    expect(step).not.toHaveAccessibleName(/Pick who to ask/);
    await user.click(step);
    const who = await screen.findByRole("combobox", { name: /^Who to ask/ });
    expect(who).toHaveTextContent("Main agent (Lesson Writer)");
    await user.click(who);
    const names = (await screen.findAllByRole("option")).map((o) => o.textContent);
    expect(names[0]).toBe("Main agent (Lesson Writer)");
    expect(names).toContain("Lesson Writer");
    // Picking the agent itself writes its id; picking Main agent again writes the reference.
    await user.click(screen.getByRole("option", { name: "Lesson Writer" }));
    await pick(user, /^Who to ask/, "Main agent (Lesson Writer)");
    await user.click(screen.getByRole("button", { name: "Done" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(async () =>
      expect(
        (await fetchAutomation(server, made.id)).nodes.find((n) => n.id === "ask")!.config.agentId,
      ).toBe(MAIN_AGENT_REF),
    );
  });
});

describe("automation editor: an agent step that posts in a chat I picked", () => {
  const RECAP = fid(K.automation, 204);

  it("shows the chat picker only for another chat, with only that agent's open chats", async () => {
    const user = userEvent.setup();
    const { server } = renderApp(`/automations/${RECAP}/edit`, { ...polvera, viewport: "phone" });
    await user.click(await screen.findByRole("button", { name: /^Ask Zine Editor\./ }));
    await user.click(screen.getByText("Advanced"));
    const where = screen.getByRole("combobox", { name: /^Where the conversation goes/ });
    expect(where).toHaveTextContent("Another chat of mine with this agent");
    const chat = await screen.findByRole("combobox", { name: /^Chat/ });
    await waitFor(() => expect(chat).toHaveTextContent("Issue 2 retrospective"));

    await user.click(chat);
    const names = (await screen.findAllByRole("option")).map((o) => o.textContent);
    expect(names[0]).toBe("Main chat");
    expect(names).toContain("Print shop quotes");
    expect(names).toContain("Issue 2 retrospective");
    // Not an archived chat, and not another agent's.
    expect(names).not.toContain("Old tagline brainstorm");
    expect(names).not.toContain("Book build checks");
    await user.click(screen.getByRole("option", { name: "Print shop quotes" }));
    await user.click(screen.getByRole("button", { name: "Done" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(async () =>
      expect(
        (await fetchAutomation(server, RECAP)).nodes.find((n) => n.id === "recap")!.config,
      ).toMatchObject({ thread: "chat", threadId: CHAT.zinePrint }),
    );
  });

  it("another place drops the picked chat; another chat without one names the field", async () => {
    const user = userEvent.setup();
    const { server } = renderApp(`/automations/${RECAP}/edit`, { ...polvera, viewport: "phone" });
    await user.click(await screen.findByRole("button", { name: /^Ask Zine Editor\./ }));
    await user.click(screen.getByText("Advanced"));
    await pick(user, /^Where the conversation goes/, "My main chat with this agent");
    expect(screen.queryByRole("combobox", { name: /^Chat/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Done" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(async () => {
      const config = (await fetchAutomation(server, RECAP)).nodes.find((n) => n.id === "recap")!
        .config;
      expect(config.thread).toBe("agent");
      expect(config).not.toHaveProperty("threadId");
    });

    await user.click(screen.getByRole("button", { name: /^Ask Zine Editor\./ }));
    await user.click(screen.getByText("Advanced"));
    await pick(user, /^Where the conversation goes/, "Another chat of mine with this agent");
    const chat = await screen.findByRole("combobox", { name: /^Chat/ });
    await waitFor(() =>
      expect(chat).toHaveAccessibleDescription(/Pick the chat this step posts in\./),
    );
  });

  const zineApi = (server: MockServer, path: string, init: RequestInit = {}) =>
    server.fetch(`/api${path}`, {
      ...init,
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
    });

  const openRecapChat = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole("button", { name: /^Ask Zine Editor\./ }));
    await user.click(screen.getByText("Advanced"));
    return screen.findByRole("combobox", { name: /^Chat/ });
  };

  it("a picked chat older than the newest hundred still shows, with the main chat first", async () => {
    const user = userEvent.setup();
    const { server } = renderApp(`/automations/${RECAP}/edit`, { ...polvera, viewport: "phone" });
    // A hundred newer chats push the picked one, and the main chat, out of the newest page.
    for (let i = 1; i <= 100; i++)
      await zineApi(server, `/agents/${AGENT.polZine}/threads`, {
        method: "POST",
        body: JSON.stringify({ title: `Slack thread ${i}` }),
      });
    const page = (await (
      await zineApi(server, `/agents/${AGENT.polZine}/threads?children=false&limit=100`)
    ).json()) as { items: { id: string; isDefault: boolean }[] };
    expect(page.items.map((t) => t.id)).not.toContain(CHAT.zineRetro);
    expect(page.items.some((t) => t.isDefault)).toBe(false);

    const chat = await openRecapChat(user);
    await waitFor(() => expect(chat).toHaveTextContent("Issue 2 retrospective"));
    expect(chat).not.toHaveAccessibleDescription(/That chat is gone/);

    await user.click(chat);
    const names = (await screen.findAllByRole("option")).map((o) => o.textContent);
    expect(names[0]).toBe("Main chat");
    expect(names).toContain("Slack thread 100");
    expect(names).toContain("Issue 2 retrospective");
  });

  it("calls the picked chat gone once it is archived", async () => {
    const user = userEvent.setup();
    const { server } = renderApp(`/automations/${RECAP}/edit`, { ...polvera, viewport: "phone" });
    const archived = await zineApi(server, `/threads/${CHAT.zineRetro}`, {
      method: "PATCH",
      body: JSON.stringify({ archived: true }),
    });
    expect(archived.ok).toBe(true);
    const chat = await openRecapChat(user);
    await waitFor(() =>
      expect(chat).toHaveAccessibleDescription(/That chat is gone\. Pick another\./),
    );
    expect(chat).not.toHaveTextContent("Issue 2 retrospective");
    expect(chat).toBeEnabled();
  });

  it("calls the picked chat gone once it is deleted", async () => {
    const user = userEvent.setup();
    const { server } = renderApp(`/automations/${RECAP}/edit`, { ...polvera, viewport: "phone" });
    expect(
      (await zineApi(server, `/threads/${CHAT.zineRetro}`, { method: "DELETE" })).ok,
    ).toBe(true);
    const chat = await openRecapChat(user);
    await waitFor(() =>
      expect(chat).toHaveAccessibleDescription(/That chat is gone\. Pick another\./),
    );
  });

  it("says so when the chats cannot be read, instead of loading for ever", async () => {
    const user = userEvent.setup();
    const { server } = renderApp(`/automations/${RECAP}/edit`, { ...polvera, viewport: "phone" });
    const real = server.fetch;
    vi.spyOn(server, "fetch").mockImplementation((url, init) =>
      String(url).includes(`/agents/${AGENT.polZine}/threads`)
        ? Promise.resolve(
            new Response(JSON.stringify({ error: { code: "internal", message: "down" } }), {
              status: 500,
              headers: { "content-type": "application/json" },
            }),
          )
        : real(url, init),
    );
    const chat = await openRecapChat(user);
    await waitFor(() =>
      expect(chat).toHaveAccessibleDescription(/Could not load the chats\. Try again\./),
    );
    expect(chat).not.toHaveTextContent("Loading chats…");
    expect(chat).not.toHaveAccessibleDescription(/That chat is gone/);
  });
});

describe("automation editor: a main-agent step that holds a chat of another agent", () => {
  const FORMER =
    "The chat this step posts in belongs to your former main agent. Pick a chat of your main agent's in the step.";

  it("the picker says the chat is the former main agent's, and a run fails saying so", async () => {
    const user = userEvent.setup();
    const { server, router } = renderApp("/automations", { ...polvera, viewport: "phone" });
    const api = (path: string, init: RequestInit = {}) =>
      server.fetch(`/api${path}`, {
        ...init,
        headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      });
    // Issue 2 retrospective is Zine Editor's chat; Lesson Writer is Polvera's main agent now.
    const res = await api("/automations", {
      method: "POST",
      body: JSON.stringify({
        name: "Recap in a chat",
        enabled: false,
        nodes: [
          {
            id: "start",
            type: "core.manual",
            kind: "trigger",
            label: "By hand",
            config: {},
            position: { x: 0, y: 0 },
          },
          {
            id: "ask",
            type: "core.prompt_agent",
            kind: "action",
            label: "Recap the week",
            config: {
              agentId: MAIN_AGENT_REF,
              prompt: "Recap the week.",
              thread: "chat",
              threadId: CHAT.zineRetro,
            },
            position: { x: 240, y: 0 },
          },
        ],
        edges: [{ id: "e1", source: "start", target: "ask" }],
      }),
    });
    expect(res.status).toBe(201);
    const made = (await res.json()) as AutomationDto;

    await router.navigate(`/automations/${made.id}/edit`);
    await user.click(await screen.findByRole("button", { name: /^Recap the week\./ }));
    await user.click(screen.getByText("Advanced"));
    const chat = await screen.findByRole("combobox", { name: /^Chat/ });
    await waitFor(() =>
      expect(chat).toHaveAccessibleDescription(
        /That chat belongs to your former main agent\. Pick a chat of your main agent's\./,
      ),
    );
    expect(chat).not.toHaveAccessibleDescription(/That chat is gone/);

    const started = (await (
      await api(`/automations/${made.id}/run`, { method: "POST", body: "{}" })
    ).json()) as { id: string };
    await waitFor(
      async () => {
        const run = (await (await api(`/automation-runs/${started.id}`)).json()) as {
          status: string;
          nodes: { nodeId: string; error: string | null }[];
        };
        expect(run.status).toBe("failed");
        expect(run.nodes.find((n) => n.nodeId === "ask")!.error).toBe(FORMER);
      },
      { timeout: 8000 },
    );
  }, 20_000);
});

describe("automation editor: problems, saving and switching on", () => {
  it("puts the problem on its step, saves while off, and refuses to switch on", async () => {
    const user = userEvent.setup();
    const { server } = renderApp(`/automations/${ZINE}/edit`, { ...polvera, viewport: "phone" });
    expect(await screen.findByRole("button", { name: "1 thing to fix" })).toBeInTheDocument();
    expect(
      screen.getByText("You can save now. It switches on once these are fixed."),
    ).toBeInTheDocument();
    expect(card("Read the article")).toHaveAccessibleName(/1 thing to fix/);
    expect(card("Send me a message")).not.toHaveAccessibleName(/to fix/);

    // A step that only reads asks nobody.
    expect(within(card("Read the article")).queryByText("Asks you first")).toBeNull();

    // Saving with a problem works while it is off.
    const name = screen.getByRole("textbox", { name: "Automation name" });
    await user.clear(name);
    await user.type(name, "Check the zine");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(async () =>
      expect((await fetchAutomation(server, ZINE)).name).toBe("Check the zine"),
    );

    // Switching on is refused, with what to fix and where.
    await user.click(screen.getByRole("switch", { name: "On" }));
    const dialog = await screen.findByRole("dialog", { name: "It can't switch on yet" });
    expect(within(dialog).getByText(/needs a value for "url"/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Show me" }));
    const field = await screen.findByRole("textbox", { name: /^url$/i });
    expect(field).toHaveAccessibleDescription(/needs a value for "url"/);
    expect((await fetchAutomation(server, ZINE)).enabled).toBe(false);

    // Fixed: it can be switched on.
    await user.type(field, "https://example.com/zine");
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(await screen.findByText("Ready to switch on")).toBeInTheDocument();
    await user.click(screen.getByRole("switch", { name: "On" }));
    await waitFor(async () => expect((await fetchAutomation(server, ZINE)).enabled).toBe(true));
  });
});

describe("automation editor: run it now", () => {
  it("lights up step by step, waits for an OK, and ends with the results a tap away", async () => {
    const user = userEvent.setup();
    renderApp(`/automations/${REVIEW}/edit`, { ...polvera, viewport: "phone" });
    await screen.findByText("Ready to switch on");
    await user.click(screen.getByRole("button", { name: "Run it now" }));
    expect(
      await screen.findByRole("button", { name: "Yes, go on" }, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(card("Ask Reviewer")).toHaveAccessibleName(/Done$/);
    expect(card("Wait for my OK")).toHaveAccessibleName(/Waiting for your OK$/);
    expect(screen.getByText("Waiting for your OK.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Yes, go on" }));
    expect(
      await screen.findByText("It worked. Tap a step to see what it made.", undefined, {
        timeout: 4000,
      }),
    ).toBeInTheDocument();
    expect(card("Ask Lesson Writer")).toHaveAccessibleName(/Done$/);
    expect(screen.getByRole("link", { name: "See the whole run" })).toHaveAttribute(
      "href",
      expect.stringMatching(new RegExp(`^/automations/${REVIEW}/runs/`)),
    );
    await user.click(card("Ask Reviewer"));
    expect(screen.getByRole("region", { name: "This run" })).toBeInTheDocument();
  });
});

describe("automation editor: the flow on a wide screen", () => {
  it("draws the steps with add on every connection and at the end", async () => {
    renderApp(`/automations/${REVIEW}/edit`, polvera);
    expect(await screen.findByLabelText("The flow")).toBeInTheDocument();
    // Connections (and their add buttons) are drawn once xyflow has measured the cards, which
    // jsdom cannot do. Until then the cards are in the page but hidden, so they are read by
    // attribute here.
    const labels = () =>
      [...document.querySelectorAll(".aed-step__main")].map(
        (b) => b.getAttribute("aria-label")!.split(".")[0],
      );
    await waitFor(() => expect(labels()).toHaveLength(4));
    expect(labels()).toEqual([
      "Starts: Every Friday at 15:00",
      "Ask Reviewer",
      "Wait for my OK",
      "Ask Lesson Writer",
    ]);
    expect(
      document.querySelector('[aria-label="Add a step after Ask Lesson Writer"]'),
    ).not.toBeNull();
    expect(screen.getByRole("radio", { name: "List" })).toBeInTheDocument();
  });
});

describe("automation editor: ready-made ones that are set up per repository", () => {
  it("the row points to the GitHub settings and the install is refused in words", async () => {
    const user = userEvent.setup();
    const { router, server } = renderApp("/automations/new", { ...polvera, viewport: "phone" });
    const row = await screen.findByRole("link", { name: /Review and fix issues/i });
    expect(row).toHaveAttribute("href", "/settings/github");

    const res = await server.fetch("/api/automations/bundled/install", {
      method: "POST",
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      body: JSON.stringify({ key: "github/review-resolve-prs", pluginId: "github" }),
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { message: string } }).error.message).toMatch(/set up per repository/);

    await user.click(row);
    await waitFor(() => expect(router.state.location.pathname).toBe("/settings/github"));
  });
});
