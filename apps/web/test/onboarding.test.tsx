import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { AGENT_TRAITS, type SetupStatus } from "@polvo/shared";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import {
  emptyAnswers,
  problems,
  readDraft,
  resolveStep,
  stepsFor,
  writeDraft,
  type Answers,
} from "../src/routes/auth/steps";
import {
  FIRST_LOOKS,
  NAME_IDEAS,
  PERSONALITIES,
  initialLooks,
  leadMessage,
  lookName,
  nextName,
  shuffledLooks,
} from "../src/routes/auth/lead";
import { MOCK_SETUP_CODE } from "../src/mock/domains/auth";
import { mountApp, startMockServer, stubViewport } from "./helpers";

type User = ReturnType<typeof userEvent.setup>;
type Router = { state: { location: { pathname: string; search: string } } };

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

afterEach(() => {
  try {
    sessionStorage.clear();
  } catch {
    /* storage unavailable */
  }
});

/** A fresh install, mounted at `at`. */
async function fresh(
  opts: { machine?: "ready" | "login" | "none"; code?: boolean; at?: string } = {},
) {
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

async function youStep(user: User, password = "correct horse") {
  await user.click(await button("Let's start"));
  await user.type(await screen.findByLabelText("Your name"), "Ana Souza");
  await user.type(screen.getByLabelText("Email"), "ana@example.com");
  await user.type(screen.getByLabelText("Password"), password);
  await user.click(screen.getByRole("button", { name: "Continue" }));
}

async function spaceStep(user: User, name = "Padaria Souza") {
  await user.type(await screen.findByLabelText("Space name"), name);
  await user.click(screen.getByRole("button", { name: "Continue" }));
}

/** The main agent and its team, as suggested: the short path is Continue, Continue. */
async function leadAndTeam(user: User) {
  expect(await h1()).toHaveTextContent("Meet your main agent.");
  await user.click(screen.getByRole("button", { name: "Continue" }));
  expect(await h1()).toHaveTextContent(/Who's on \w+'s team\?/);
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

describe("first run", () => {
  it("goes from nothing to a main agent with a team, and a first message in its chat", async () => {
    const user = userEvent.setup();
    const { router, server } = await fresh({ at: "/automations" });
    // Polvo hosts, big and short: who it is, what it sets up, what this is, how long.
    expect(await h1()).toHaveTextContent("Hi, I'm Polvo! Let's set up your main agent.");
    expect(await h1()).toHaveAccessibleName("Hi, I'm Polvo! Let's set up your main agent.");
    expect(
      screen.getByText("Your own team of AI agents, running on this computer."),
    ).toBeInTheDocument();
    expect(screen.getByText("About a minute")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Polvo, saying hello" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();
    // The deal, before anything is asked: a plain list on the page, with no character in it.
    const deal = screen.getByRole("region", { name: "The deal" });
    expect(within(deal).getAllByRole("listitem")).toHaveLength(3);
    expect(deal).toHaveTextContent("Publishing and sending wait for your OK.");
    expect(within(deal).queryByRole("img")).toBeNull();

    await youStep(user);
    // Right after the account: the main agent, never a worker agent.
    expect(await h1()).toHaveTextContent("Meet your main agent.");
    expect(screen.getByText("Step 2 of 6")).toBeInTheDocument();
    // An agent of its own, not Polvo, and its name is the owner's to change.
    expect(
      screen.getByText("The agent you'll talk to, apart from Polvo. Rename it any time."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "The deal" })).toBeNull();
    const name = screen.getByLabelText("Name");
    expect(name).toHaveValue("Ori");
    expect(name).toHaveFocus();
    // The host is the main agent from here on: Ori, until the owner makes it someone else.
    expect(screen.getByRole("img", { name: "Ori, idle" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Another name" }));
    expect(name).toHaveValue("Mara");
    // A look from the grid, and a personality; the preview follows both.
    const looks = screen.getByRole("radiogroup", { name: "Look" });
    expect(within(looks).getAllByRole("radio")).toHaveLength(6);
    expect(within(looks).getAllByRole("radio")[0]).toBeChecked();
    expect(within(looks).getAllByRole("radio")[0]).toHaveAccessibleName("Look 1: Polvo's own");
    await user.click(within(looks).getByRole("radio", { name: "Look 3: moss with a beret" }));
    expect(within(looks).getByRole("radio", { name: /^Look 3:/ })).toBeChecked();
    // The host takes the name and the look as they are picked.
    expect(screen.getByRole("img", { name: "Mara, idle" })).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: /^Ori,/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "More looks" }));
    // The chosen look stays, first; Polvo's own stays on offer; the others are new.
    expect(within(looks).getAllByRole("radio")).toHaveLength(6);
    expect(within(looks).getAllByRole("radio")[0]).toBeChecked();
    expect(within(looks).getAllByRole("radio")[0]).toHaveAccessibleName(
      "Look 1: moss with a beret",
    );
    expect(within(looks).getByRole("radio", { name: "Look 2: Polvo's own" })).toBeInTheDocument();
    const talks = screen.getByRole("radiogroup", { name: "How it talks" });
    expect(within(talks).getAllByRole("radio")).toHaveLength(5);
    expect(within(talks).getByRole("radio", { name: /Warm & encouraging/ })).toBeChecked();
    await user.click(within(talks).getByRole("radio", { name: /Calm & thorough/ }));
    const preview = screen.getByRole("group", { name: "How it will look" });
    expect(preview).toHaveTextContent("Mara");
    expect(preview).toHaveTextContent(/Let me check a couple of things first/);
    await user.click(screen.getByRole("button", { name: "Continue" }));

    // The main agent's team: every starter, picked by default, any can go. Mara hosts now.
    expect(await h1()).toHaveTextContent("Who's on Mara's team?");
    expect(screen.getByRole("img", { name: "Mara, idle" })).toBeInTheDocument();
    const team = screen.getByRole("group", { name: "Mara's team" });
    const boxes = within(team).getAllByRole("checkbox");
    expect(boxes).toHaveLength(4);
    for (const b of boxes) expect(b).toBeChecked();
    // Vero and Ayan are the GitHub plugin's reviewer and fixer too: one line says so.
    expect(
      screen.getByText(
        "Once GitHub is connected, Vero can review your pull requests and Ayan can fix what the review found.",
      ),
    ).toBeInTheDocument();
    await user.click(within(team).getByRole("checkbox", { name: /Iza/ }));
    await user.click(within(team).getByRole("checkbox", { name: /Vero/ }));
    expect(
      screen.getByText("Once GitHub is connected, Ayan can fix what a pull request review found."),
    ).toBeInTheDocument();
    expect(within(team).getByRole("checkbox", { name: /Iza/ })).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(await h1()).toHaveTextContent("Nice to meet you, Ana. Name your first space.");
    await spaceStep(user);

    expect(await h1()).toHaveTextContent("This computer is ready.");
    expect(screen.getByText("Claude Code is installed and signed in.")).toBeInTheDocument();
    expect(screen.getByText("Cursor CLI is not installed.")).toBeInTheDocument();
    expect(screen.getByText("Optional")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(await h1()).toHaveTextContent("Mara is ready to meet you.");
    // Glad about it, and it says so in words too.
    expect(screen.getByRole("img", { name: "Mara, happy" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /You.*Ana Souza/ })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Main agent.*Mara · Calm & thorough/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Its team.*Ayan and Mila/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /First space.*Padaria Souza/ })).toBeInTheDocument();
    const box = screen.getByLabelText<HTMLTextAreaElement>("Your first message to Mara");
    // Ready to send as it is: what it and its team can do, questions back, a first thing to do.
    expect(box.value).toMatch(/^Hi Mara\. Tell me in a few lines what you and your team can do/);
    expect(box.value).toMatch(/two or three questions about my project/);
    expect(box.value).not.toMatch(/\.\.\.|…|\[|</);
    const sent = box.value;
    await user.click(screen.getByRole("button", { name: "Say hi to Mara" }));

    await waitFor(() => expect(path(router)).toMatch(/^\/chat\//), { timeout: 3000 });
    expect(await screen.findAllByText(sent, {}, { timeout: 3000 })).not.toHaveLength(0);
    expect(await screen.findByRole("navigation", { name: "Main" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Space: Padaria Souza/ })).toBeInTheDocument();

    // The owner exists now, with the name typed, and setup is closed for good.
    const me = (await (await server.fetch("/api/me")).json()) as { user: unknown };
    expect(me.user).toMatchObject({ name: "Ana Souza", email: "ana@example.com" });
    const again = await server.fetch("/api/setup", { method: "POST", body: "{}" });
    expect(again.status).toBe(409);
    expect(readDraft()).toBeNull();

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
    expect(mara.instructions).not.toContain("Ori");
    expect(mara.traits).toEqual(["plain", "thorough", "asks-first"]);
    const edges = (
      await inSpace<{ items: { fromAgentId: string; toAgentId: string }[] }>(server, "/team/edges")
    ).items;
    const nameOf = new Map(agents.map((a) => [a.id, a.name]));
    expect(
      edges.map((e) => `${nameOf.get(e.fromAgentId)}>${nameOf.get(e.toAgentId)}`).sort(),
    ).toEqual(["Mara>Ayan", "Mara>Mila"]);
    const threads = (await inSpace<{ items: { agentId: string | null }[] }>(server, "/threads"))
      .items;
    expect(threads[0]!.agentId).toBe(mara.id);
    expect(path(router)).toBe(
      `/chat/${(await inSpace<{ items: { id: string }[] }>(server, "/threads")).items[0]!.id}`,
    );
  });

  it("the main agent can't take a ready-made agent's name, and may work alone", async () => {
    const user = userEvent.setup();
    const { server } = await fresh();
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
    expect(await h1()).toHaveTextContent("Meet your main agent.");
    await user.clear(name);
    await user.type(name, "Mara{Enter}");

    expect(await h1()).toHaveTextContent("Who's on Mara's team?");
    const team = screen.getByRole("group", { name: "Mara's team" });
    for (const b of within(team).getAllByRole("checkbox")) await user.click(b);
    expect(screen.getByText("Mara works alone for now.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await spaceStep(user);
    await user.click(await button("Continue"));
    expect(await h1()).toHaveTextContent("Mara is ready to meet you.");
    expect(
      screen.getByRole("button", { name: /Its team.*Nobody yet: Mara works alone/ }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open the chat without sending" }));
    await waitFor(async () =>
      expect(
        (await inSpace<{ items: { name: string }[] }>(server, "/agents")).items.map((a) => a.name),
      ).toEqual(["Mara"]),
    );
  });

  it("says what is missing next to the field, and Enter continues", async () => {
    const user = userEvent.setup();
    await fresh();
    await user.click(await button("Let's start"));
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
    expect(screen.getByLabelText("Name")).toHaveFocus();
  });

  it("shows the password on request", async () => {
    const user = userEvent.setup();
    await fresh();
    await user.click(await button("Let's start"));
    const field = await screen.findByLabelText("Password");
    expect(field).toHaveAttribute("type", "password");
    await user.click(screen.getByRole("button", { name: "Show password" }));
    expect(field).toHaveAttribute("type", "text");
    await user.click(screen.getByRole("button", { name: "Hide password" }));
    expect(field).toHaveAttribute("type", "password");
  });

  it("going back keeps every answer, and a name idea fills the space", async () => {
    const user = userEvent.setup();
    await fresh();
    await youStep(user);
    await user.click(await button("Another name"));
    await leadAndTeam(user);
    await user.click(await button("Ana's company"));
    expect(screen.getByLabelText("Space name")).toHaveValue("Ana's company");
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(await h1()).toHaveTextContent("Who's on Mara's team?");
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByLabelText("Name")).toHaveValue("Mara");
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByLabelText("Your name")).toHaveValue("Ana Souza");
    expect(screen.getByLabelText("Password")).toHaveValue("correct horse");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await leadAndTeam(user);
    expect(await screen.findByLabelText("Space name")).toHaveValue("Ana's company");
  });

  it("a reload mid-way picks up where you were, asking only for the password again", async () => {
    const user = userEvent.setup();
    const first = await fresh();
    await youStep(user);
    await user.click(await button("Another name"));
    await user.click(screen.getByRole("radio", { name: /Playful/ }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await user.click(await screen.findByRole("checkbox", { name: /Iza/ }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await spaceStep(user);
    expect(await h1()).toHaveTextContent("This computer is ready");
    first.unmount();

    const { router } = mountApp("/welcome?step=check");
    expect(await h1()).toHaveTextContent("First, who are you?");
    expect(router.state.location.search).toBe("?step=you");
    expect(screen.getByText("Picking up where you left off.")).toBeInTheDocument();
    expect(screen.getByLabelText("Your name")).toHaveValue("Ana Souza");
    expect(screen.getByLabelText("Password")).toHaveValue("");
    // Never stored, not even for a moment.
    expect(JSON.stringify(sessionStorage)).not.toMatch(/correct horse/);

    await user.type(screen.getByLabelText("Password"), "correct horse{Enter}");
    expect(await h1()).toHaveTextContent("This computer is ready");
    // The main agent and its team came back too.
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(await h1()).toHaveTextContent("Mara is ready to meet you.");
    expect(screen.getByRole("button", { name: /Main agent.*Mara · Playful/ })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Its team.*Ayan, Vero and Mila/ }),
    ).toBeInTheDocument();
  });

  it("a deep link past an unanswered step lands on that step", async () => {
    const { router } = await fresh({ at: "/welcome?step=ready" });
    expect(await h1()).toHaveTextContent("First, who are you?");
    expect(router.state.location.search).toBe("?step=you");
  });

  it("works with the keyboard alone, at phone width", async () => {
    const user = userEvent.setup();
    stubViewport("phone");
    const { router } = await fresh();
    // The path changes before the step renders; under load a tab could land on an empty page.
    await button("Let's start");
    await user.tab();
    expect(screen.getByRole("button", { name: "Let's start" })).toHaveFocus();
    await user.keyboard("{Enter}");
    await user.keyboard("Ana Souza");
    await user.tab();
    await user.keyboard("ana@example.com");
    await user.tab();
    await user.keyboard("correct horse{Enter}");
    // The main agent: its name has focus; Enter keeps the suggestion.
    expect(await h1()).toHaveTextContent("Meet your main agent.");
    await focused(() => screen.getByLabelText("Name"));
    await user.keyboard("{Enter}");
    // The team: a step with nothing to type puts focus on its question (script-only focus, so
    // it is a heading, not a tab stop); Space unticks.
    expect(await h1()).toHaveTextContent("Who's on Ori's team?");
    await focused(heading);
    expect(await h1()).toHaveAttribute("tabindex", "-1");
    await user.tab();
    expect(screen.getByRole("checkbox", { name: /Iza/ })).toHaveFocus();
    await user.keyboard(" ");
    expect(screen.getByRole("checkbox", { name: /Iza/ })).not.toBeChecked();
    for (let i = 0; i < 5; i++) await user.tab(); // Ayan, Vero, Mila, Back, Continue
    expect(screen.getByRole("button", { name: "Continue" })).toHaveFocus();
    await user.keyboard("{Enter}");
    await user.keyboard("Padaria{Enter}");
    expect(await h1()).toHaveTextContent("This computer is ready");
    // Back, Check again, Continue follow the question.
    await focused(heading);
    await user.tab();
    await user.tab();
    await user.tab();
    expect(screen.getByRole("button", { name: "Continue" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(await h1()).toHaveTextContent("Ori is ready to meet you.");
    await focused(heading);
    for (let i = 0; i < 6; i++) await user.tab(); // five summary rows, then the message
    expect(screen.getByLabelText("Your first message to Ori")).toHaveFocus();
    await user.keyboard("{Tab}{Tab}{Tab}");
    expect(screen.getByRole("button", { name: "Say hi to Ori" })).toHaveFocus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(path(router)).toMatch(/^\/chat\//), { timeout: 3000 });
  });
});

describe("first run: the harness check", () => {
  it("nothing found: says what to do, checks again, and lets you carry on", async () => {
    const user = userEvent.setup();
    await fresh({ machine: "none" });
    await youStep(user);
    await leadAndTeam(user);
    await spaceStep(user);
    expect(await h1()).toHaveTextContent("Your agents need a program to think with.");
    expect(screen.getByText("Claude Code is not installed.")).toBeInTheDocument();
    expect(screen.getByText("None is ready yet.")).toBeInTheDocument();
    // The host's state says it is the owner's turn.
    expect(screen.getByRole("img", { name: "Ori, needs you" })).toBeInTheDocument();

    // The pretend host plays the owner fixing it: installed, then signed in.
    await user.click(screen.getByRole("button", { name: "Check again" }));
    expect(
      await screen.findByText("Claude Code is installed but not signed in."),
    ).toBeInTheDocument();
    expect(screen.getByText("Needs sign-in")).toBeInTheDocument();
    expect(screen.getByText(/run claude and sign in/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByText("Claude Code is installed and signed in.")).toBeInTheDocument();
    expect(screen.getByText("Checked again: Claude Code is ready.")).toBeInTheDocument();
    expect(await h1()).toHaveTextContent("This computer is ready.");
    expect(screen.getByRole("img", { name: "Ori, idle" })).toBeInTheDocument();
  });

  it("carrying on without one still sets up, and the agent's chat waits", async () => {
    const user = userEvent.setup();
    const { router } = await fresh({ machine: "login" });
    await youStep(user);
    await leadAndTeam(user);
    await spaceStep(user);
    expect(await h1()).toHaveTextContent("Your agents need a program to think with.");
    await user.click(screen.getByRole("button", { name: "Continue without one" }));
    expect(await h1()).toHaveTextContent("Ori is ready to meet you.");
    expect(screen.queryByLabelText(/Your first message/)).toBeNull();
    expect(screen.getByText("Ori's chat will be waiting.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open Ori's chat" }));
    await waitFor(() => expect(path(router)).toMatch(/^\/chat\//), { timeout: 3000 });
  });
});

describe("first run: the setup code", () => {
  it("asks for it only when the server wants it, and sends you back to it when wrong", async () => {
    const user = userEvent.setup();
    const { router } = await fresh({ code: true });
    await youStep(user);
    await leadAndTeam(user);
    await spaceStep(user);
    expect(await h1()).toHaveTextContent("Your setup code, please.");
    expect(screen.getByText("POLVO_SETUP_TOKEN")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByText("Paste the setup code to continue.")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Setup code"), "not-it{Enter}");
    await user.click(await button("Continue")); // the check
    await user.click(await button("Open the chat without sending"));

    await waitFor(async () => expect(await h1()).toHaveTextContent("Your setup code, please."));
    expect(await screen.findByText(/That code doesn't match/)).toBeInTheDocument();
    await user.clear(screen.getByLabelText("Setup code"));
    await user.type(screen.getByLabelText("Setup code"), `${MOCK_SETUP_CODE}{Enter}`);
    await user.click(await button("Continue"));
    await user.click(await button("Open the chat without sending"));
    await waitFor(() => expect(path(router)).toMatch(/^\/chat\//), { timeout: 3000 });
  });

  it("never shows the step on an install that doesn't ask", () => {
    const status = { tokenRequired: false, starters: [] } as Pick<
      SetupStatus,
      "tokenRequired" | "starters"
    >;
    expect(stepsFor(status)).toEqual(["hello", "you", "space", "check", "ready"]);
    expect(stepsFor({ ...status, tokenRequired: true })).toContain("code");
  });

  it("asks for the main agent right after the account, then its team", () => {
    const status = {
      tokenRequired: false,
      starters: [{} as SetupStatus["starters"][number]],
      lead: {} as NonNullable<SetupStatus["lead"]>,
    };
    expect(stepsFor(status)).toEqual(["hello", "you", "lead", "team", "space", "check", "ready"]);
    expect(stepsFor({ ...status, lead: null })).toEqual([
      "hello",
      "you",
      "team",
      "space",
      "check",
      "ready",
    ]);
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

describe("first run: the steps", () => {
  const done: Answers = {
    ...emptyAnswers(),
    name: "Ana",
    email: "ana@example.com",
    password: "correct horse",
    spaceName: "Padaria",
  };
  const steps = stepsFor({
    tokenRequired: false,
    starters: [{} as SetupStatus["starters"][number]],
  });

  it("never opens past a step that still needs an answer", () => {
    expect(resolveStep(steps, "ready", done)).toBe("ready");
    expect(resolveStep(steps, "ready", { ...done, password: "" })).toBe("you");
    expect(resolveStep(steps, "ready", { ...done, spaceName: " " })).toBe("space");
    expect(resolveStep(steps, "code", done)).toBe("hello");
    expect(resolveStep(steps, null, emptyAnswers())).toBe("hello");
  });

  it("keeps everything but the password and the code", () => {
    writeDraft(
      {
        ...done,
        setupCode: "secret-code",
        leadName: "Mara",
        leadSeed: "lead-sky",
        personality: "calm",
        team: ["core/scout"],
      },
      "check",
    );
    const raw = sessionStorage.getItem("polvo.welcome.v2") ?? "";
    expect(raw).not.toMatch(/correct horse|secret-code/);
    expect(readDraft()).toMatchObject({
      name: "Ana",
      spaceName: "Padaria",
      furthest: "check",
      leadName: "Mara",
      leadSeed: "lead-sky",
      personality: "calm",
      team: ["core/scout"],
    });
    // A hand-edited draft: an unknown personality falls back, a broken team means "everyone".
    sessionStorage.setItem(
      "polvo.welcome.v2",
      JSON.stringify({ personality: "grumpy", team: [1, 2] }),
    );
    expect(readDraft()).toMatchObject({ personality: "warm", team: null });
  });

  it("explains each problem in words that say what to do", () => {
    expect(problems("you", { ...done, password: "1234567" }).password).toBe(
      "Use at least 8 characters: 1 more to go.",
    );
    expect(problems("space", { ...done, spaceName: "" }).spaceName).toMatch(/even a short one/);
    expect(problems("check", emptyAnswers())).toEqual({});
    expect(problems("lead", { ...done, leadName: " " }).leadName).toMatch(/Give your main agent/);
    expect(problems("lead", { ...done, leadName: "iza" }, { taken: ["Iza"] }).leadName).toBe(
      "Iza is a ready-made agent's name. Pick another, so the two don't get mixed up.",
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
    // Polvo's own look is never dealt away.
    expect(looks[1]).toBe("otto-lead");
    expect(new Set(looks).size).toBe(6);
  });

  it("the six looks are six different characters: Polvo first, then one crayon each", () => {
    const first = initialLooks("otto-lead", null);
    expect(first).toEqual(["otto-lead", ...FIRST_LOOKS]);
    expect(first.map(lookName)).toEqual([
      "Polvo's own",
      "coral with a sprout",
      "moss with a beret",
      "sand with a pencil",
      "stone with glasses",
      "lilac with a cap",
    ]);
    // A shuffle deals one crayon each too.
    let n = 0;
    const dealt = shuffledLooks("otto-lead", () => (n++ % 89) / 89);
    expect(new Set(dealt.map((seed) => lookName(seed).split(" ")[0])).size).toBe(6);
  });

  it("addresses the first message to the chosen name", () => {
    expect(leadMessage("Hi. Tell me what you can do.", " Mara ")).toBe(
      "Hi Mara. Tell me what you can do.",
    );
    expect(leadMessage("Hi. Tell me.", "")).toBe("Hi. Tell me.");
  });
});
