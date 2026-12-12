import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { AGENT_TRAITS, type SetupStatus } from "@polvo/shared";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import {
  codeFromHash,
  defaultSpaceName,
  emptyAnswers,
  problems,
  readDraft,
  resolveStep,
  stepsFor,
  writeDraft,
  type Answers,
} from "../src/routes/auth/steps";
import {
  clearHandoff,
  readHandoff,
  startStep,
  writeHandoff,
  type StartHandoff,
} from "../src/routes/auth/startFlow";
import {
  FIRST_LOOKS,
  NAME_IDEAS,
  PERSONALITIES,
  initialLooks,
  isPolvoLook,
  leadMessage,
  lookName,
  nextName,
  shuffledLooks,
} from "../src/routes/auth/lead";
import { MOCK_SETUP_CODE } from "../src/mock/domains/auth";
import { SPACE } from "../src/mock/fixtures/ids";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { mountApp, startMockServer, stubViewport } from "./helpers";

type User = ReturnType<typeof userEvent.setup>;
type Router = { state: { location: { pathname: string; search: string; hash: string } } };

const path = (router: Router) => router.state.location.pathname;
const h1 = () => screen.findByRole("heading", { level: 1 }, { timeout: 3000 });
const heading = () => screen.getByRole("heading", { level: 1 });
/**
 * Focus moves in an effect after the step renders; under a loaded parallel run that can land a
 * tick after the content does (H-26). Wait for it instead of asserting at once.
 */
const focused = (el: () => HTMLElement) =>
  waitFor(() => expect(el()).toHaveFocus(), { timeout: 3000 });
const button = (name: string | RegExp) => screen.findByRole("button", { name }, { timeout: 3000 });
const titled = (text: string | RegExp) =>
  waitFor(() => expect(heading()).toHaveTextContent(text), { timeout: 3000 });

afterEach(() => {
  try {
    sessionStorage.clear();
  } catch {
    /* storage unavailable */
  }
});

type Machine = "ready" | "login" | "none" | "manual";

/** A fresh install, mounted at `at`. */
async function fresh(opts: { machine?: Machine; code?: boolean; at?: string } = {}) {
  const server = startMockServer();
  const res = await server.fetch("/api/__mock/fresh-install", {
    method: "POST",
    body: JSON.stringify({ machine: opts.machine, code: opts.code }),
  });
  expect(res.status).toBe(204);
  const app = mountApp(opts.at ?? "/");
  await waitFor(() => expect(path(app.router)).toBe("/welcome"), { timeout: 3000 });
  return { ...app, server };
}

/** Who you are, then Continue. `code`: typed into the setup code field, when there is one. */
async function youStep(user: User, o: { password?: string; code?: string } = {}) {
  await user.type(await screen.findByLabelText("Your name"), "Ana Souza");
  await user.type(screen.getByLabelText("Email"), "ana@example.com");
  await user.type(screen.getByLabelText("Password"), o.password ?? "correct horse");
  if (o.code !== undefined) await user.type(screen.getByLabelText("Setup code"), o.code);
  await user.click(screen.getByRole("button", { name: "Continue" }));
}

type Mock = ReturnType<typeof startMockServer>;
async function inSpace<T>(server: Mock, path: string): Promise<T> {
  const spaces = (await (await server.fetch("/api/spaces")).json()) as { items: { id: string }[] };
  const res = await server.fetch(`/api${path}`, {
    headers: { "x-space-id": spaces.items[0]!.id },
  });
  return (await res.json()) as T;
}

/** What the owner has said in a chat so far. */
async function ownerSaid(server: Mock, threadId: string): Promise<string[]> {
  const t = await inSpace<{
    items: { kind: string; message?: { role: string; text?: string } }[];
  }>(server, `/threads/${threadId}/messages`);
  return t.items.flatMap((i) =>
    i.kind === "message" && i.message?.role === "user" ? [i.message.text ?? ""] : [],
  );
}

describe("first run", () => {
  it("goes from nothing to a main agent with a team, and a first message in its chat", async () => {
    const user = userEvent.setup();
    const { router, server } = await fresh({ at: "/automations" });
    // Polvo's hello and the question share the first screen: no screen that only says hello.
    expect(await h1()).toHaveTextContent("Hi, I'm Polvo! First, who are you?");
    expect(screen.getByText("About a minute")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Polvo, saying hello" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    // No step counter, and no setup code on an install that doesn't ask for one.
    expect(screen.queryByText(/Step \d of \d/)).toBeNull();
    expect(screen.queryByLabelText("Setup code")).toBeNull();
    // The deal, on the same screen: a plain list, with no character in it.
    const deal = screen.getByRole("region", { name: "The deal" });
    expect(within(deal).getAllByRole("listitem")).toHaveLength(3);
    expect(deal).toHaveTextContent("Publishing and sending wait for your OK.");
    expect(within(deal).queryByRole("img")).toBeNull();

    await youStep(user);
    expect(await h1()).toHaveTextContent("Meet your main agent.");
    expect(screen.getByText("The one you'll talk to. Rename it any time.")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "The deal" })).toBeNull();
    const name = screen.getByLabelText("Name");
    expect(name).toHaveValue("Ori");
    await focused(() => screen.getByLabelText("Name"));
    // The host is the main agent from here on: Ori, until the owner makes it someone else.
    expect(screen.getByRole("img", { name: "Ori, idle" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Another name" }));
    expect(name).toHaveValue("Mara");
    // A look from the grid, and a personality; the preview follows both.
    const looks = screen.getByRole("radiogroup", { name: "Look" });
    expect(within(looks).getAllByRole("radio")).toHaveLength(6);
    expect(within(looks).getAllByRole("radio")[0]).toHaveAccessibleName("Look 1: Polvo's own");
    await user.click(within(looks).getByRole("radio", { name: "Look 3: a moss sprout" }));
    expect(screen.getByRole("img", { name: "Mara, idle" })).toBeInTheDocument();
    const talks = screen.getByRole("radiogroup", { name: "How it talks" });
    expect(within(talks).getAllByRole("radio")).toHaveLength(5);
    expect(within(talks).getByRole("radio", { name: /Warm & encouraging/ })).toBeChecked();
    await user.click(within(talks).getByRole("radio", { name: /Calm & thorough/ }));
    const preview = screen.getByRole("group", { name: "How it will look" });
    expect(preview).toHaveTextContent("Mara");
    expect(preview).toHaveTextContent(/Let me check a couple of things first/);

    // The team is one line, every starter, until "Change" is opened.
    const teamRow = screen.getByRole("button", {
      name: /Mara starts with a team of four.*Iza, Ayan, Vero and Mila.*Change/,
    });
    // The GitHub line only matters to someone choosing: it sits inside "Change".
    expect(screen.queryByText(/Once GitHub is connected/)).toBeNull();
    await user.click(teamRow);
    const sheet = await screen.findByRole("dialog", { name: "Who's on Mara's team?" });
    const team = within(sheet).getByRole("group", { name: "Mara's team" });
    const boxes = within(team).getAllByRole("checkbox");
    expect(boxes).toHaveLength(4);
    for (const b of boxes) expect(b).toBeChecked();
    expect(
      within(sheet).getByText(
        "Once GitHub is connected, Vero can review your pull requests and Ayan can fix what the review found.",
      ),
    ).toBeInTheDocument();
    await user.click(within(team).getByRole("checkbox", { name: /Iza/ }));
    await user.click(within(team).getByRole("checkbox", { name: /Vero/ }));
    await user.click(within(sheet).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      screen.getByRole("button", { name: /Mara starts with a team of two.*Ayan and Mila/ }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Continue" }));

    // The account is made; a program is ready on this machine, so /start says hi at once.
    await waitFor(() => expect(path(router)).toBe("/start"), { timeout: 3000 });
    await titled("Mara is ready to meet you.");
    expect(screen.getByRole("img", { name: "Mara, happy" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    const box = screen.getByLabelText<HTMLTextAreaElement>("Your first message");
    expect(box.value).toMatch(/^Hi Mara\. Tell me in a few lines what you and your team can do/);
    expect(box.value).not.toMatch(/\.\.\.|…|\[|</);
    // The $50 line is not shipped: signing in does not set the plan's billing (see the report).
    expect(screen.queryByText(/\$50/)).toBeNull();
    const sent = box.value;
    // Nothing was sent before the owner says so.
    const chat = (await inSpace<{ items: { id: string }[] }>(server, "/threads")).items[0]!;
    expect(await ownerSaid(server, chat.id)).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Say hi to Mara" }));

    await waitFor(() => expect(path(router)).toMatch(/^\/chat\//), { timeout: 3000 });
    expect(await screen.findAllByText(sent, {}, { timeout: 3000 })).not.toHaveLength(0);
    expect(await screen.findByRole("navigation", { name: "Main" })).toBeInTheDocument();
    // The space is named for the owner; General renames it.
    expect(screen.getByRole("button", { name: /Space: Ana's space/ })).toBeInTheDocument();
    expect(readHandoff()).toBeNull();
    expect(readDraft()).toBeNull();

    // The owner exists now, with the name typed, and setup is closed for good.
    const me = (await (await server.fetch("/api/me")).json()) as { user: unknown };
    expect(me.user).toMatchObject({ name: "Ana Souza", email: "ana@example.com" });
    const again = await server.fetch("/api/setup", { method: "POST", body: "{}" });
    expect(again.status).toBe(409);

    // The main agent as made, its team, a line to each, and its chat at the top of the list.
    const agents = (
      await inSpace<{
        items: {
          id: string;
          name: string;
          avatarSeed: string | null;
          traits?: string[];
          instructions: string;
        }[];
      }>(server, "/agents")
    ).items;
    expect(agents.map((a) => a.name).sort()).toEqual(["Ayan", "Mara", "Mila"]);
    const mara = agents.find((a) => a.name === "Mara")!;
    expect(mara.avatarSeed).toBe(FIRST_LOOKS[1]);
    expect(mara.instructions).toMatch(/^You are the owner's main agent\./);
    expect(mara.traits).toEqual(["plain", "thorough", "asks-first"]);
    const edges = (
      await inSpace<{ items: { fromAgentId: string; toAgentId: string }[] }>(server, "/team/edges")
    ).items;
    const nameOf = new Map(agents.map((a) => [a.id, a.name]));
    expect(
      edges.map((e) => `${nameOf.get(e.fromAgentId)}>${nameOf.get(e.toAgentId)}`).sort(),
    ).toEqual(["Mara>Ayan", "Mara>Mila"]);
    const threads = (
      await inSpace<{ items: { id: string; agentId: string | null }[] }>(server, "/threads")
    ).items;
    expect(threads[0]!.agentId).toBe(mara.id);
    expect(path(router)).toBe(`/chat/${threads[0]!.id}`);
  });

  it("the main agent can't take a ready-made agent's name, and may work alone", async () => {
    const user = userEvent.setup();
    const { server, router } = await fresh();
    await youStep(user);
    const name = await screen.findByLabelText("Name");
    await user.clear(name);
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(name).toHaveAccessibleDescription(
      "Give your main agent a name. You can change it later.",
    );
    await user.type(name, "mila{Enter}");
    expect(
      await screen.findByText(/Mila is a ready-made agent's name\. Pick another/),
    ).toBeInTheDocument();
    expect(path(router)).toBe("/welcome");
    await user.clear(name);
    await user.type(name, "Mara");
    await user.click(screen.getByRole("button", { name: /starts with a team of four/ }));
    const sheet = await screen.findByRole("dialog", { name: "Who's on Mara's team?" });
    for (const b of within(sheet).getAllByRole("checkbox")) await user.click(b);
    expect(within(sheet).getByText("Mara works alone for now.")).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Done" }));
    expect(
      await button(/Mara works alone for now.*Add teammates any time.*Change/),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await titled("Mara is ready to meet you.");
    await user.click(screen.getByRole("button", { name: "Open the chat without sending" }));
    await waitFor(() => expect(path(router)).toMatch(/^\/chat\//), { timeout: 3000 });
    expect(
      (await inSpace<{ items: { name: string }[] }>(server, "/agents")).items.map((a) => a.name),
    ).toEqual(["Mara"]);
  });

  it("says what is missing next to the field, and Enter continues", async () => {
    const user = userEvent.setup();
    await fresh();
    await user.click(await button("Continue"));
    expect(screen.getByLabelText("Your name")).toHaveAccessibleDescription(
      "Type the name your agents should call you.",
    );
    await waitFor(() => expect(screen.getByLabelText("Your name")).toHaveFocus());
    expect(screen.getByText("Choose a password.")).toBeInTheDocument();

    await user.type(screen.getByLabelText("Your name"), "Ana");
    await user.type(screen.getByLabelText("Email"), "ana");
    await user.type(screen.getByLabelText("Password"), "short");
    expect(screen.getByText("Use at least 8 characters: 3 more to go.")).toBeInTheDocument();
    expect(screen.getByText(/doesn't look like an email/)).toBeInTheDocument();

    await user.type(screen.getByLabelText("Email"), "@example.com");
    await user.type(screen.getByLabelText("Password"), " horse{Enter}");
    expect(await h1()).toHaveTextContent("Meet your main agent.");
    await focused(() => screen.getByLabelText("Name"));
  });

  it("shows the password on request", async () => {
    const user = userEvent.setup();
    await fresh();
    const field = await screen.findByLabelText("Password");
    expect(field).toHaveAttribute("type", "password");
    await user.click(screen.getByRole("button", { name: "Show password" }));
    expect(field).toHaveAttribute("type", "text");
    await user.click(screen.getByRole("button", { name: "Hide password" }));
    expect(field).toHaveAttribute("type", "password");
  });

  it("going back keeps every answer", async () => {
    const user = userEvent.setup();
    await fresh();
    await youStep(user);
    await user.click(await button("Another name"));
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByLabelText("Your name")).toHaveValue("Ana Souza");
    expect(screen.getByLabelText("Password")).toHaveValue("correct horse");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByLabelText("Name")).toHaveValue("Mara");
  });

  it("a reload mid-way picks up where you were, asking only for the password again", async () => {
    const user = userEvent.setup();
    const first = await fresh();
    await youStep(user);
    await user.click(await button("Another name"));
    await user.click(screen.getByRole("radio", { name: /Playful/ }));
    await user.click(screen.getByRole("button", { name: /starts with a team of four/ }));
    await user.click(await screen.findByRole("checkbox", { name: /Iza/ }));
    await user.click(screen.getByRole("button", { name: "Done" }));
    first.unmount();

    const { router } = mountApp("/welcome?step=lead");
    expect(await h1()).toHaveTextContent("First, who are you?");
    await waitFor(() => expect(router.state.location.search).toBe(""));
    expect(screen.getByText("Picking up where you left off.")).toBeInTheDocument();
    expect(screen.getByLabelText("Your name")).toHaveValue("Ana Souza");
    expect(screen.getByLabelText("Password")).toHaveValue("");
    // Never stored, not even for a moment.
    expect(JSON.stringify(sessionStorage)).not.toMatch(/correct horse/);

    await user.type(screen.getByLabelText("Password"), "correct horse{Enter}");
    expect(await h1()).toHaveTextContent("Meet your main agent.");
    // The main agent and its team came back too.
    expect(screen.getByLabelText("Name")).toHaveValue("Mara");
    expect(screen.getByRole("radio", { name: /Playful/ })).toBeChecked();
    expect(
      screen.getByRole("button", { name: /Mara starts with a team of three.*Ayan, Vero and Mila/ }),
    ).toBeInTheDocument();
  });

  it("an old address (the eight-step setup's) lands on a step that exists", async () => {
    const { router } = await fresh({ at: "/welcome?step=ready" });
    expect(await h1()).toHaveTextContent("First, who are you?");
    await waitFor(() => expect(router.state.location.search).toBe(""));
  });

  it("two finishing at once: the second is told to sign in", async () => {
    const user = userEvent.setup();
    const { server, router } = await fresh();
    await youStep(user);
    await h1();
    // Someone finished first, on another device (the mock keeps one session: sign it out after).
    await server.fetch("/api/setup", {
      method: "POST",
      body: JSON.stringify({
        name: "Bea",
        email: "bea@example.com",
        password: "correct horse",
        spaceName: "Bea's space",
      }),
    });
    await server.fetch("/api/auth/sign-out", { method: "POST" });
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByText("This install is already set up.")).toBeInTheDocument();
    expect(heading()).toHaveTextContent("Meet your main agent.");
    await user.click(screen.getByRole("button", { name: "Go to sign in" }));
    await waitFor(() => expect(path(router)).toBe("/sign-in"), { timeout: 3000 });
  });

  it("works with the keyboard alone, at phone width", async () => {
    const user = userEvent.setup();
    stubViewport("phone");
    const { router } = await fresh();
    // The first paint leaves focus alone, so a phone does not open its keyboard over the hello.
    await screen.findByLabelText("Your name");
    await user.tab();
    expect(screen.getByLabelText("Your name")).toHaveFocus();
    await user.keyboard("Ana Souza");
    await user.tab();
    await user.keyboard("ana@example.com");
    await user.tab();
    await user.keyboard("correct horse{Enter}");
    // The main agent: its name has focus; Enter keeps the suggestion and makes the account.
    expect(await h1()).toHaveTextContent("Meet your main agent.");
    await focused(() => screen.getByLabelText("Name"));
    await user.keyboard("{Enter}");
    await waitFor(() => expect(path(router)).toBe("/start"), { timeout: 3000 });
    await titled("Ori is ready to meet you.");
    await user.tab();
    expect(screen.getByLabelText("Your first message")).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Open the chat without sending" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Say hi to Ori" })).toHaveFocus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(path(router)).toMatch(/^\/chat\//), { timeout: 3000 });
  });
});

describe("first run: connecting a program (/start)", () => {
  it("not signed in: the connect piece, then hi once it is ready", async () => {
    const user = userEvent.setup();
    const { router } = await fresh({ machine: "login" });
    await youStep(user);
    await user.click(await button("Continue"));
    await waitFor(() => expect(path(router)).toBe("/start"), { timeout: 3000 });
    await titled("Almost there. Ori needs a program to think with.");
    expect(screen.getByRole("img", { name: "Ori, needs you" })).toBeInTheDocument();
    // Only Claude Code here; the others are one quiet link away.
    expect(
      await screen.findByRole("button", { name: "Log in with your Claude account" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Use another program" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Do this later" })).toBeInTheDocument();
    // A key is pasted here: the piece itself carries no face.
    const piece = screen.getByRole("region", { name: "Connect Claude Code" });
    expect(piece.querySelector(".polvo-agent-avatar, .polvo-character")).toBeNull();

    await user.click(await button(/Paste a key instead/));
    await user.type(screen.getByLabelText(/Claude.*token/), "sk-ant-oat01-abcdef");
    await user.click(screen.getByRole("button", { name: "Save key" }));
    await titled("Ori is ready to meet you.");
    expect(document.body.innerHTML).not.toContain("sk-ant-oat01-abcdef");
    expect(screen.getByLabelText("Your first message")).toBeInTheDocument();
  });

  it("Do this later: the chat waits, with nothing sent", async () => {
    const user = userEvent.setup();
    const { router, server } = await fresh({ machine: "none" });
    await youStep(user);
    await user.click(await button("Continue"));
    await titled("Almost there. Ori needs a program to think with.");
    expect(await button("Install Claude Code")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Do this later" }));
    await titled("Ori is ready to meet you.");
    expect(screen.queryByLabelText("Your first message")).toBeNull();
    expect(screen.getByText("Ori's chat will be waiting.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Say hi/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Open Ori's chat" }));
    await waitFor(() => expect(path(router)).toMatch(/^\/chat\//), { timeout: 3000 });
    const thread = (await inSpace<{ items: { id: string }[] }>(server, "/threads")).items[0]!;
    expect(await ownerSaid(server, thread.id)).toEqual([]);
  });

  it("where polvo can't install or sign in, says what to do by hand", async () => {
    const user = userEvent.setup();
    await fresh({ machine: "manual" });
    await youStep(user);
    await user.click(await button("Continue"));
    await titled("Almost there. Ori needs a program to think with.");
    expect(
      await screen.findByText("Claude Code is installed but not signed in."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Log in with/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Check again" })).toBeInTheDocument();
  });

  it("Use another program goes to Settings, AI connection", async () => {
    const user = userEvent.setup();
    const { router } = await fresh({ machine: "login" });
    await youStep(user);
    await user.click(await button("Continue"));
    await user.click(await button("Use another program"));
    await waitFor(() => expect(path(router)).toBe("/settings/ai"), { timeout: 3000 });
  });

  it("opened long after setup (no handoff, a program ready): the app", async () => {
    startMockServer();
    setActiveSpaceId(SPACE.polvera);
    const { router } = mountApp("/start");
    await waitFor(() => expect(path(router)).toBe("/"), { timeout: 3000 });
  });

  it("when the programs can't be read, says so with Try again instead of asking to connect", async () => {
    const server = startMockServer();
    setActiveSpaceId(SPACE.polvera);
    const real = server.fetch;
    let down = true;
    server.fetch = async (url, init) =>
      down && /\/api\/plugins(\?|$)/.test(String(url))
        ? new Response(JSON.stringify({ error: { code: "internal", message: "down" } }), {
            status: 500,
            headers: { "content-type": "application/json" },
          })
        : real(url, init);
    writeHandoff({ agentId: "a1", agentName: "Ori", avatarSeed: "otto-lead", firstMessage: "Hi" });
    const user = userEvent.setup();
    const { router } = mountApp("/start");
    expect(await screen.findByText("Can't reach polvo.", {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.queryByText(/needs a program to think with/)).toBeNull();
    expect(path(router)).toBe("/start");
    down = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await titled("Ori is ready to meet you.");
  });

  it("a reload on /start keeps the hello: the handoff is this tab's", async () => {
    const user = userEvent.setup();
    const first = await fresh({ machine: "ready" });
    await youStep(user);
    await user.click(await button("Continue"));
    await titled("Ori is ready to meet you.");
    first.unmount();
    // The handoff holds no secret.
    expect(sessionStorage.getItem("polvo.start.v1")).not.toMatch(/correct horse/);
    const { router } = mountApp("/start");
    await titled("Ori is ready to meet you.");
    expect(path(router)).toBe("/start");
  });
});

describe("first run: the setup code", () => {
  it("asks for it on the first screen only when the server wants it; wrong sends you back", async () => {
    const user = userEvent.setup();
    const { router } = await fresh({ code: true });
    const field = await screen.findByLabelText("Setup code");
    expect(field).toHaveAttribute("type", "password");
    expect(field).toHaveAccessibleDescription(
      "The setup code from the install. The link it printed fills it in for you.",
    );
    // Never a variable or a file name on the page.
    expect(document.body.textContent).not.toMatch(/POLVO_SETUP_TOKEN/);
    await user.type(screen.getByLabelText("Your name"), "Ana Souza");
    await user.type(screen.getByLabelText("Email"), "ana@example.com");
    await user.type(screen.getByLabelText("Password"), "correct horse");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(field).toHaveAccessibleDescription(/Paste the setup code from the install\.$/);

    await user.type(field, "not-it{Enter}");
    await user.click(await button("Continue"));
    // The server checks it when the account is made: back to the first screen, error on the field.
    await titled("First, who are you?");
    expect(await screen.findByText(/That code doesn't match/)).toBeInTheDocument();
    // The drawing and its words agree: not a hello now.
    expect(screen.getByRole("img", { name: "Polvo, failed" })).toBeInTheDocument();
    await user.clear(screen.getByLabelText("Setup code"));
    await user.type(screen.getByLabelText("Setup code"), `${MOCK_SETUP_CODE}{Enter}`);
    await user.click(await button("Continue"));
    await waitFor(() => expect(path(router)).toBe("/start"), { timeout: 3000 });
    // Never stored.
    expect(JSON.stringify(sessionStorage)).not.toContain(MOCK_SETUP_CODE);
  });

  it("the installer's link fills it in, and it leaves the address at once", async () => {
    const user = userEvent.setup();
    const { router } = await fresh({ code: true, at: `/welcome#code=${MOCK_SETUP_CODE}` });
    expect(await screen.findByLabelText("Setup code")).toHaveValue(MOCK_SETUP_CODE);
    await waitFor(() => expect(router.state.location.hash).toBe(""));
    await youStep(user);
    await user.click(await button("Continue"));
    await waitFor(() => expect(path(router)).toBe("/start"), { timeout: 3000 });
  });
});

describe("first run: the steps", () => {
  const done: Answers = {
    ...emptyAnswers(),
    name: "Ana",
    email: "ana@example.com",
    password: "correct horse",
    leadName: "Mara",
  };
  const starter = {} as SetupStatus["starters"][number];
  const lead = {} as NonNullable<SetupStatus["lead"]>;

  it("asks who you are, then the main agent; the team is a line on it", () => {
    expect(stepsFor({ starters: [starter], lead })).toEqual(["you", "lead"]);
    // No main agent in the catalog: the second step is the team checklist.
    expect(stepsFor({ starters: [starter], lead: null })).toEqual(["you", "lead"]);
    expect(stepsFor({ starters: [], lead: null })).toEqual(["you"]);
  });

  it("names the first space for the owner", () => {
    expect(defaultSpaceName("Sam Rivera")).toBe("Sam's space");
    expect(defaultSpaceName("  ")).toBe("My space");
  });

  it("never opens past a step that still needs an answer; old addresses fall back to you", () => {
    const steps = stepsFor({ starters: [starter], lead });
    expect(resolveStep(steps, "lead", done)).toBe("lead");
    expect(resolveStep(steps, "lead", { ...done, password: "" })).toBe("you");
    expect(resolveStep(steps, "lead", done, { codeRequired: true })).toBe("you");
    expect(resolveStep(steps, "lead", { ...done, setupCode: "x" }, { codeRequired: true })).toBe(
      "lead",
    );
    for (const old of ["hello", "team", "space", "code", "check", "ready"])
      expect(resolveStep(steps, old, done)).toBe("you");
    expect(resolveStep(steps, null, emptyAnswers())).toBe("you");
  });

  it("keeps everything but the password and the code", () => {
    writeDraft(
      {
        ...done,
        setupCode: "secret-code",
        leadSeed: "lead-sky",
        personality: "calm",
        team: ["core/scout"],
      },
      "lead",
    );
    const raw = sessionStorage.getItem("polvo.welcome.v3") ?? "";
    expect(raw).not.toMatch(/correct horse|secret-code/);
    expect(readDraft()).toMatchObject({
      name: "Ana",
      furthest: "lead",
      leadName: "Mara",
      leadSeed: "lead-sky",
      personality: "calm",
      team: ["core/scout"],
    });
    // A hand-edited draft: an unknown personality falls back, a broken team means "everyone".
    sessionStorage.setItem(
      "polvo.welcome.v3",
      JSON.stringify({ personality: "grumpy", team: [1, 2], furthest: "space" }),
    );
    expect(readDraft()).toMatchObject({ personality: "warm", team: null, furthest: null });
  });

  it("reads the older setup's draft once, dropping its space name and step", () => {
    sessionStorage.setItem(
      "polvo.welcome.v2",
      JSON.stringify({
        name: "Ana",
        email: "ana@example.com",
        spaceName: "Padaria",
        furthest: "check",
        leadName: "Mara",
        personality: "calm",
        team: ["core/scout"],
        message: "Hello there",
      }),
    );
    const draft = readDraft();
    expect(draft).toMatchObject({
      name: "Ana",
      email: "ana@example.com",
      leadName: "Mara",
      personality: "calm",
      team: ["core/scout"],
      message: "Hello there",
      furthest: null,
    });
    expect(draft).not.toHaveProperty("spaceName");
    expect(sessionStorage.getItem("polvo.welcome.v2")).toBeNull();
    expect(sessionStorage.getItem("polvo.welcome.v3")).not.toContain("Padaria");
  });

  it("explains each problem in words that say what to do", () => {
    expect(problems("you", { ...done, password: "1234567" }).password).toBe(
      "Use at least 8 characters: 1 more to go.",
    );
    expect(problems("you", done, { codeRequired: true }).setupCode).toBe(
      "Paste the setup code from the install.",
    );
    expect(problems("you", done)).toEqual({});
    expect(problems("lead", { ...done, leadName: " " }).leadName).toMatch(/Give your main agent/);
    // Without a main agent the step is the team checklist, which asks nothing.
    expect(problems("lead", { ...done, leadName: " " }, { lead: false })).toEqual({});
    expect(problems("lead", { ...done, leadName: "iza" }, { taken: ["Iza"] }).leadName).toBe(
      "Iza is a ready-made agent's name. Pick another, so the two don't get mixed up.",
    );
  });

  it("reads the setup code after # in the installer's link", () => {
    expect(codeFromHash("#code=abc-123")).toBe("abc-123");
    expect(codeFromHash("#code=%20abc%20")).toBe("abc");
    expect(codeFromHash("")).toBe("");
    expect(codeFromHash("#other=1")).toBe("");
  });
});

describe("first run: after the account (/start)", () => {
  const handoff: StartHandoff = {
    agentId: "a1",
    agentName: "Ori",
    avatarSeed: "otto-lead",
    firstMessage: "Hi Ori.",
  };

  it("connects first, then says hi; without an agent or a handoff it is done", () => {
    expect(startStep({ anyReady: false, handoff, later: false })).toBe("connect");
    expect(startStep({ anyReady: true, handoff, later: false })).toBe("hi");
    expect(startStep({ anyReady: false, handoff, later: true })).toBe("hi");
    expect(startStep({ anyReady: false, handoff: null, later: false })).toBe("connect");
    expect(startStep({ anyReady: true, handoff: null, later: false })).toBe("done");
    expect(startStep({ anyReady: false, handoff: null, later: true })).toBe("done");
    // Setup made the account but not the agent (`agentId: null`): no hi, the app.
    const orphan = { ...handoff, agentId: null };
    expect(startStep({ anyReady: true, handoff: orphan, later: false })).toBe("done");
  });

  it("keeps the handoff in this tab only, and takes only what has the right shape", () => {
    writeHandoff(handoff);
    expect(readHandoff()).toEqual(handoff);
    sessionStorage.setItem("polvo.start.v1", JSON.stringify({ agentName: 3 }));
    expect(readHandoff()).toBeNull();
    sessionStorage.setItem("polvo.start.v1", "{not json");
    expect(readHandoff()).toBeNull();
    writeHandoff(handoff);
    clearHandoff();
    expect(readHandoff()).toBeNull();
  });
});

describe("sign in", () => {
  it("the owner made in setup signs in with their own password, and only with it", async () => {
    const user = userEvent.setup();
    const server = startMockServer();
    await server.fetch("/api/__mock/fresh-install", { method: "POST" });
    await server.fetch("/api/setup", {
      method: "POST",
      body: JSON.stringify({
        name: "Ana Souza",
        email: "ana@example.com",
        password: "correct horse",
        spaceName: "Padaria",
      }),
    });
    await server.fetch("/api/auth/sign-out", { method: "POST" });

    const { router } = mountApp("/");
    await waitFor(() => expect(path(router)).toBe("/sign-in"), { timeout: 3000 });
    expect(await h1()).toHaveTextContent("Welcome back");
    expect(screen.getByRole("img", { name: "Polvo, idle" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /sign up|create/i })).toBeNull();
    expect(screen.getByText(/stay signed in on this device for 30 days/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(screen.getByText("Type the email you set polvo up with.")).toBeInTheDocument();
    expect(screen.getByText("Type your password.")).toBeInTheDocument();

    await user.type(screen.getByLabelText("Email"), "ana@example.com");
    await user.type(screen.getByLabelText("Password"), "wrong horse{Enter}");
    expect(await screen.findByText("That email and password don't match.")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Polvo, failed" })).toBeInTheDocument();
    expect(path(router)).toBe("/sign-in");

    await user.click(screen.getByRole("button", { name: "Forgot your password?" }));
    // The exact command, in a line that can be copied.
    const line = screen.getByRole("group", { name: "Command to reset your password" });
    expect(line).toHaveTextContent("pnpm polvo reset-password --email you@example.com");
    expect(within(line).getByRole("button", { name: "Copy" })).toBeInTheDocument();
    expect(screen.getByText(/signs every device out/)).toBeInTheDocument();

    await user.clear(screen.getByLabelText("Password"));
    await user.type(screen.getByLabelText("Password"), "correct horse{Enter}");
    await waitFor(() => expect(path(router)).toBe("/"), { timeout: 3000 });
  });
});

describe("demo switches (mock only)", () => {
  it("Reset demo data goes back to a fresh install; the sample data comes back on request", async () => {
    const server = startMockServer();
    await server.fetch("/api/__mock/reset", { method: "POST" });
    let status = (await (await server.fetch("/api/setup")).json()) as SetupStatus;
    expect(status.needed).toBe(true);
    expect((await server.fetch("/api/me")).status).toBe(401);

    await server.fetch("/api/__mock/sample-data", { method: "POST" });
    status = (await (await server.fetch("/api/setup")).json()) as SetupStatus;
    expect(status.needed).toBe(false);
    expect((await server.fetch("/api/me")).status).toBe(200);
  });

  it("offers the catalog's four starter agents with a first message each", async () => {
    const server = startMockServer();
    const status = (await (await server.fetch("/api/setup")).json()) as SetupStatus;
    expect(status.starters.map((s) => s.name)).toEqual(["Iza", "Ayan", "Vero", "Mila"]);
    for (const s of status.starters) expect(s.firstMessage.length).toBeGreaterThan(10);
  });

  it("offers the main agent's template on a fresh install only", async () => {
    const server = startMockServer();
    let status = (await (await server.fetch("/api/setup")).json()) as SetupStatus;
    expect(status.lead).toBeNull();
    await server.fetch("/api/__mock/fresh-install", { method: "POST" });
    status = (await (await server.fetch("/api/setup")).json()) as SetupStatus;
    expect(status.lead).toMatchObject({ id: "core/lead", name: "Ori", avatarSeed: "otto-lead" });
    expect(status.lead!.firstMessage).toMatch(/^Hi\. /);
  });

  it("refuses a main agent named like one of its team", async () => {
    const server = startMockServer();
    await server.fetch("/api/__mock/fresh-install", { method: "POST" });
    const res = await server.fetch("/api/setup", {
      method: "POST",
      body: JSON.stringify({
        name: "Ana",
        email: "ana@example.com",
        password: "correct horse",
        spaceName: "Padaria",
        lead: { name: "Ayan", avatarSeed: "x", traits: [] },
        team: ["core/bram"],
      }),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { message: string } }).error.message).toBe(
      "Ayan is on the team already. Give your main agent another name.",
    );
  });
});

describe("first run: the page's styles", () => {
  const css = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "../src/routes/auth/auth.css"),
    "utf8",
  ).replace(/\/\*[\s\S]*?\*\//g, "");

  it("the question takes focus from script but never draws a ring (it isn't a control)", () => {
    const title = /\.auth-title\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(title).toMatch(/outline:\s*none/);
    expect(css).not.toMatch(/\.auth-title[^{,]*:focus/);
    // Real controls keep theirs.
    expect(css).toMatch(/\.auth-choice:has\(\.auth-choice__input:focus-visible\)/);
  });

  it("every entrance animation stops under reduced motion, and stays within 300 ms", () => {
    const reduced = /prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/g;
    const guarded = [...css.matchAll(reduced)].map((m) => m[1]).join("\n");
    for (const sel of [".auth-host__words", ".auth-form__body > *", ".auth-choices > *"])
      expect(guarded).toContain(sel);
    expect(css).not.toMatch(/animation-delay:[^;]*[1-9]\d{2}ms/);
  });

  it("uses tokens for colour, never raw values", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  });
});

describe("first run: the main agent", () => {
  it("suggests names that are not taken, in turn", () => {
    expect(nextName("Ori")).toBe("Mara");
    expect(nextName("Mara", ["Theo"])).toBe("Iris");
    expect(nextName("someone else")).toBe(NAME_IDEAS[0]);
    expect(nextName(NAME_IDEAS[NAME_IDEAS.length - 1]!)).toBe(NAME_IDEAS[0]);
  });

  it("each personality is a set of the editor's traits, one per group", () => {
    const groups = new Map(AGENT_TRAITS.map((t) => [t.id, t.group]));
    for (const p of PERSONALITIES) {
      expect(
        p.traits.every((id) => groups.has(id)),
        p.id,
      ).toBe(true);
      expect(new Set(p.traits.map((id) => groups.get(id))).size, p.id).toBe(p.traits.length);
    }
  });

  it("offers six looks and keeps the chosen one first on a shuffle", () => {
    expect(initialLooks("otto-lead", null)).toHaveLength(6);
    expect(initialLooks("otto-lead", "look-x")[0]).toBe("look-x");
    expect(initialLooks("otto-lead", "look-x")).toHaveLength(6);
    let n = 0;
    const looks = shuffledLooks("lead-sky", () => (n++ % 97) / 97, ["otto-lead"]);
    expect(looks).toHaveLength(6);
    expect(looks[0]).toBe("lead-sky");
    // The template's own look is never dealt away.
    expect(looks[1]).toBe("otto-lead");
    expect(new Set(looks).size).toBe(6);
  });

  it("the six looks are six different characters: Polvo's own first, then one shape each", () => {
    const first = initialLooks("otto-lead", null);
    expect(first).toEqual(["otto-lead", ...FIRST_LOOKS]);
    expect(first.map(lookName)).toEqual([
      "Polvo's own",
      "an oat cactus",
      "a moss sprout",
      "a stone drop",
      "a slate mushroom",
      "a rose heart",
    ]);
    // A shuffle deals one shape and one colour each too.
    let n = 0;
    const dealt = shuffledLooks("otto-lead", () => (n++ % 89) / 89);
    expect(new Set(dealt.map((seed) => lookName(seed).split(" ").at(-1))).size).toBe(6);
    expect(new Set(dealt.map((seed) => lookName(seed).split(" ").at(-2))).size).toBe(6);
  });

  it("names the seed polvo as Polvo's own: the lagoon octopus", () => {
    expect(lookName("polvo")).toBe("Polvo's own");
    expect(isPolvoLook("Polvo")).toBe(true);
    // the main agent the bundles ship is Polvo's octopus too
    expect(isPolvoLook("otto-lead")).toBe(true);
    expect(isPolvoLook("lead-0")).toBe(false);
  });

  it("addresses the first message to the chosen name", () => {
    expect(leadMessage("Hi. Tell me what you can do.", " Mara ")).toBe(
      "Hi Mara. Tell me what you can do.",
    );
    expect(leadMessage("Hi. Tell me.", "")).toBe("Hi. Tell me.");
  });
});
