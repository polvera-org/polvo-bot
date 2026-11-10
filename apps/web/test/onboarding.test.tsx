import type { SetupStatus } from "@polvo/shared";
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
import { MOCK_SETUP_CODE } from "../src/mock/domains/auth";
import { mountApp, startMockServer, stubViewport } from "./helpers";

type User = ReturnType<typeof userEvent.setup>;
type Router = { state: { location: { pathname: string; search: string } } };

const path = (router: Router) => router.state.location.pathname;
const h1 = () => screen.findByRole("heading", { level: 1 }, { timeout: 3000 });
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

describe("first run", () => {
  it("goes from nothing to a first message in the first agent's chat", async () => {
    const user = userEvent.setup();
    const { router, server } = await fresh({ at: "/automations" });
    expect(await h1()).toHaveTextContent("Let's set up polvo");
    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();

    await youStep(user);
    expect(await h1()).toHaveTextContent("Nice to meet you, Ana.");
    expect(screen.getByText("Step 2 of 5")).toBeInTheDocument();
    await spaceStep(user);

    expect(await h1()).toHaveTextContent("This computer is ready for agents.");
    expect(screen.getByText("Claude Code is installed and signed in.")).toBeInTheDocument();
    expect(screen.getByText("Cursor CLI is not installed.")).toBeInTheDocument();
    expect(screen.getByText("Optional")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(await h1()).toHaveTextContent("Pick your first teammate.");
    const group = screen.getByRole("radiogroup", { name: "Your first teammate" });
    // The first ready-made agent is picked already: the shortest path is Continue.
    expect(within(group).getByRole("radio", { name: /Pixel/ })).toBeChecked();
    expect(within(group).getAllByRole("radio")).toHaveLength(5);
    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(await h1()).toHaveTextContent("Pixel is ready to meet you.");
    expect(screen.getByRole("button", { name: /You.*Ana Souza/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /First space.*Padaria Souza/ })).toBeInTheDocument();
    const box = screen.getByLabelText("Your first message to Pixel");
    expect((box as HTMLTextAreaElement).value).toMatch(/what you can build for me/);
    await user.clear(box);
    await user.type(box, "Hi. What should we look into first?");
    await user.click(screen.getByRole("button", { name: "Say hi to Pixel" }));

    await waitFor(() => expect(path(router)).toMatch(/^\/chat\//), { timeout: 3000 });
    expect(
      await screen.findByText("Hi. What should we look into first?", {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(await screen.findByRole("navigation", { name: "Main" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Space: Padaria Souza/ })).toBeInTheDocument();

    // The owner exists now, with the name typed, and setup is closed for good.
    const me = (await (await server.fetch("/api/me")).json()) as { user: unknown };
    expect(me.user).toMatchObject({ name: "Ana Souza", email: "ana@example.com" });
    const again = await server.fetch("/api/setup", { method: "POST", body: "{}" });
    expect(again.status).toBe(409);
    expect(readDraft()).toBeNull();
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
    expect(await h1()).toHaveTextContent(/What should we call your first space/);
    expect(screen.getByLabelText("Space name")).toHaveFocus();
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
    await user.click(await button("Ana's company"));
    expect(screen.getByLabelText("Space name")).toHaveValue("Ana's company");
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByLabelText("Your name")).toHaveValue("Ana Souza");
    expect(screen.getByLabelText("Password")).toHaveValue("correct horse");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByLabelText("Space name")).toHaveValue("Ana's company");
  });

  it("a reload mid-way picks up where you were, asking only for the password again", async () => {
    const user = userEvent.setup();
    const first = await fresh();
    await youStep(user);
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
    await user.tab();
    expect(screen.getByRole("button", { name: "Let's start" })).toHaveFocus();
    await user.keyboard("{Enter}");
    await user.keyboard("Ana Souza");
    await user.tab();
    await user.keyboard("ana@example.com");
    await user.tab();
    await user.keyboard("correct horse{Enter}");
    await user.keyboard("Padaria{Enter}");
    expect(await h1()).toHaveTextContent("This computer is ready");
    // A step with nothing to type puts focus on its question; Back, Check again, Continue follow.
    expect(await h1()).toHaveFocus();
    await user.tab();
    await user.tab();
    await user.tab();
    expect(screen.getByRole("button", { name: "Continue" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(await h1()).toHaveTextContent("Pick your first teammate.");
    // Tab into the group, arrows choose.
    await user.tab();
    expect(screen.getByRole("radio", { name: /Pixel/ })).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("radio", { name: /Juno/ })).toBeChecked();
    await user.tab();
    await user.tab();
    expect(screen.getByRole("button", { name: "Continue" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(await h1()).toHaveTextContent("Juno is ready to meet you.");
    expect(await h1()).toHaveFocus();
    for (let i = 0; i < 5; i++) await user.tab(); // four summary rows, then the message
    expect(screen.getByLabelText("Your first message to Juno")).toHaveFocus();
    await user.keyboard("{Tab}{Tab}{Tab}");
    expect(screen.getByRole("button", { name: "Say hi to Juno" })).toHaveFocus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(path(router)).toMatch(/^\/chat\//), { timeout: 3000 });
  });
});

describe("first run: the harness check", () => {
  it("nothing found: says what to do, checks again, and lets you carry on", async () => {
    const user = userEvent.setup();
    await fresh({ machine: "none" });
    await youStep(user);
    await spaceStep(user);
    expect(await h1()).toHaveTextContent("Your agents need a program to think with.");
    expect(screen.getByText("Claude Code is not installed.")).toBeInTheDocument();
    expect(screen.getByText("None of them is ready yet.")).toBeInTheDocument();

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
    expect(await h1()).toHaveTextContent("This computer is ready for agents.");
  });

  it("carrying on without one still sets up, and the agent's chat waits", async () => {
    const user = userEvent.setup();
    const { router } = await fresh({ machine: "login" });
    await youStep(user);
    await spaceStep(user);
    expect(await h1()).toHaveTextContent("Your agents need a program to think with.");
    await user.click(screen.getByRole("button", { name: "Continue without one" }));
    await user.click(await button("Continue"));
    expect(await h1()).toHaveTextContent("Pixel is ready to meet you.");
    expect(screen.queryByLabelText(/Your first message/)).toBeNull();
    expect(screen.getByText("Pixel's chat will be waiting.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open Pixel's chat" }));
    await waitFor(() => expect(path(router)).toMatch(/^\/chat\//), { timeout: 3000 });
  });
});

describe("first run: the setup code", () => {
  it("asks for it only when the server wants it, and sends you back to it when wrong", async () => {
    const user = userEvent.setup();
    const { router } = await fresh({ code: true });
    await youStep(user);
    await spaceStep(user);
    expect(await h1()).toHaveTextContent("One more thing: your setup code.");
    expect(screen.getByText("POLVO_SETUP_TOKEN")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByText("Paste the setup code to continue.")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Setup code"), "not-it{Enter}");
    await user.click(await button("Continue")); // the check
    await user.click(await button("Continue")); // the teammate
    await user.click(await button("Open the chat without sending"));

    await waitFor(async () =>
      expect(await h1()).toHaveTextContent("One more thing: your setup code."),
    );
    expect(await screen.findByText(/That setup code doesn't match/)).toBeInTheDocument();
    await user.clear(screen.getByLabelText("Setup code"));
    await user.type(screen.getByLabelText("Setup code"), `${MOCK_SETUP_CODE}{Enter}`);
    await user.click(await button("Continue"));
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
    expect(screen.queryByRole("link", { name: /sign up|create/i })).toBeNull();
    expect(screen.getByText(/stay signed in on this device for 30 days/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(screen.getByText("Type the email you set polvo up with.")).toBeInTheDocument();
    expect(screen.getByText("Type your password.")).toBeInTheDocument();

    await user.type(screen.getByLabelText("Email"), "ana@example.com");
    await user.type(screen.getByLabelText("Password"), "wrong horse{Enter}");
    expect(await screen.findByText("That email and password don't match.")).toBeInTheDocument();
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
    expect(status.starters.map((s) => s.name)).toEqual(["Pixel", "Juno", "Scout", "Quill"]);
    for (const s of status.starters) expect(s.firstMessage.length).toBeGreaterThan(10);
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
    writeDraft({ ...done, setupCode: "secret-code" }, "check");
    const raw = sessionStorage.getItem("polvo.welcome.v1") ?? "";
    expect(raw).not.toMatch(/correct horse|secret-code/);
    expect(readDraft()).toMatchObject({ name: "Ana", spaceName: "Padaria", furthest: "check" });
  });

  it("explains each problem in words that say what to do", () => {
    expect(problems("you", { ...done, password: "1234567" }).password).toBe(
      "Use at least 8 characters: 1 more to go.",
    );
    expect(problems("space", { ...done, spaceName: "" }).spaceName).toMatch(/even a short one/);
    expect(problems("check", emptyAnswers())).toEqual({});
  });
});
