import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { PLUGINS_REFRESH_MS } from "../src/api";
import { spaceKey } from "../src/api/queryClient";
import {
  MOCK_ANTIGRAVITY_SIGN_IN_URL,
  MOCK_CODEX_SIGN_IN_CODE,
  MOCK_CODEX_SIGN_IN_URL,
  MOCK_SIGN_IN_STATE,
  MOCK_SIGN_IN_URL,
} from "../src/mock/domains/plugins";
import { SPACE } from "../src/mock/fixtures/ids";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { mountApp, renderApp, startMockServer } from "./helpers";

const polvera = { spaceId: SPACE.polvera };
const cobu = { spaceId: SPACE.cobu };
const mavu = { spaceId: SPACE.mavu };

interface PluginRow {
  id: string;
  state: { enabled: boolean; secretsSet: string[] };
}
async function plugins(server: ReturnType<typeof renderApp>["server"], space: string) {
  const res = await server.fetch("/api/plugins", { headers: { "x-space-id": space } });
  return ((await res.json()) as { items: PluginRow[] }).items;
}
async function automations(server: ReturnType<typeof renderApp>["server"], space: string) {
  const res = await server.fetch("/api/automations", { headers: { "x-space-id": space } });
  return ((await res.json()) as { items: { name: string; enabled: boolean }[] }).items;
}

/** The installed section's cards, in the order shown. */
const cards = () =>
  [...document.querySelectorAll<HTMLElement>(".plugins-installed .plugin-card")];
const cardOf = (name: string) =>
  cards().find((c) => c.querySelector(".plugin-card__name")?.textContent === name);

describe("plugins list", () => {
  it("shows every installed plugin as a card, with an honest mark, and no version numbers", async () => {
    renderApp("/plugins", polvera);
    const installed = await screen.findByRole("region", { name: "Installed" });
    // Research is on but has no key: it comes first among the plugins that are not harnesses, and
    // says why.
    const other = within(installed).getByRole("region", { name: "Other" });
    const listed = within(installed)
      .getAllByRole("article")
      .map((a) => a.querySelector(".plugin-card__name")?.textContent);
    expect(
      within(other)
        .getAllByRole("article")
        .map((a) => a.querySelector(".plugin-card__name")?.textContent)[0],
    ).toBe("Research");
    expect(listed).toEqual(expect.arrayContaining(["Claude Code", "Cursor", "Slack"]));
    const research = cardOf("Research")!;
    expect(research).toHaveTextContent("Needs attention");
    expect(research).toHaveTextContent(/web search key/);
    expect(cardOf("Claude Code")).toHaveTextContent("Working");
    expect(cardOf("Cursor")).toHaveTextContent("Off");
    expect(cardOf("Slack")).toHaveTextContent("Off");
    expect(screen.getByText(/needs attention/i, { selector: "[role=alert], div, p" })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/\b1\.0\.0\b/);
    // The marketplace is on the page itself, under the cards (#624): no link away to it.
    expect(await screen.findByRole("region", { name: "Marketplace" })).toBeInTheDocument();
    expect(within(screen.getByRole("main")).queryByRole("link", { name: /^Marketplace/ })).toBeNull();
  });

  it("opens a plugin from its gear", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/plugins", polvera);
    await user.click(await screen.findByRole("link", { name: "Configure Claude Code" }));
    expect(router.state.location.pathname).toBe("/plugins/claude");
  });

  it("marks a lost Slack connection in COBU", async () => {
    renderApp("/plugins", cobu);
    await screen.findByRole("region", { name: "Installed" });
    const slack = cardOf("Slack")!;
    expect(slack).toHaveTextContent("Needs attention");
    expect(slack).toHaveTextContent(/lost its connection/);
  });
});

/** One subsection of Installed ("Harnesses" or "Other"): its cards' names, in the order shown. */
async function namesIn(group: "Harnesses" | "Other") {
  const installed = await screen.findByRole("region", { name: "Installed" });
  return within(within(installed).getByRole("region", { name: group }))
    .getAllByRole("article")
    .map((a) => a.querySelector(".plugin-card__name")?.textContent);
}

describe("installed: harnesses, then the other plugins", () => {
  it("lists the programs agents think with first, then everything else", async () => {
    renderApp("/plugins", polvera);
    const installed = await screen.findByRole("region", { name: "Installed" });
    const groups = within(installed)
      .getAllByRole("region")
      .map((r) => r.getAttribute("aria-label") ?? r.querySelector("h3")?.textContent);
    expect(groups).toEqual(["Harnesses", "Other"]);
    const harnesses = await namesIn("Harnesses");
    expect([...harnesses].sort()).toEqual(
      ["Antigravity", "Claude Code", "Codex", "Cursor", "crabagent", "pi"].sort(),
    );
    const other = await namesIn("Other");
    expect(other).toEqual(expect.arrayContaining(["Research", "GitHub", "Voice calls", "Slack"]));
    expect(other).not.toEqual(expect.arrayContaining(["Claude Code"]));
  });

  it("checks every harness that is on again, from the Harnesses heading", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/plugins", polvera);
    const harnesses = within(
      within(await screen.findByRole("region", { name: "Installed" })).getByRole("region", {
        name: "Harnesses",
      }),
    );
    const real = server.fetch.bind(server);
    const checked: string[] = [];
    vi.spyOn(server, "fetch").mockImplementation((url, init) => {
      const m = /\/plugins\/([^/]+)\/health$/.exec(String(url));
      if (m && init?.method === "POST") checked.push(m[1] ?? "");
      return real(url, init);
    });
    await user.click(harnesses.getByRole("button", { name: "Check again" }));
    expect(await screen.findByText("Checked again")).toBeInTheDocument();
    // Claude Code is the one harness on in the demo space; the ones switched off are left alone.
    expect(checked).toEqual(["claude"]);
  });

  it("says so when checking again fails", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/plugins", polvera);
    await screen.findByRole("region", { name: "Harnesses" });
    const real = server.fetch.bind(server);
    vi.spyOn(server, "fetch").mockImplementation((url, init) =>
      /\/health$/.test(String(url)) && init?.method === "POST"
        ? Promise.resolve(
            new Response(JSON.stringify({ error: { code: "internal", message: "down" } }), {
              status: 500,
              headers: { "content-type": "application/json" },
            }),
          )
        : real(url, init),
    );
    await user.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByText("Couldn't check. Try again.")).toBeInTheDocument();
  });

  it("with no harness on, says the agents cannot answer, and has nothing to check", async () => {
    const server = startMockServer();
    setActiveSpaceId(SPACE.polvera);
    await server.fetch("/api/plugins/claude", {
      method: "PATCH",
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    mountApp("/plugins");
    const harnesses = within(await screen.findByRole("region", { name: "Harnesses" }));
    expect(
      await harnesses.findByText(/No program is switched on in this space/),
    ).toBeInTheDocument();
    expect(harnesses.queryByRole("button", { name: "Check again" })).toBeNull();
  });

  it("a harness that needs you says so on its card, and its gear opens the way to connect it", async () => {
    const user = userEvent.setup();
    const server = startMockServer();
    setActiveSpaceId(SPACE.polvera);
    await server.fetch("/api/plugins/claude/demo", {
      method: "POST",
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      body: JSON.stringify({ scenario: "not_installed" }),
    });
    const { router } = mountApp("/plugins");
    await screen.findByRole("region", { name: "Harnesses" });
    await waitFor(() => expect(cardOf("Claude Code")).toHaveTextContent("Needs attention"));
    expect((await namesIn("Harnesses"))[0]).toBe("Claude Code");
    await user.click(screen.getByRole("link", { name: "Configure Claude Code" }));
    expect(router.state.location.pathname).toBe("/plugins/claude");
    expect(await screen.findByRole("button", { name: "Install Claude Code" })).toBeInTheDocument();
  });

  it("names, on its card, a harness that works without asking you first", async () => {
    const server = startMockServer();
    setActiveSpaceId(SPACE.polvera);
    await server.fetch("/api/plugins/claude", {
      method: "PATCH",
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      body: JSON.stringify({ config: { approvals: "auto" } }),
    });
    mountApp("/plugins");
    await screen.findByRole("region", { name: "Harnesses" });
    await waitFor(() =>
      expect(cardOf("Claude Code")).toHaveTextContent("Works without asking you first"),
    );
    expect(cardOf("Cursor")).not.toHaveTextContent("Works without asking you first");
  });
});

describe("installed cards", () => {
  it("the switch patches only `enabled`, and a plugin keeps its settings when switched off and on", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/plugins", polvera);
    await screen.findByRole("region", { name: "Installed" });

    // Every request body the page sends, so the switch's can be read: it must be { enabled } only.
    const sent: { method: string; url: string; body: unknown }[] = [];
    const mock = server.fetch.bind(server);
    vi.spyOn(server, "fetch").mockImplementation((url, init) => {
      if (init && typeof init.body === "string")
        sent.push({ method: init.method ?? "GET", url, body: JSON.parse(init.body) as unknown });
      return mock(url, init);
    });

    // Claude Code is on, and agents here think with it: the card's switch asks first.
    await user.click(within(cardOf("Claude Code")!).getByRole("switch", { name: "Claude Code" }));
    const ask = await screen.findByRole("dialog", { name: "Switch off Claude Code?" });
    await user.click(within(ask).getByRole("button", { name: "Switch off" }));
    await waitFor(() => expect(cardOf("Claude Code")).toHaveTextContent("Off"));
    const row = () =>
      server.db.table<{ id: string; enabled: boolean; config: Record<string, unknown> }>(
        "pluginStates",
      ).get(`${SPACE.polvera}:claude`)!;
    expect(row().enabled).toBe(false);
    // The switch sent only `enabled`: never the config (which is kept) nor a key.
    expect(sent.filter((r) => r.url === "/api/plugins/claude" && r.method === "PATCH").at(-1)?.body).toEqual({
      enabled: false,
    });

    // Save a setting on its page, then come back and switch it off and on again.
    await user.click(within(cardOf("Claude Code")!).getByRole("link", { name: "Configure Claude Code" }));
    await user.click(await screen.findByRole("button", { name: /^Advanced/ }));
    const box = await screen.findByLabelText(/Where Claude Code is installed/, {
      selector: "input",
    });
    await user.clear(box);
    await user.type(box, "/opt/claude/bin/claude");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await screen.findByRole("button", { name: /Advanced/ });
    const saved = (await plugins(server, SPACE.polvera)).find((p) => p.id === "claude")! as unknown as {
      state: { config: Record<string, unknown> };
    };
    expect(JSON.stringify(saved.state.config)).toContain("/opt/claude/bin/claude");

    // On again (the card says Off now), then off and on once more: the settings stay.
    await user.click(await screen.findByRole("switch", { name: "Claude Code" }));
    await waitFor(() => expect(row().enabled).toBe(true));
    await user.click(screen.getByRole("switch", { name: "Claude Code" }));
    await user.click(await screen.findByRole("button", { name: "Switch off" }));
    await waitFor(() => expect(row().enabled).toBe(false));
    expect(row().config).toMatchObject({ binaryPath: "/opt/claude/bin/claude" });
    await user.click(await screen.findByRole("switch", { name: "Claude Code" }));
    await waitFor(() => expect(row().enabled).toBe(true));
    expect(row().config).toMatchObject({ binaryPath: "/opt/claude/bin/claude" });
  });

  it("holds every switch while one is saving, so no answer is lost", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/plugins", polvera);
    await screen.findByRole("region", { name: "Installed" });
    // Let the patch out only when the test says so.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const mock = server.fetch.bind(server);
    vi.spyOn(server, "fetch").mockImplementation(async (url, init) => {
      if (init?.method === "PATCH") await held;
      return mock(url, init);
    });

    await user.click(within(cardOf("GitHub")!).getByRole("switch", { name: "GitHub" }));
    // GitHub is saving: every other card's switch waits too, so a second click cannot drop
    // the first one's answer (its toast or Undo).
    await waitFor(() =>
      expect(within(cardOf("Voice calls")!).getByRole("switch", { name: "Voice calls" })).toBeDisabled(),
    );
    release();
    await waitFor(() =>
      expect(within(cardOf("Voice calls")!).getByRole("switch", { name: "Voice calls" })).toBeEnabled(),
    );
  });

  it("switching off something agents rely on asks first, and keeps the settings when confirmed", async () => {
    const user = userEvent.setup();
    renderApp("/plugins", polvera);
    await screen.findByRole("region", { name: "Installed" });
    await user.click(within(cardOf("Research")!).getByRole("switch", { name: "Research" }));
    const dialog = await screen.findByRole("dialog", { name: "Switch off Research?" });
    expect(dialog).toHaveTextContent("Morning research digest");
    await user.click(within(dialog).getByRole("button", { name: "Switch off" }));
    await waitFor(() => expect(cardOf("Research")).toHaveTextContent("Off"));
  });
});

describe("plugin page", () => {
  it("answers three questions in order", async () => {
    renderApp("/plugins/claude", polvera);
    await screen.findByRole("heading", { level: 1, name: "Claude Code" });
    const heads = (await screen.findAllByRole("heading", { level: 2 })).map((h) => h.textContent);
    const mine = heads.filter((h) =>
      /^(What it adds|Is it working\?|What it needs from you)$/.test(h ?? ""),
    );
    expect(mine).toEqual(["What it adds", "Is it working?", "What it needs from you"]);
    expect(screen.getByText("Your agents can:")).toBeInTheDocument();
    expect(
      await screen.findByText(/Claude Code 2\.1\.332 is installed and signed in/),
    ).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Claude Code" })).toBeChecked();
  });

  it("Try it shows the answer", async () => {
    const user = userEvent.setup();
    renderApp("/plugins/claude", polvera);
    await user.click(await screen.findByRole("button", { name: "Try it" }));
    expect(await screen.findByText(/I can hear you/)).toBeInTheDocument();
  });

  it("Try it failing says what to do and offers another go", async () => {
    const user = userEvent.setup();
    renderApp("/plugins/claude", polvera);
    await user.click(await screen.findByText("Demo states"));
    await user.click(screen.getByRole("button", { name: "Working, but Try it fails" }));
    await user.click(await screen.findByRole("button", { name: "Try it" }));
    expect(await screen.findByText(/credit balance is too low/)).toBeInTheDocument();
    expect(screen.getByText(/Add credit to the account/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("says plainly when the program is not signed in, with the fix", async () => {
    renderApp("/plugins/cursor", mavu);
    expect(await screen.findByText("Cursor is installed but not signed in.")).toBeInTheDocument();
    expect(screen.getAllByText("cursor-agent login").length).toBeGreaterThan(0);
    expect(screen.getByRole("heading", { level: 1 }).parentElement).toHaveTextContent(
      /Needs attention/,
    );
  });

  it("reaches 'not installed' by hand and checks again", async () => {
    const user = userEvent.setup();
    renderApp("/plugins/claude", polvera);
    await screen.findByText(/is installed and signed in/);
    await user.click(screen.getByText("Demo states"));
    await user.click(screen.getByRole("button", { name: "Not installed" }));
    expect(
      await screen.findByText("Claude Code is not installed on this machine."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByText(/Checked just now/)).toBeInTheDocument();
  });

  it("an unknown plugin id gets a plain page", async () => {
    renderApp("/plugins/nope", polvera);
    expect(await screen.findByText("That plugin is not part of polvo")).toBeInTheDocument();
  });
});

describe("settings", () => {
  it("a missing key is named on the field, and a server problem sits next to it", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/plugins/research", polvera);
    expect(await screen.findByText(/cannot search the web yet/)).toBeInTheDocument();
    expect(await screen.findByText("Not saved yet. polvo needs this one.")).toBeInTheDocument();

    const box = screen.getByLabelText(/Web search key/, { selector: "input" });
    expect(box).toHaveAttribute("type", "password");
    await user.type(box, "not-a-key");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    expect(
      await screen.findByText("A web search key starts with pplx-. Copy the whole key."),
    ).toBeInTheDocument();
    // What was typed stays; nothing was saved.
    expect(box).toHaveValue("not-a-key");
    const before = await plugins(server, SPACE.polvera);
    expect(before.find((p) => p.id === "research")?.state.secretsSet).toEqual([]);

    await user.clear(box);
    await user.type(box, "pplx-abc123");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    expect(
      await screen.findByRole("button", { name: "Replace web search key" }),
    ).toBeInTheDocument();
    expect(screen.queryByDisplayValue("pplx-abc123")).toBeNull();
    expect(
      (await screen.findAllByText(/Working\. Web search, feeds and GitHub all answer/)).length,
    ).toBeGreaterThan(0);
    // The value is never sent back.
    const after = await plugins(server, SPACE.polvera);
    expect(after.find((p) => p.id === "research")?.state.secretsSet).toEqual(["sonarKey"]);
    expect(JSON.stringify(after)).not.toContain("pplx-abc123");
  });

  it("checks a number and keeps optional fields marked", async () => {
    const user = userEvent.setup();
    renderApp("/plugins/research", polvera);
    await user.click(await screen.findByRole("button", { name: /^Advanced/ }));
    const field = () =>
      screen.getByLabelText(/Most stories to read each time/, { selector: "input" });
    await screen.findByLabelText(/Most stories to read each time/, { selector: "input" });
    fireEvent.change(field(), { target: { value: "lots" } });
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    expect(await screen.findByText("Enter a number, like 20.")).toBeInTheDocument();
    fireEvent.change(field(), { target: { value: "99" } });
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    expect(await screen.findByText("Choose a whole number from 1 to 50.")).toBeInTheDocument();
    expect(screen.getAllByText("optional").length).toBeGreaterThan(2);
  });

  it("Billing shows pay per use when nothing was chosen, and offers no Not set (m2)", async () => {
    const user = userEvent.setup();
    renderApp("/plugins/cursor", polvera);
    const billing = await screen.findByRole("combobox", { name: "Billing" });
    expect(billing).toHaveTextContent("Pay per use (API prices)");
    await user.click(billing);
    const choices = within(await screen.findByRole("listbox")).getAllByRole("option");
    expect(choices.map((o) => o.textContent)).toEqual([
      "Pay per use (API prices)",
      "Subscription (flat plan)",
    ]);
  });

  it("asks before leaving with unsaved settings", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/plugins/slack", polvera);
    const id = await screen.findByLabelText(/Your Slack member ID/, { selector: "input" });
    await user.type(id, "U01ABCDE23");
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(
      await screen.findByRole("dialog", { name: "Leave without saving?" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(router.state.location.pathname).toBe("/plugins/slack");
  });
});

/** The "Off for now." reason of a locked toggle, found by what its button is called. */
/** The engineer's settings sit under the page's "Advanced" (settings-simplify §5). */
const openAdvanced = async (user: ReturnType<typeof userEvent.setup>) =>
  user.click(await screen.findByRole("button", { name: /^Advanced/ }));

const lockSaying = (button: string): HTMLElement | undefined =>
  screen.queryAllByText(/Off for now\./).find((el) => el.textContent?.includes(`Press ${button}`));

describe("Continue chats", () => {
  it("the switch is off and disabled with the reason until Check continue passes, then it can be saved on", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/plugins/cursor", polvera);
    await openAdvanced(user);

    const toggle = await screen.findByRole("switch", { name: "Continue chats (experimental)" });
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(lockSaying("Check continue")).toHaveTextContent(/Not checked yet/);
    // The server refuses it too, whatever the page does.
    const refused = await server.fetch("/api/plugins/cursor", {
      method: "PATCH",
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      body: JSON.stringify({ config: { continueChats: true } }),
    });
    expect(refused.status).toBe(400);

    await user.click(screen.getByRole("button", { name: "Check continue" }));
    expect(await screen.findByText(/remembered the first prompt/)).toBeInTheDocument();
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(lockSaying("Check continue")).toBeUndefined();
    await user.click(toggle);
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(async () => {
      const after = await plugins(server, SPACE.polvera);
      expect(
        (after.find((p) => p.id === "cursor")?.state as { config?: Record<string, unknown> })
          ?.config?.continueChats,
      ).toBe(true);
    });
    expect(toggle).toHaveAttribute("aria-checked", "true");
  });

  it(`an open plugin page reads again every ${PLUGINS_REFRESH_MS / 1000} s, so a switch the server turned off shows off`, async () => {
    // Fake before the page mounts, so the poll's timer is one the test can move.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const { server, queryClient } = renderApp("/plugins/cursor", polvera);
      await openAdvanced(user);

      const toggle = await screen.findByRole("switch", { name: "Continue chats (experimental)" });
      await user.click(screen.getByRole("button", { name: "Check continue" }));
      await waitFor(() => expect(toggle).toBeEnabled());
      await user.click(toggle);
      await user.click(screen.getByRole("button", { name: "Save settings" }));
      await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));

      const queries = queryClient
        .getQueryCache()
        .findAll({ queryKey: spaceKey(SPACE.polvera, "plugins") });
      expect(queries).toHaveLength(1);
      const live = queries[0]!.observers.find(
        (o) => o.options.refetchInterval === PLUGINS_REFRESH_MS,
      );
      expect(live?.options.refetchIntervalInBackground).toBe(false);

      // The server switches it off on its own (a later check failed): the stored row says off.
      const rows = server.db.table<{ id: string; config: Record<string, unknown> }>("pluginStates");
      const id = `${SPACE.polvera}:cursor`;
      rows.update(id, { config: { ...rows.get(id)!.config, continueChats: false } });
      await act(() => vi.advanceTimersByTimeAsync(PLUGINS_REFRESH_MS + 50));
      await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "false"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("as the real kernel: a failed check says so, and a stored on is switched off, so a later pass shows off until saved", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/plugins/cursor", polvera);
    await openAdvanced(user);

    const toggle = await screen.findByRole("switch", { name: "Continue chats (experimental)" });
    await user.click(screen.getByRole("button", { name: "Check continue" }));
    await waitFor(() => expect(toggle).toBeEnabled());
    await user.click(toggle);
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));

    const demo = (scenario: string) =>
      server.fetch("/api/plugins/cursor/demo", {
        method: "POST",
        headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
        body: JSON.stringify({ scenario }),
      });
    await demo("try_fails");
    await user.click(screen.getByRole("button", { name: "Check continue" }));
    await waitFor(() =>
      expect(lockSaying("Check continue")).toHaveTextContent(/The last check did not pass/),
    );
    const cursorConfig = async () =>
      (
        (await plugins(server, SPACE.polvera)).find((p) => p.id === "cursor")?.state as {
          config?: Record<string, unknown>;
        }
      )?.config?.continueChats;
    expect(await cursorConfig()).toBe(false);

    await demo("ok");
    await user.click(screen.getByRole("button", { name: "Check continue" }));
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(await screen.findByText(/with Cursor 2025\.11\.06/)).toBeInTheDocument();
  });

  it("the plugins list does not poll", async () => {
    const { queryClient } = renderApp("/plugins", polvera);
    await screen.findByRole("link", { name: /Claude/ });
    const queries = queryClient
      .getQueryCache()
      .findAll({ queryKey: spaceKey(SPACE.polvera, "plugins") });
    expect(queries[0]!.observers.every((o) => !o.options.refetchInterval)).toBe(true);
  });
});

describe("Polvo's tools", () => {
  it("the switch is off and disabled until Check tools passes; Check continue does not unlock it", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/plugins/cursor", polvera);
    await openAdvanced(user);

    const toggle = await screen.findByRole("switch", { name: "Polvo's tools (experimental)" });
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(lockSaying("Check tools")).toHaveTextContent(/Not checked yet/);
    const refused = await server.fetch("/api/plugins/cursor", {
      method: "PATCH",
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      body: JSON.stringify({ config: { appTools: true } }),
    });
    expect(refused.status).toBe(400);

    await user.click(screen.getByRole("button", { name: "Check continue" }));
    expect(await screen.findByText(/remembered the first prompt/)).toBeInTheDocument();
    expect(toggle).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Check tools" }));
    expect(await screen.findByText(/called polvo's test tool/)).toBeInTheDocument();
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(lockSaying("Check tools")).toBeUndefined();
    await user.click(toggle);
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(async () => {
      const after = await plugins(server, SPACE.polvera);
      expect(
        (after.find((p) => p.id === "cursor")?.state as { config?: Record<string, unknown> })
          ?.config?.appTools,
      ).toBe(true);
    });
    expect(toggle).toHaveAttribute("aria-checked", "true");
  });

  it("as the real kernel: a failed Check tools says so and switches the stored on off; Continue chats keeps its own state", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/plugins/cursor", polvera);
    await openAdvanced(user);

    const tools = await screen.findByRole("switch", { name: "Polvo's tools (experimental)" });
    const resume = screen.getByRole("switch", { name: "Continue chats (experimental)" });
    await user.click(screen.getByRole("button", { name: "Check tools" }));
    await waitFor(() => expect(tools).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Check continue" }));
    await waitFor(() => expect(resume).toBeEnabled());
    await user.click(tools);
    await user.click(resume);
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(tools).toHaveAttribute("aria-checked", "true"));

    await server.fetch("/api/plugins/cursor/demo", {
      method: "POST",
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      body: JSON.stringify({ scenario: "try_fails" }),
    });
    await user.click(screen.getByRole("button", { name: "Check tools" }));
    expect(await screen.findByText(/Polvo's tools stays off/)).toBeInTheDocument();
    await waitFor(() =>
      expect(lockSaying("Check tools")).toHaveTextContent(/The last check did not pass/),
    );
    const config = async () =>
      (
        (await plugins(server, SPACE.polvera)).find((p) => p.id === "cursor")?.state as {
          config?: Record<string, unknown>;
        }
      )?.config;
    expect((await config())?.appTools).toBe(false);
    expect((await config())?.continueChats).toBe(true);
    expect(lockSaying("Check continue")).toBeUndefined();
  });
});

describe("switching", () => {
  it("switching on without the keys is allowed and says what is missing", async () => {
    const user = userEvent.setup();
    renderApp("/plugins/slack", polvera);
    await user.click(await screen.findByRole("switch", { name: "Slack" }));
    expect(
      (
        await screen.findAllByText(
          /Slack is not set up yet\. It needs the bot token, app token and member ID\./,
        )
      ).length,
    ).toBeGreaterThan(0);
    expect(screen.getByRole("switch", { name: "Slack" })).toBeChecked();
  });

  it("switching off Research names the automation that goes with it", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/plugins/research", polvera);
    await user.click(await screen.findByRole("switch", { name: "Research" }));
    const dialog = await screen.findByRole("dialog", { name: "Switch off Research?" });
    expect(dialog).toHaveTextContent("Morning research digest");
    expect(dialog).toHaveTextContent(/stay off when you switch Research back on/);
    await user.click(within(dialog).getByRole("button", { name: "Switch off" }));
    await waitFor(() => expect(screen.getByRole("switch", { name: "Research" })).not.toBeChecked());
    const digest = (await automations(server, SPACE.polvera)).find(
      (a) => a.name === "Morning research digest",
    );
    expect(digest?.enabled).toBe(false);
  });

  it("switching off the only program says no agent can answer", async () => {
    const user = userEvent.setup();
    renderApp("/plugins/claude", polvera);
    await user.click(await screen.findByRole("switch", { name: "Claude Code" }));
    const dialog = await screen.findByRole("dialog", { name: "Switch off Claude Code?" });
    expect(dialog).toHaveTextContent("Lesson Writer");
    expect(dialog).toHaveTextContent(/only program switched on/);
    await user.click(within(dialog).getByRole("button", { name: "Keep it on" }));
    expect(screen.getByRole("switch", { name: "Claude Code" })).toBeChecked();
  });

  it("switching off something nobody relies on is instant, with Undo", async () => {
    const user = userEvent.setup();
    renderApp("/plugins/slack", cobu);
    await user.click(await screen.findByRole("switch", { name: "Slack" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(screen.getByRole("switch", { name: "Slack" })).not.toBeChecked());
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(screen.getByRole("switch", { name: "Slack" })).toBeChecked());
  });
});

describe("plugins in direction A", () => {
  const faces = (el: ParentNode) => el.querySelectorAll(".polvo-agent-avatar, .polvo-character");

  it("shows only the plugins the app has, each as a card with an icon, a mark, a gear and a switch, and no face", async () => {
    const { server } = renderApp("/plugins", polvera);
    await screen.findByRole("region", { name: "Installed" });
    const have = (
      (await (
        await server.fetch("/api/plugins", { headers: { "x-space-id": SPACE.polvera } })
      ).json()) as { items: { id: string; name: string }[] }
    ).items;
    expect(cards().map((c) => c.querySelector("article")?.id ?? c.id)).toHaveLength(have.length);
    for (const p of have) {
      const card = cardOf(p.name);
      expect(card, p.name).toBeDefined();
      expect(card!.querySelector(".plugin-card__icon svg")).not.toBeNull();
      // the state is said in words, beside the name
      expect(card!.querySelector(".plugin-card__line .polvo-badge")).not.toBeNull();
      expect(within(card!).getByRole("link", { name: `Configure ${p.name}` })).toHaveAttribute(
        "href",
        `/plugins/${p.id}`,
      );
      expect(within(card!).getByRole("switch", { name: p.name })).toBeInTheDocument();
    }
    // the screen itself (the app's own bar and roster aside) draws no character
    const page = document.querySelector(".plugins-page") as HTMLElement;
    expect(page).not.toBeNull();
    expect(faces(page)).toHaveLength(0);
  });

  it("marks the status the way an agent's state is marked, and Try it answers with no mascot", async () => {
    const user = userEvent.setup();
    renderApp("/plugins/claude", polvera);
    await screen.findByText(/is installed and signed in/);
    const mark = () => document.querySelector(".plugin-status__mark")?.getAttribute("data-tone");
    expect(mark()).toBe("ok");
    await user.click(screen.getByRole("button", { name: "Try it" }));
    expect(await screen.findByText(/I can hear you/)).toBeInTheDocument();
    const page = document.querySelector(".plugin") as HTMLElement;
    expect(page).not.toBeNull();
    expect(faces(page)).toHaveLength(0);
    await user.click(screen.getByText("Demo states"));
    await user.click(screen.getByRole("button", { name: "Not installed" }));
    await screen.findByText("Claude Code is not installed on this machine.");
    expect(mark()).toBe("bad");
  });

  it("stays quiet about a plugin that is switched off and would not work yet", async () => {
    renderApp("/plugins/slack", polvera);
    expect(
      await screen.findByText("It is switched off, and would not work yet."),
    ).toBeInTheDocument();
    expect(document.querySelector(".plugin-status__mark")).toHaveAttribute("data-tone", "off");
  });

  it("asks before switching off in plain words: no mascot, and an ink yes, not a flame one", async () => {
    const user = userEvent.setup();
    renderApp("/plugins/research", polvera);
    await user.click(await screen.findByRole("switch", { name: "Research" }));
    const dialog = await screen.findByRole("dialog", { name: "Switch off Research?" });
    expect(faces(dialog)).toHaveLength(0);
    const yes = within(dialog).getByRole("button", { name: "Switch off" });
    expect(yes).toHaveClass("polvo-button--primary");
    expect(yes).not.toHaveClass("polvo-button--danger");
  });

  it("shows a ready-made agent a plugin brings in that agent's own look", async () => {
    renderApp("/plugins/slack", polvera);
    const ready = await screen.findByRole("region", { name: "Ready-made" });
    const row = await within(ready).findByRole("link", { name: /Support Triage/ });
    expect(row.querySelector(".polvo-agent-avatar")).not.toBeNull();
  });
});

describe("the harness CLI this server installs (the mock plays the workspace container)", () => {
  /** A fresh mock in this demo state, then the page. */
  async function openIn(scenario: string, id = "claude") {
    const server = startMockServer();
    setActiveSpaceId(SPACE.polvera);
    await server.fetch(`/api/plugins/${id}/demo`, {
      method: "POST",
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      body: JSON.stringify({ scenario }),
    });
    return { server, ...mountApp(`/plugins/${id}`) };
  }

  it("says which version is installed when it is", async () => {
    renderApp("/plugins/claude", polvera);
    expect(
      await screen.findByText("Claude Code 2.1.332 is installed on this server."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Install Claude Code/ })).toBeNull();
  });

  it("switched on and missing: leads to Install, shows progress, then the plugin checks itself again", async () => {
    const user = userEvent.setup();
    await openIn("not_installed");
    const banner = await screen.findByText("Claude Code is not installed on this server yet.");
    expect(banner.closest(".polvo-banner")).toHaveClass("polvo-banner--warning");
    await user.click(screen.getByRole("button", { name: "Install Claude Code" }));
    expect(
      await screen.findByText("Installing Claude Code 2.1.332 on this server."),
    ).toBeInTheDocument();
    expect(await screen.findByText(/^(Downloading|Checking the download)/)).toBeInTheDocument();
    expect(
      await screen.findByText(
        "Claude Code 2.1.332 is installed on this server.",
        {},
        { timeout: 6000 },
      ),
    ).toBeInTheDocument();
    // The check ran again: the CLI is there now, and it waits on a sign-in.
    expect(await screen.findByText(/installed but not signed in/)).toBeInTheDocument();
  }, 15_000);

  it("a failed install says what went wrong and offers to try again", async () => {
    const user = userEvent.setup();
    await openIn("install_fails");
    await user.click(await screen.findByRole("button", { name: "Install Claude Code" }));
    const title = await screen.findByText(
      "Claude Code 2.1.332 was not installed.",
      {},
      { timeout: 6000 },
    );
    expect(title.closest(".polvo-banner")).toHaveClass("polvo-banner--danger");
    expect(screen.getByText(/Could not reach downloads\.claude\.ai/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  }, 15_000);

  it("switched off and missing: a quiet line and the button, no banner", async () => {
    await openIn("not_installed", "cursor");
    expect(
      await screen.findByText(
        /Cursor CLI is not installed on this server\. polvo installs version/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Install Cursor CLI" })).toBeInTheDocument();
    expect(screen.queryByText("Cursor CLI is not installed on this server yet.")).toBeNull();
  });

  it("a plugin with no CLI shows no install line", async () => {
    renderApp("/plugins/slack", polvera);
    await screen.findByRole("heading", { level: 1, name: "Slack" });
    await screen.findByRole("heading", { level: 2, name: "Is it working?" });
    expect(screen.queryByText(/installed on this server/)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Install / })).toBeNull();
  });
});

describe("Log in with your Claude account (the mock plays the workspace container)", () => {
  async function openIn(scenario: string) {
    const server = startMockServer();
    setActiveSpaceId(SPACE.polvera);
    await server.fetch(`/api/plugins/claude/demo`, {
      method: "POST",
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      body: JSON.stringify({ scenario }),
    });
    return { server, ...mountApp(`/plugins/claude`) };
  }
  /** A stand-in for the tab the click opens: blank, then sent to the link. */
  function fakeTab() {
    const tab = {
      opener: {} as unknown,
      closed: false,
      close: vi.fn(),
      location: { replace: vi.fn() },
    };
    const open = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    return { tab, open };
  }

  it("leads with the button, opens the tab in the click, shows the link, takes the code, and saves", async () => {
    const user = userEvent.setup();
    const { tab, open } = fakeTab();
    const { server } = await openIn("not_signed_in");
    const button = await screen.findByRole("button", { name: "Log in with your Claude account" });
    // Pasting a token is still there, tucked away.
    expect(screen.getByRole("button", { name: /Paste a token instead/ })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.queryByPlaceholderText("Paste it here")).toBeNull();

    await user.click(button);
    expect(open).toHaveBeenCalledWith("", "_blank");
    expect(tab.opener).toBeNull();
    const field = await screen.findByLabelText("Code from the Claude page", {}, { timeout: 4000 });
    expect(tab.location.replace).toHaveBeenCalledWith(MOCK_SIGN_IN_URL);
    expect(screen.getByRole("group", { name: "Link to sign in to Claude" })).toHaveTextContent(
      MOCK_SIGN_IN_URL,
    );
    expect(screen.getByRole("button", { name: "Copy link" })).toBeInTheDocument();
    expect(screen.getByText(/The link works until/)).toBeInTheDocument();

    // "Open the Claude page" opens the link itself, with no opener.
    await user.click(screen.getByRole("button", { name: "Open the Claude page" }));
    expect(open).toHaveBeenLastCalledWith(MOCK_SIGN_IN_URL, "_blank", "noopener,noreferrer");

    // A code of the wrong shape is refused on the field and the sign-in keeps waiting.
    await user.type(field, "not-a-code");
    await user.click(screen.getByRole("button", { name: "Submit" }));
    expect(
      await screen.findByText(/Paste the whole code from the Claude page/),
    ).toBeInTheDocument();

    await user.clear(field);
    await user.type(field, `abcdefgh12#${MOCK_SIGN_IN_STATE}`);
    await user.click(screen.getByRole("button", { name: "Submit" }));
    expect(await screen.findByText("Signed in", {}, { timeout: 4000 })).toBeInTheDocument();
    // The token is in the plugin's token field now, and the check says so.
    await waitFor(async () =>
      expect(
        (await plugins(server, SPACE.polvera)).find((p) => p.id === "claude")?.state.secretsSet,
      ).toContain("token"),
    );
    expect(
      await screen.findByText("With the token you saved", {}, { timeout: 4000 }),
    ).toBeInTheDocument();
    open.mockRestore();
  }, 15_000);

  it("a code Claude turns down ends the sign-in with why, and offers to start again", async () => {
    const user = userEvent.setup();
    const { open } = fakeTab();
    await openIn("not_signed_in");
    await user.click(
      await screen.findByRole("button", { name: "Log in with your Claude account" }),
    );
    const field = await screen.findByLabelText("Code from the Claude page", {}, { timeout: 4000 });
    await user.type(field, `refusedcode#${MOCK_SIGN_IN_STATE}`);
    await user.click(screen.getByRole("button", { name: "Submit" }));
    const title = await screen.findByText("The sign-in did not finish.", {}, { timeout: 4000 });
    expect(title.closest(".polvo-banner")).toHaveClass("polvo-banner--danger");
    expect(screen.getByText(/Claude did not accept that code/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start again" })).toBeInTheDocument();
    open.mockRestore();
  }, 15_000);

  it("Cancel ends it and brings the button back; a blocked tab still leaves the link to open", async () => {
    const user = userEvent.setup();
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    await openIn("not_signed_in");
    await user.click(
      await screen.findByRole("button", { name: "Log in with your Claude account" }),
    );
    await screen.findByRole("button", { name: "Open the Claude page" }, { timeout: 4000 });
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(
      await screen.findByRole("button", { name: "Log in with your Claude account" }),
    ).toBeInTheDocument();
    open.mockRestore();
  }, 15_000);

  it("offers the install first when the CLI is not on the server", async () => {
    await openIn("not_installed");
    expect(
      await screen.findByText(
        /To log in with your Claude account, install Claude Code on this server first/,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Log in with your Claude account" })).toBeNull();
    // The one Install button, under "Is it working?".
    expect(screen.getAllByRole("button", { name: "Install Claude Code" })).toHaveLength(1);
  });

  it("a plugin with no sign-in keeps its token field in the open", async () => {
    renderApp("/plugins/cursor", polvera);
    await screen.findByRole("heading", { level: 1, name: /Cursor/ });
    await screen.findByRole("heading", { level: 2, name: "What it needs from you" });
    expect(screen.queryByRole("button", { name: /Log in with your/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Paste a token instead/ })).toBeNull();
  });
});

describe("Codex and Antigravity: a sign-in the server keeps (the mock plays the workspace container)", () => {
  it("both are on the list, switched off until the owner switches them on", async () => {
    renderApp("/plugins", polvera);
    await screen.findByRole("region", { name: "Installed" });
    for (const name of ["Codex", "Antigravity", "Cursor", "pi"]) {
      const card = cardOf(name)!;
      expect(card).toHaveTextContent("Off");
      expect(card.querySelector(".plugin-card__icon svg")).not.toBeNull();
      expect(within(card).getByRole("switch", { name })).not.toBeChecked();
    }
    expect(within(cardOf("Claude Code")!).getByRole("switch", { name: "Claude Code" })).toBeChecked();
  });

  it("Codex: shows the link and a one-time code to copy, takes nothing back, then says signed in and signs out", async () => {
    const user = userEvent.setup();
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    renderApp("/plugins/codex", polvera);
    const button = await screen.findByRole("button", { name: "Log in with your ChatGPT account" });
    // The API key is another way to pay, not a fallback: it stays in the open.
    expect(screen.queryByRole("button", { name: /Paste a token instead/ })).toBeNull();
    expect(screen.getAllByText(/OpenAI API key/).length).toBeGreaterThan(0);
    expect(screen.getByPlaceholderText("Paste it here")).toBeInTheDocument();

    await user.click(button);
    // No tab opens in the click: the owner needs the code first.
    expect(open).not.toHaveBeenCalled();
    const code = await screen.findByRole("group", { name: "One-time code for ChatGPT" }, { timeout: 4000 });
    expect(code).toHaveTextContent(MOCK_CODEX_SIGN_IN_CODE);
    expect(within(code).getByRole("button", { name: "Copy code" })).toBeInTheDocument();
    expect(screen.getByText("Enter this code on the page that opens.")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Link to sign in to ChatGPT" })).toHaveTextContent(
      MOCK_CODEX_SIGN_IN_URL,
    );
    // Nothing is pasted back: no box, no Submit.
    expect(screen.queryByRole("button", { name: "Submit" })).toBeNull();
    expect(screen.queryByPlaceholderText(/Paste the/)).toBeNull();
    expect(screen.getByText(/Nothing is\s+pasted back here/)).toBeInTheDocument();
    expect(screen.getByText(/The code works until/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Open the ChatGPT page" }));
    expect(open).toHaveBeenLastCalledWith(MOCK_CODEX_SIGN_IN_URL, "_blank", "noopener,noreferrer");

    // The owner finishes on OpenAI's page; the sign-in ends by itself and the code is gone.
    expect(
      await screen.findByText("Signed in with your ChatGPT account.", {}, { timeout: 8000 }),
    ).toBeInTheDocument();
    expect(screen.queryByText(MOCK_CODEX_SIGN_IN_CODE)).toBeNull();
    expect(screen.getByRole("button", { name: "Log in again" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Sign out" }));
    expect(
      await screen.findByRole("button", { name: "Log in with your ChatGPT account" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Signed in with your ChatGPT account.")).toBeNull();
    open.mockRestore();
  }, 20_000);

  it("Antigravity: shows the link, no one-time code, and takes the code or the whole address back", async () => {
    const user = userEvent.setup();
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    renderApp("/plugins/antigravity", polvera);
    await user.click(await screen.findByRole("button", { name: "Log in with your Google account" }));
    const field = await screen.findByLabelText("Code or address from the Google page", {}, { timeout: 4000 });
    expect(open).not.toHaveBeenCalled();
    expect(screen.queryByRole("group", { name: /One-time code/ })).toBeNull();
    expect(screen.getByRole("group", { name: "Link to sign in to Google" })).toHaveTextContent(
      MOCK_ANTIGRAVITY_SIGN_IN_URL,
    );
    expect(field).toHaveAttribute(
      "placeholder",
      "Paste the authorization code, or the full address of the page you land on",
    );

    // Something that is not this sign-in's code is refused on the field; the sign-in keeps waiting.
    await user.type(field, "not-this-one");
    await user.click(screen.getByRole("button", { name: "Submit" }));
    expect(await screen.findByText(/That is not this sign-in's code/)).toBeInTheDocument();

    await user.clear(field);
    await user.type(field, `https://antigravity.google/oauth-callback?code=4/0Abc&state=${MOCK_SIGN_IN_STATE}`);
    await user.click(screen.getByRole("button", { name: "Submit" }));
    expect(
      await screen.findByText("Signed in with your Google account.", {}, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
    open.mockRestore();
  }, 20_000);

  it("the install comes first when the CLI is not on the server", async () => {
    const server = startMockServer();
    setActiveSpaceId(SPACE.polvera);
    await server.fetch(`/api/plugins/codex/demo`, {
      method: "POST",
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      body: JSON.stringify({ scenario: "not_installed" }),
    });
    mountApp("/plugins/codex");
    expect(
      await screen.findByText(/To log in with your ChatGPT account, install Codex on this server first/),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Install Codex ACP adapter" })).toBeInTheDocument();
  });
});

describe("crabagent", () => {
  it("is on the list, switched off, and its page says a key is always pay per use", async () => {
    renderApp("/plugins", polvera);
    await screen.findByRole("region", { name: "Installed" });
    const card = cardOf("crabagent")!;
    expect(card).toHaveTextContent("Off");
    expect(within(card).getByRole("switch", { name: "crabagent" })).not.toBeChecked();

    mountApp("/plugins/crabagent");
    await screen.findByRole("heading", { level: 1, name: /crabagent/ });
    expect(screen.getByText(/An API key is always pay per use/)).toBeInTheDocument();
    expect(screen.getByText(/With OpenRouter the cost is what OpenRouter says it billed/)).toBeInTheDocument();
    expect(screen.getByText(/always billed per use by that provider/)).toBeInTheDocument();
  });

  it("runs in polvo's isolation by default and is ready once the key is pasted, as the real plugin says", async () => {
    const { server } = renderApp("/plugins", polvera);
    const health = async () => {
      const res = await server.fetch("/api/plugins/crabagent", {
        headers: { "x-space-id": SPACE.polvera },
      });
      return (
        (await res.json()) as {
          status: {
            health: {
              status: string;
              message: string;
              fix?: string;
              checks: { id: string; state: string }[];
            };
          };
        }
      ).status.health;
    };
    const patch = (body: unknown) =>
      server.fetch("/api/plugins/crabagent", {
        method: "PATCH",
        headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    // No backend to choose: polvo's isolation. The real probe still refuses without the key.
    const noKey = await health();
    expect(noKey.status).toBe("unavailable");
    expect(noKey.message).toMatch(/no API key/);
    expect(noKey.fix).toMatch(/Paste the key of the chosen provider/);
    expect(noKey.checks.find((c) => c.id === "signed-in")?.state).toBe("problem");
    await patch({ secrets: { apiKey: "sk-or-v1-test" } });
    const after = await health();
    expect(after.status).toBe("ok");
    expect(after.message).toMatch(/signed in/);
    expect(after.message).toMatch(/polvo's isolation/);
    expect(after.checks.find((c) => c.id === "signed-in")?.state).toBe("ok");
    // crabagent's own sandbox, for a computer one person owns, says what it asks of the host.
    await patch({ config: { backend: "libkrun" } });
    expect((await health()).message).toMatch(/libkrun backend/);
    // A provider polvo's model proxy cannot reach: its own sandbox still probes, polvo's isolation refuses.
    const open = { provider: "openai-compatible", baseUrl: "https://llm.example/v1" };
    await patch({ config: { ...open, backend: "libkrun" }, secrets: { apiKey_openai_compatible: "compatible-test-key" } });
    expect((await health()).status).toBe("ok");
    await patch({ config: open });
    const refused = await health();
    expect(refused.status).toBe("unavailable");
    expect(refused.message).toMatch(/polvo's model proxy cannot reach this provider/);
    expect(refused.checks.find((c) => c.id === "signed-in")?.state).toBe("problem");
    // A preset at another address is off the proxy too; at its default it is routed again.
    await patch({ config: { provider: "openrouter", baseUrl: "https://other.example/api/v1" } });
    expect((await health()).status).toBe("unavailable");
    await patch({ config: { provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1/" } });
    expect((await health()).status).toBe("ok");
  });

  it("installs the pinned crabagent from Sandcrab's release, like the other harness CLIs", async () => {
    const user = userEvent.setup();
    const server = startMockServer();
    setActiveSpaceId(SPACE.polvera);
    const headers = { "x-space-id": SPACE.polvera, "content-type": "application/json" };
    await server.fetch("/api/plugins/crabagent/demo", {
      method: "POST",
      headers,
      body: JSON.stringify({ scenario: "not_installed" }),
    });
    await server.fetch("/api/plugins/crabagent", {
      method: "PATCH",
      headers,
      body: JSON.stringify({ secrets: { apiKey: "sk-or-v1-test" } }),
    });
    mountApp("/plugins/crabagent");
    expect(
      await screen.findByText(/crabagent is not installed on this server\. polvo installs version 0\.4\.2/),
    ).toBeInTheDocument();
    const missing = (await (
      await server.fetch("/api/plugins/crabagent", { headers })
    ).json()) as { status: { health: { status: string; message: string } } };
    expect(missing.status.health.status).toBe("unavailable");
    expect(missing.status.health.message).toMatch(/Install it on the plugin page/);
    await user.click(screen.getByRole("button", { name: "Install crabagent" }));
    expect(
      await screen.findByText("crabagent 0.4.2 is installed on this server.", {}, { timeout: 6000 }),
    ).toBeInTheDocument();
  }, 15_000);
});

describe("pi: an API key of the provider you choose, no sign-in (the mock plays the workspace container)", () => {
  it("is off by default, with its provider, key, approvals and CLI path, and no Log in button", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/plugins/pi", polvera);
    await screen.findByRole("heading", { level: 1, name: "pi" });
    expect((await plugins(server, SPACE.polvera)).find((p) => p.id === "pi")!.state.enabled).toBe(false);
    expect(screen.queryByRole("button", { name: /Log in with your/ })).toBeNull();
    const provider = await screen.findByRole("combobox", { name: "Model provider" });
    expect(provider).toHaveTextContent("Anthropic");
    await user.click(provider);
    const choices = within(await screen.findByRole("listbox")).getAllByRole("option");
    expect(choices.map((o) => o.textContent)).toEqual(["Anthropic", "OpenAI", "OpenRouter"]);
    await user.keyboard("{Escape}");
    expect(screen.getByLabelText(/^API key/, { selector: "input" })).toHaveAttribute("type", "password");
    await openAdvanced(user);
    expect(await screen.findByRole("combobox", { name: "Approvals" })).toHaveTextContent("Ask me");
    expect(screen.getByLabelText(/^pi CLI/, { selector: "input" })).toBeInTheDocument();
    expect(screen.getByText(/Path to pi's/)).toBeInTheDocument();
  });

  it("asks for the chosen provider's key, then says it is ready once one is saved", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/plugins/pi", polvera);
    expect(
      await screen.findByText("Paste your Anthropic API key on the pi plugin page."),
    ).toBeInTheDocument();
    await user.click(await screen.findByRole("combobox", { name: "Model provider" }));
    await user.click(await screen.findByRole("option", { name: "OpenRouter" }));
    await user.type(screen.getByLabelText(/^API key/, { selector: "input" }), "sk-or-mock");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    expect(
      await screen.findByText("pi 1.8.0 is ready with your OpenRouter key."),
    ).toBeInTheDocument();
    const row = (await plugins(server, SPACE.polvera)).find((p) => p.id === "pi")!;
    expect(row.state.secretsSet).toEqual(["apiKey"]);
  });

  it("installs the pinned pi coding agent from npm, like the other harness CLIs", async () => {
    const user = userEvent.setup();
    const server = startMockServer();
    setActiveSpaceId(SPACE.polvera);
    await server.fetch("/api/plugins/pi/demo", {
      method: "POST",
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      body: JSON.stringify({ scenario: "not_installed" }),
    });
    mountApp("/plugins/pi");
    expect(
      await screen.findByText(/pi coding agent is not installed on this server\. polvo installs version 1\.8\.0/),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Install pi coding agent" }));
    expect(
      await screen.findByText("pi coding agent 1.8.0 is installed on this server.", {}, { timeout: 6000 }),
    ).toBeInTheDocument();
  }, 15_000);

  it("agents may pick it once it is on, and it may work without asking with no sign-in warning", async () => {
    const server = startMockServer();
    const headers = { "x-space-id": SPACE.polvera, "content-type": "application/json" };
    await server.fetch("/api/plugins/pi", { method: "PATCH", headers, body: JSON.stringify({ enabled: true }) });
    const res = await server.fetch("/api/agent-editor/options", { headers });
    const { programs } = (await res.json()) as {
      programs: { id: string; enabled: boolean; models: { id: string }[]; autonomy: boolean; autonomyWarning: string | null }[];
    };
    const pi = programs.find((p) => p.id === "pi")!;
    expect(pi).toMatchObject({ enabled: true, autonomy: true, autonomyWarning: null });
    expect(pi.models.map((m) => m.id)).toContain("claude-sonnet-5-5");
  });
});

describe("approvals and transport", () => {
  it.each([
    ["codex", "Codex"],
    ["antigravity", "Antigravity"],
    ["pi", "pi"],
    ["claude", "Claude Code"],
  ])("%s: Ask me by default with no warning; Approve automatically warns at once, before saving", async (id, name) => {
    const user = userEvent.setup();
    renderApp(`/plugins/${id}`, polvera);
    await screen.findByRole("heading", { level: 1, name: new RegExp(name) });
    await openAdvanced(user);

    const approvals = await screen.findByRole("combobox", { name: "Approvals" });
    expect(approvals).toHaveTextContent("Ask me");
    const warning = "Commands run without asking. The sandbox is the only boundary.";
    expect(screen.queryByText(warning)).toBeNull();

    await user.click(approvals);
    const choices = within(await screen.findByRole("listbox")).getAllByRole("option");
    expect(choices.map((o) => o.textContent)).toEqual(["Ask me", "Approve automatically"]);
    await user.click(screen.getByRole("option", { name: "Approve automatically" }));
    const shown = await screen.findByText(warning);
    expect(shown.closest(".warn-line")).toHaveAttribute("role", "status");
    // It is a change like any other: nothing is saved until the owner says so.
    expect(screen.getByRole("button", { name: "Save settings" })).toBeInTheDocument();

    await user.click(screen.getByRole("combobox", { name: "Approvals" }));
    await user.click(await screen.findByRole("option", { name: "Ask me" }));
    await waitFor(() => expect(screen.queryByText(warning)).toBeNull());
    expect(document.querySelector("select")).toBeNull();
  });

  it.each([
    ["codex", "Codex", "ChatGPT sign-in"],
    ["antigravity", "Antigravity", "Google sign-in"],
  ])("%s: no separate work-without-asking setting; Approvals says what automatic means for the sign-in", async (id, name, signIn) => {
    const user = userEvent.setup();
    renderApp(`/plugins/${id}`, polvera);
    await screen.findByRole("heading", { level: 1, name: new RegExp(name) });
    await openAdvanced(user);
    await screen.findByRole("combobox", { name: "Approvals" });
    expect(screen.queryByRole("combobox", { name: "Work without asking on this sign-in" })).toBeNull();
    expect(
      screen.getByText(new RegExp(`Auto: every agent on ${name} works without asking.*can then read and copy this space's ${signIn}`)),
    ).toBeInTheDocument();
  });

  it("Antigravity says what Ask means there: commands, changes outside its folder and tool calls, not edits inside it", async () => {
    renderApp("/plugins/antigravity", polvera);
    await openAdvanced(userEvent.setup());
    expect(
      await screen.findByText(/asks before every command, every file change outside its folder and every tool call, and you answer/),
    ).toBeInTheDocument();
    expect(screen.getByText(/changes inside its folder are not asked\. Auto:/)).toBeInTheDocument();
  });

  it("the warning stays after saving automatic approvals, and is there on the next visit", async () => {
    const user = userEvent.setup();
    renderApp("/plugins/codex", polvera);
    await openAdvanced(user);

    await user.click(await screen.findByRole("combobox", { name: "Approvals" }));
    await user.click(await screen.findByRole("option", { name: "Approve automatically" }));
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Save settings" })).toBeNull());
    expect(screen.getByText("Commands run without asking. The sandbox is the only boundary.")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Approvals" })).toHaveTextContent("Approve automatically");
  });

  it("Claude Code's transport is a choice of two, CLI by default, with what each does", async () => {
    const user = userEvent.setup();
    renderApp("/plugins/claude", polvera);
    await openAdvanced(user);

    const transport = await screen.findByRole("combobox", { name: "Transport" });
    expect(transport).toHaveTextContent("CLI");
    expect(screen.getByText(/How polvo talks to Claude Code/)).toBeInTheDocument();
    await user.click(transport);
    const choices = within(await screen.findByRole("listbox")).getAllByRole("option");
    expect(choices.map((o) => o.textContent)).toEqual(["CLI", "ACP"]);
  });
});

