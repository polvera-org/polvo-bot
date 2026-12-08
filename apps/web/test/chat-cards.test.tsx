import type { ApprovalDto } from "@polvo/shared";
import { ToastProvider } from "@polvo/ui";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { AGENT, SPACE, threadOf } from "../src/mock/fixtures/ids";
import { APPROVALS } from "../src/mock/player";
import { T } from "../src/mock/types";
import { Composer, STOP_GUARD_MS, wraps } from "../src/routes/chat/Composer";
import {
  box,
  composer,
  idle,
  lastTurn,
  say,
  sendButton,
  stopButton,
  user,
} from "./chat-helpers";
import { renderApp } from "./helpers";

/** The chat's own controls: at the end of the shell's top bar on a wide screen. */
const bar = () => within(document.querySelector<HTMLElement>(".shell-bar__context")!);

/** The message box's placeholder while the agent works. */
const WAITS = /is working\. What you send now waits its turn\./;

/** The message box's edged field: `data-expanded` on it is the two-row form. */
const field = () => document.querySelector<HTMLElement>(".composer__field")!;

/** The line under the message box: found once it is there, then read fresh each time. */
const statusLine = async () => {
  await screen.findByTestId("status-line");
  return () => screen.getByTestId("status-line");
};
/** The part of the line that opens the Changes sheet: where the branch goes and its state. */
const changes = () => screen.getByTestId("status-open");

/** The page a page card is about: its thumbnail links to the page's own screen. */
const pageName = (card: HTMLElement) =>
  card.querySelector<HTMLAnchorElement>("a.page-thumb")!.getAttribute("href")!.split("/").pop()!;

/** The Shop Assistant has a code project with somewhere to send a pull request, and helpers. */
const shop = () => renderApp(`/chat/${threadOf(AGENT.cobuShop)}`, { spaceId: SPACE.cobu });

describe("the composer", () => {
  it("offers the commands on a slash, filters them, and works with arrows, Enter and Escape", async () => {
    const u = user();
    shop();
    const input = await box();
    await u.type(input, "/");
    const list = await screen.findByRole("listbox", { name: "Commands" });
    // `/new` is gone: another conversation is another chat (New chat in the header). The app's
    // commands come first, then the agent's own skills (they arrive with their own request).
    await waitFor(() =>
      expect(
        within(list)
          .getAllByRole("option")
          .map((o) => o.querySelector(".slash__name")?.textContent),
      ).toEqual([
        "/clear",
        "/compact",
        "/diff",
        "/commit",
        "/discard",
        "/pr",
        "/stop",
        "/model",
        "/product-listing",
        "/brand-voice",
      ]),
    );
    const options = within(list).getAllByRole("option");
    // Every command says what it does, or why it cannot run right now.
    expect(options[0]).toHaveTextContent("Start fresh and hide the earlier messages.");
    expect(options[2]).toHaveTextContent("No changes waiting.");
    expect(options[2]).toHaveAttribute("aria-disabled", "true");
    expect(options[6]).toHaveTextContent("Nothing is running.");
    expect(options[0]).toHaveAttribute("aria-selected", "true");
    expect(input).toHaveAttribute("aria-activedescendant", options[0]!.id);

    await u.keyboard("{ArrowUp}");
    expect(within(list).getAllByRole("option")[9]).toHaveAttribute("aria-selected", "true");
    await u.keyboard("{ArrowDown}{ArrowDown}");
    expect(within(list).getAllByRole("option")[1]).toHaveAttribute("aria-selected", "true");

    await u.type(input, "mo");
    expect(within(list).getAllByRole("option")).toHaveLength(1);
    await u.keyboard("{Escape}");
    expect(screen.queryByRole("listbox", { name: "Commands" })).toBeNull();
    expect(input).toHaveValue("/mo");
    // Typing on brings it back; Enter runs the highlighted command and empties the box.
    await u.type(input, "d");
    await u.keyboard("{Enter}");
    expect(await screen.findByRole("dialog", { name: "Thinks with, works in" })).toBeInTheDocument();
    expect(input).toHaveValue("");
    expect(screen.queryAllByTestId("message").some((m) => /\/mod/.test(m.textContent))).toBe(false);
  });

  it("a tap picks a command too, and a command that cannot run stays put", async () => {
    const u = user();
    shop();
    const input = await box();
    await u.type(input, "/");
    await u.click(await screen.findByRole("option", { name: /\/diff/ }));
    // Nothing to show: it does not run, and the list is still there.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("listbox", { name: "Commands" })).toBeInTheDocument();
    await u.click(screen.getByRole("option", { name: /\/clear/ }));
    expect(
      await screen.findByRole("dialog", { name: /Clear this chat with Shop Assistant/ }),
    ).toBeInTheDocument();
    expect(input).toHaveValue("");
  });

  it("holds every command behind the plus button, for people who never type one", async () => {
    const u = user();
    shop();
    await box();
    await u.click((await composer()).getByRole("button", { name: "Attach and commands" }));
    const menu = await screen.findByRole("menu", { name: "Attach and commands" });
    const items = within(menu).getAllByRole("menuitem");
    expect(
      items.map((i) => i.querySelector(".command-item__label")?.textContent ?? i.textContent),
    ).toEqual([
      "Attach a picture",
      "Clear this chat",
      "Compact the conversation",
      "View changes",
      "Keep changes",
      "Discard changes",
      "Open a pull request",
      "Stop",
      "Thinks with…",
    ]);
    expect(within(menu).getByRole("menuitem", { name: /View changes/ })).toBeDisabled();
    await u.click(within(menu).getByRole("menuitem", { name: /Thinks with/ }));
    // The setup panel under the box: the model in use is marked; another one applies from the
    // next message, after the calm step (another model hands the conversation over).
    const panel = await screen.findByRole("dialog", { name: "Thinks with, works in" });
    const models = within(panel).getByRole("radiogroup", { name: "Model" });
    expect(within(models).getByRole("radio", { name: "Claude Sonnet" })).toHaveAttribute("aria-checked", "true");
    await u.click(within(models).getByRole("radio", { name: "Claude Opus" }));
    await u.click(within(panel).getByRole("button", { name: "Apply" }));
    expect(within(panel).getByTestId("setup-foot")).toHaveTextContent("We'll carry the conversation over as a summary");
    await u.click(within(panel).getByRole("button", { name: "Switch" }));
    expect(await screen.findByText(/continues on Claude · Claude Opus|continues on .*Opus/)).toBeInTheDocument();
  });

  it("Shift+Enter makes a new line; on a phone Enter does too and the button sends", async () => {
    const u = user();
    const { unmount } = shop();
    const input = await box();
    await u.type(input, "alpha{Shift>}{Enter}{/Shift}omega");
    expect(input).toHaveValue("alpha\nomega");
    expect(screen.queryAllByTestId("message").some((m) => /alpha/.test(m.textContent))).toBe(false);
    await u.keyboard("{Enter}");
    await waitFor(() => expect(input).toHaveValue(""));
    expect(
      (await screen.findByText(/^alpha\s+omega$/)).closest("[data-testid=message]"),
    ).not.toBeNull();
    await idle();
    unmount();

    renderApp(`/chat/${threadOf(AGENT.cobuShop)}`, { spaceId: SPACE.cobu, viewport: "phone" });
    const phone = await box();
    await u.type(phone, "first{Enter}second");
    expect(phone).toHaveValue("first\nsecond");
    await u.click(await sendButton());
    await waitFor(() => expect(phone).toHaveValue(""));
  });

  it("the round controls are one kind: plus, then the words, then microphone and Send", async () => {
    shop();
    const input = await box();
    const inside = await composer();
    const controls = [
      inside.getByRole("button", { name: "Attach and commands" }),
      inside.getByRole("button", { name: "Voice input" }),
      await sendButton(),
    ];
    for (const control of controls) {
      expect(control).toHaveClass("polvo-icon-button", "composer__control");
      expect(field()).toContainElement(control);
    }
    // In the page's order: plus, the box, the microphone, Send. Nothing is running, so it is Send.
    const order = [controls[0]!, input, controls[1]!, controls[2]!];
    for (let i = 1; i < order.length; i++) {
      expect(
        order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    expect(await stopButton()).toBeNull();
  });

  it("while it works the last button is Stop, and Send again once there is something to send", async () => {
    const u = user();
    renderApp(`/chat/${threadOf(AGENT.polResearch)}`, { spaceId: SPACE.polvera, resume: false });
    const input = await box();
    await waitFor(async () => expect(await stopButton()).toBeInTheDocument());
    const inside = await composer();
    const last = () => field().querySelector<HTMLElement>(".composer__actions > :last-child")!;
    const stop = (await stopButton())!;
    const mic = inside.getByRole("button", { name: "Voice input" });
    // One button, not two: the same round control and size class as Send, in Send's place. The
    // kit's danger variant is the flame outline. That the circle measures what Send's does is
    // CSS (chat.css), which jsdom does not lay out.
    expect(inside.queryByRole("button", { name: "Send" })).toBeNull();
    expect(stop).toBe(last());
    expect(stop).toHaveClass("polvo-icon-button", "composer__control", "polvo-button--danger");
    expect(mic.compareDocumentPosition(stop) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The sentence that says a message will wait is the box's placeholder, not a line under it.
    expect(input).toHaveAttribute("placeholder", expect.stringMatching(WAITS));
    expect(screen.queryByText(WAITS)).toBeNull();

    // Blank space is nothing to send. The first letter makes it Send, in the same element, and
    // the caret stays in the box; more letters change nothing.
    await u.type(input, " ");
    expect(await stopButton()).toBe(stop);
    await u.type(input, "a");
    const send = await sendButton();
    expect(send).toBe(stop);
    expect(send).toBe(last());
    expect(send).toHaveClass("polvo-icon-button", "composer__control", "polvo-button--sky");
    expect(send).toBeEnabled();
    expect(await stopButton()).toBeNull();
    expect(input).toHaveFocus();
    await u.type(input, "nd more");
    expect(await sendButton()).toBe(send);
    // The run can still be stopped with words in the box: the command is in the plus menu.
    await u.click(inside.getByRole("button", { name: "Attach and commands" }));
    const menu = await screen.findByRole("menu", { name: "Attach and commands" });
    expect(within(menu).getByRole("menuitem", { name: /^Stop/ })).toBeEnabled();
    await u.keyboard("{Escape}");
    // Emptied, it is Stop again, and it stops.
    await u.clear(input);
    expect(await stopButton()).toBe(stop);
    expect(input).toHaveFocus();
    await u.click(stop);
    await idle();
    await waitFor(() =>
      expect(input).not.toHaveAttribute("placeholder", expect.stringMatching(WAITS)),
    );
    expect(input).toHaveAttribute("placeholder", expect.stringMatching(/^Message /));
    expect(await sendButton()).toBeDisabled();
  });

  it("a second press on Send does not stop the run: Stop waits a moment after a send", async () => {
    const u = user();
    const onStop = vi.fn();
    const onSend = vi.fn(() => Promise.resolve());
    // Only the clock is faked: the guard reads the time, nothing here waits on a timer.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      render(
        <ToastProvider>
          <Composer
            threadId="thread-stop-guard"
            agentName="Polvo"
            running
            commands={{
              running: true,
              hasChanges: false,
              hasKept: false,
              canOpenPr: false,
              hasConversation: true,
              hasHistory: true,
            }}
            onSend={onSend}
            onCommand={vi.fn()}
            onStop={onStop}
            upload={() => Promise.reject(new Error("not in this test"))}
            onUploadError={vi.fn()}
            voice={{
              status: null,
              transcribe: () => Promise.reject(new Error("not in this test")),
              openSettings: vi.fn(),
            }}
          />
        </ToastProvider>,
      );
      const input = await box();
      await u.type(input, "And the dates");
      const button = await sendButton();
      await u.click(button);
      expect(onSend).toHaveBeenCalledTimes(1);
      // The same button is Stop now, and looks it: not disabled, only deaf for a moment.
      await waitFor(async () => expect(await stopButton()).toBe(button));
      expect(button).toBeEnabled();
      await u.click(button);
      expect(onStop).not.toHaveBeenCalled();
      vi.setSystemTime(Date.now() + STOP_GUARD_MS - 1);
      await u.click(button);
      expect(onStop).not.toHaveBeenCalled();
      vi.setSystemTime(Date.now() + 1);
      await u.click(button);
      expect(onStop).toHaveBeenCalledTimes(1);
      expect(onSend).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("takes the two-row form for more than one line, and the one-row form once emptied", async () => {
    const u = user();
    shop();
    const input = await box();
    expect(field()).not.toHaveAttribute("data-expanded");
    // A short line stays one row. (Whether a long line wrapped is measured, and jsdom measures
    // nothing: `wraps` below is that rule.)
    await u.type(input, "alpha");
    expect(field()).not.toHaveAttribute("data-expanded");
    await u.keyboard("{Shift>}{Enter}{/Shift}");
    expect(field()).toHaveAttribute("data-expanded", "true");
    // The same box, still focused, with the caret where it was.
    expect(input).toHaveFocus();
    expect(input).toBe(await box());
    await u.keyboard("omega");
    expect(input).toHaveValue("alpha\nomega");
    await u.clear(input);
    expect(field()).not.toHaveAttribute("data-expanded");
    expect(input).toHaveFocus();
  });

  it("a line has wrapped when the box measures more than a line and a half", () => {
    // 16px text at 1.55, 10px of padding above and below.
    expect(wraps(45, 24.8, 20)).toBe(false);
    expect(wraps(70, 24.8, 20)).toBe(true);
    // No stylesheet (a line height of "normal"): never a guess.
    expect(wraps(500, Number.NaN, 20)).toBe(false);
    expect(wraps(70, 24.8, Number.NaN)).toBe(true);
  });

  it("attaches a picture, shows it before sending, and sends it with the message", async () => {
    const u = user();
    const { container } = shop();
    await box();
    const file = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], "mug.png", {
      type: "image/png",
    });
    const input = container.querySelector<HTMLInputElement>("input[type=file]")!;
    expect(input).toHaveAttribute("accept", expect.stringContaining("image/png"));
    fireEvent.change(input, { target: { files: [file] } });
    const strip = await screen.findByRole("list", { name: "Pictures to send" });
    await waitFor(() => expect(strip.querySelector(".is-ready")).not.toBeNull());
    // A picture alone is a message.
    expect(await sendButton()).toBeEnabled();
    // Pictures take the two-row form; without them (and without words) it is one row again.
    expect(field()).toHaveAttribute("data-expanded", "true");
    await u.click(within(strip).getByRole("button", { name: "Remove mug.png" }));
    expect(screen.queryByRole("list", { name: "Pictures to send" })).toBeNull();
    expect(field()).not.toHaveAttribute("data-expanded");
    expect(await sendButton()).toBeDisabled();

    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() =>
      expect(
        screen.getByRole("list", { name: "Pictures to send" }).querySelector(".is-ready"),
      ).not.toBeNull(),
    );
    await u.click(await sendButton());
    const picture = await screen.findByRole("button", { name: "Open picture: mug.png" });
    expect(picture.closest("[data-testid=message]")).not.toBeNull();
    expect(screen.queryByRole("list", { name: "Pictures to send" })).toBeNull();
    // Anything that is not a picture is refused, in words.
    fireEvent.change(input, {
      target: { files: [new File(["x"], "notes.pdf", { type: "application/pdf" })] },
    });
    expect(await screen.findByText(/Only pictures can be attached/)).toBeInTheDocument();
  });
});

describe("cards in the conversation", () => {
  it("approval: says exactly what will happen; a no stays on record", async () => {
    const u = user();
    shop();
    await say(u, "Install the dependencies");
    const card = await screen.findByTestId("approval-card");
    expect(card).toHaveTextContent(/^Needs your OK: /);
    expect(card.querySelector("dl")).not.toBeNull();
    expect(card).toHaveTextContent(/Waits for you until .*After that the answer is no\./);
    // Three answers, in plain words.
    expect(within(card).getByRole("button", { name: "Allow" })).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Always allow" })).toBeInTheDocument();
    await u.click(within(card).getByRole("button", { name: "Not now" }));
    await idle();
    const decided = within(lastTurn()).getByTestId("approval-card");
    expect(decided).toHaveTextContent("You said no");
    expect(within(decided).queryByRole("button")).toBeNull();
  });

  it("approval: shows the summary exactly as written, never as markdown", async () => {
    const u = user();
    const { server } = shop();
    // The summary carries the agent's name: make it look like markdown.
    const name = "**Shop** [bot](https://evil.example)";
    server.db.table<{ id: string; name: string }>(T.agents).update(AGENT.cobuShop, { name });
    await say(u, "Install the dependencies");
    const card = await screen.findByTestId("approval-card");
    const summary = card.querySelector(".chat-card__literal")!;
    expect(summary.textContent).toBe(
      `${name} wants to run a command that reaches outside its folder.`,
    );
    expect(summary.querySelector("strong, a")).toBeNull();
    expect(within(card).queryByRole("link")).toBeNull();
  });

  it("approval: one that nobody answers expires, and says so", async () => {
    const u = user();
    const { server } = shop();
    await say(u, "Install the dependencies");
    await screen.findByTestId("approval-card");
    const pending = server.db
      .table<ApprovalDto & { spaceId: string }>(APPROVALS)
      .find((a) => a.status === "pending" && a.threadId === threadOf(AGENT.cobuShop))!;
    server.player.expire(pending.runId!, pending.id);
    await idle();
    const card = within(lastTurn()).getByTestId("approval-card");
    expect(card).toHaveTextContent("Nobody answered in time");
    expect(card).toHaveTextContent("It was not done. Ask again if you still want it.");
  });

  it("changes: a turn that leaves files uncommitted asks nothing; the status line says it", async () => {
    const u = user();
    shop();
    // Before any work: the setup, calm, and nothing about changes. No branch on the line.
    const line = await statusLine();
    await waitFor(() => expect(line()).toHaveTextContent(/shop-site/));
    expect(line()).not.toHaveTextContent(/agent\//);
    expect(line()).not.toHaveClass("status-line--waiting");
    expect(screen.queryByTestId("status-open")).toBeNull();

    await say(u, "Fix the date format in the footer");
    await idle();
    // The turn keeps its record of the files, in plain words, with nothing to answer.
    const card = await within(lastTurn()).findByTestId("changes-card");
    expect(card).toHaveTextContent(/Changed \d+ files/);
    expect(card).toHaveTextContent(/Edited/);
    expect(card).toHaveTextContent(/private file was also touched/i);
    expect(card).not.toHaveTextContent(/Keep them\?|Nothing is saved yet/);
    expect(within(card).queryAllByRole("button")).toHaveLength(0);
    // No prompt anywhere: no Keep, no Discard, no pull request offer, nothing waiting for a yes.
    expect(screen.queryByRole("button", { name: "Keep changes" })).toBeNull();
    expect(screen.queryByRole("button", { name: /pull request/i })).toBeNull();
    expect(screen.queryByRole("button", { name: "More about these changes" })).toBeNull();
    expect(screen.queryByLabelText("Waiting for you")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();

    await waitFor(() => expect(changes()).toHaveTextContent(/^\d+ uncommitted files \+\d+ −\d+$/));
    expect(line()).toHaveClass("status-line--waiting");
    expect(changes()).toHaveAccessibleName(
      /^\d+ uncommitted files: \d+ lines? added, \d+ removed\. Open the changes$/,
    );
  });

  it("changes: the status line opens the sheet, which keeps them and then opens a pull request", async () => {
    const u = user();
    shop();
    await say(u, "Fix the date format in the footer");
    await idle();
    const line = await statusLine();
    await waitFor(() => expect(line()).toHaveTextContent(/uncommitted files/));

    await u.click(changes());
    const sheet = await screen.findByRole("dialog", { name: "Changes" });
    const files = await within(sheet).findAllByTestId("diff-file");
    expect(files.length).toBeGreaterThan(1);
    // The first file is open; a private one never shows what is in it.
    expect(files[0]!.querySelector("pre")).not.toBeNull();
    const secret = files.find((f) => /\.env/.test(f.textContent))!;
    await u.click(within(secret).getByRole("button"));
    expect(secret).toHaveTextContent(/A private file .* never kept/);
    expect(secret.querySelector("pre")).toBeNull();
    expect(sheet).toHaveTextContent(
      "Nothing is saved yet. Keeping saves these files in the project's history; discarding puts them back.",
    );
    expect(
      within(sheet)
        .getAllByRole("button")
        .map((b) => b.textContent)
        .filter((t) => /Discard|pull request|Keep/.test(t ?? "")),
    ).toEqual(["Discard…", "Open a pull request…", "Keep changes"]);

    await u.click(within(sheet).getByRole("button", { name: "Keep changes" }));
    expect(await screen.findByText("Changes kept")).toBeInTheDocument();
    expect(screen.getByText("1 private file left out.")).toBeInTheDocument();
    // Kept, not sent: the line offers the Changes sheet, which says how far ahead the branch is.
    await waitFor(() => expect(changes()).toHaveTextContent(/^Changes$/));
    expect(line()).not.toHaveClass("status-line--waiting");
    // Keeping asked nothing more: no pull request offer followed it.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("button", { name: /pull request/i })).toBeNull();

    // The owner asks for one by hand, from the sheet. The approval card is the only thing shown.
    await u.click(changes());
    const again = await screen.findByRole("dialog", { name: "Changes" });
    expect(within(again).getByTestId("branch-state")).toHaveTextContent(
      /^agent\/\S+ → main\. 1 commit ahead of main\.$/,
    );
    expect(again).toHaveTextContent(
      "No uncommitted files. The kept changes are saved in the project's history and not sent anywhere yet.",
    );
    expect(within(again).queryByRole("button", { name: "Keep changes" })).toBeNull();
    await u.click(within(again).getByRole("button", { name: "Open a pull request…" }));
    const ask = await screen.findByRole("dialog", { name: "Needs your OK: Open a pull request" });
    expect(screen.queryByRole("dialog", { name: "Changes" })).toBeNull();
    expect(ask).toHaveTextContent(/Nothing is merged/);
    expect(ask).toHaveTextContent("Into");
    await u.click(within(ask).getByRole("button", { name: "Allow" }));
    expect(
      await screen.findByText("Allowed. The pull request opens in a moment."),
    ).toBeInTheDocument();
    await waitFor(() => expect(line()).toHaveTextContent(/Pull request #\d+ open$/));
    expect(line()).not.toHaveTextContent(/agent\//);
    await u.click(changes());
    const sent = await screen.findByRole("dialog", { name: "Changes" });
    expect(sent).toHaveTextContent(
      "No uncommitted files. The changes were sent for review as a pull request.",
    );
    expect(
      within(sent).getByRole("link", { name: "See the pull request on GitHub" }),
    ).toHaveAttribute("href", expect.stringMatching(/\/pull\/\d+$/));
  });

  it("changes: Keep and a pull request say they are writing, and a second click sends nothing", async () => {
    const u = user();
    const { server } = shop();
    await say(u, "Fix the date format in the footer");
    await idle();
    const line = await statusLine();
    await waitFor(() => expect(line()).toHaveTextContent(/uncommitted files/));

    // The server is asking the agent for the text: hold the answer until the test lets it go.
    const real = server.fetch;
    const sent: string[] = [];
    const held: Record<string, () => void> = {};
    server.fetch = async (url, init) => {
      const kind = /\/sessions\/[^/]+\/(commit|pr)$/.exec(String(url))?.[1];
      if (kind && init?.method === "POST") {
        sent.push(kind);
        await new Promise<void>((resolve) => (held[kind] = resolve));
      }
      return real(url, init);
    };

    await u.click(changes());
    const sheet = await screen.findByRole("dialog", { name: "Changes" });
    await u.click(within(sheet).getByRole("button", { name: "Keep changes" }));
    const writing = await within(sheet).findByRole("button", { name: "Writing the message…" });
    expect(writing).toHaveAttribute("aria-busy", "true");
    await u.click(writing);
    expect(sent).toEqual(["commit"]);
    held.commit!();
    expect(await screen.findByText("Changes kept")).toBeInTheDocument();
    await waitFor(() => expect(changes()).toHaveTextContent(/^Changes$/));

    await u.click(changes());
    const kept = await screen.findByRole("dialog", { name: "Changes" });
    await u.click(within(kept).getByRole("button", { name: "Open a pull request…" }));
    const describing = await within(kept).findByRole("button", {
      name: "Writing the description…",
    });
    await u.click(describing);
    expect(sent).toEqual(["commit", "pr"]);
    held.pr!();
    const ask = await screen.findByRole("dialog", { name: "Needs your OK: Open a pull request" });
    // The whole description, lines kept, in a region that scrolls: what is approved goes out.
    const description = within(ask).getByRole("region", { name: "Description" });
    expect(description.textContent).toContain("## Checks done\n\n- Folder check");
    expect(description.textContent).toContain('Opened by polvo from the chat "Spring sale"');
    expect(description).toHaveClass("polvo-scroll");
    server.fetch = real;
  });

  it("changes: discarding asks first; a pull request left undecided waits in the chat", async () => {
    const u = user();
    shop();
    await say(u, "Fix the date format in the footer");
    await idle();
    const line = await statusLine();
    await waitFor(() => expect(line()).toHaveTextContent(/uncommitted files/));
    await u.click(changes());
    const sheet = await screen.findByRole("dialog", { name: "Changes" });
    await u.click(within(sheet).getByRole("button", { name: "Open a pull request…" }));
    const ask = await screen.findByRole("dialog", { name: "Needs your OK: Open a pull request" });
    await u.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(ask).not.toBeInTheDocument();
    // Closed without an answer: the approval is still there, as a card, with both buttons.
    const waiting = await screen.findByLabelText("Waiting for you");
    expect(within(waiting).getByTestId("approval-card")).toBeInTheDocument();
    await u.click(within(waiting).getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(screen.queryByLabelText("Waiting for you")).toBeNull());

    await u.click(changes());
    const again = await screen.findByRole("dialog", { name: "Changes" });
    await u.click(within(again).getByRole("button", { name: "Discard…" }));
    const confirm = await screen.findByRole("dialog", { name: "Discard these changes?" });
    expect(confirm).toHaveTextContent("This can't be undone.");
    await u.click(within(confirm).getByRole("button", { name: "Discard changes" }));
    expect(await screen.findByText("Changes discarded")).toBeInTheDocument();
    // Back to calm: the setup alone. The turn keeps its record of what it had changed.
    await waitFor(() => expect(screen.queryByTestId("status-open")).toBeNull());
    expect(line()).not.toHaveClass("status-line--waiting");
    expect(within(lastTurn()).getByTestId("changes-card")).toHaveTextContent(/Changed \d+ files/);
  });

  it("changes: the commands still keep them, for people who type", async () => {
    const u = user();
    shop();
    await say(u, "Fix the date format in the footer");
    await idle();
    const line = await statusLine();
    await waitFor(() => expect(line()).toHaveTextContent(/uncommitted files/));
    const input = await box();
    await u.click(input);
    await u.paste("/diff");
    await u.keyboard("{Enter}");
    expect(await screen.findByRole("dialog", { name: "Changes" })).toBeInTheDocument();
    await u.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await u.click(input);
    await u.paste("/commit");
    await u.keyboard("{Enter}");
    expect(await screen.findByText("Changes kept")).toBeInTheDocument();
    await waitFor(() => expect(changes()).toHaveTextContent(/^Changes$/));
  });

  // `/new` is gone (orchestration): a new chat is its own chat, so waiting changes stay put.
  it("New chat from the menu leaves the changes waiting in the chat they belong to", async () => {
    const u = user();
    const { router } = shop();
    const here = router.state.location.pathname;
    await say(u, "Fix the date format in the footer");
    await idle();
    const line = await statusLine();
    await waitFor(() => expect(line()).toHaveTextContent(/uncommitted files/));
    await u.click(bar().getByRole("button", { name: "Chat options" }));
    expect(screen.queryByRole("menuitem", { name: "New conversation" })).toBeNull();
    // One way in to the setup: the line under the box. The menu no longer holds it.
    expect(screen.queryByRole("menuitem", { name: /Thinks with|Works in/ })).toBeNull();
    await u.click(await screen.findByRole("menuitem", { name: "New chat" }));
    // No question about the changes: nothing is reset, a separate chat opens.
    await waitFor(() => expect(router.state.location.pathname).not.toBe(here));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByText("Say hello to Shop Assistant")).toBeInTheDocument();
    expect(screen.queryAllByTestId("changes-card")).toHaveLength(0);
    // The new chat has no copy of the folder yet, and says nothing about files.
    expect(screen.queryByTestId("status-line")?.textContent ?? "").not.toMatch(/uncommitted/);

    // Back in the first chat, the files are still uncommitted, and the line still says so.
    await router.navigate(here);
    await screen.findByTestId("changes-card", {}, { timeout: 3000 });
    await waitFor(() =>
      expect(screen.getByTestId("status-line")).toHaveTextContent(/\d+ uncommitted files/),
    );
  });

  it("page built: preview is one tap, publishing asks first and says who can open it", async () => {
    const u = user();
    const { router, server } = shop();
    await say(u, "Build a landing page for the mugs");
    await idle();
    const card = await within(lastTurn()).findByTestId("page-card");
    expect(card).toHaveTextContent(/Draft 1/);
    expect(card).toHaveTextContent("Only you can see it until you publish it.");
    await u.click(within(card).getByRole("button", { name: "Publish…" }));
    const ask = await screen.findByRole("dialog", { name: /^Publish ".*"\?$/ });
    expect(ask).toHaveTextContent("Publishing needs your OK");
    expect(ask).toHaveTextContent("Who can open it");
    expect(ask).toHaveTextContent("People on your network who are signed in to polvo");
    await u.click(within(ask).getByRole("button", { name: "Publish" }));
    // The card itself says it happened: the page's own state, its address as a link.
    await waitFor(() =>
      expect(within(lastTurn()).getByTestId("page-card")).toHaveAttribute("data-state", "live"),
    );
    const live = within(lastTurn()).getByTestId("page-card");
    expect(live).toHaveTextContent("Live");
    expect(within(live).getByRole("status")).toHaveTextContent(/^It's live\./);
    const res = await server.fetch(`/api/pages/${pageName(live)}`, {
      headers: { "x-space-id": SPACE.cobu },
    });
    const { page } = (await res.json()) as { page: { liveUrl: string } };
    expect(within(live).getByTestId("page-live-link")).toHaveAttribute("href", page.liveUrl);
    expect(within(live).queryByRole("button", { name: "Publish…" })).toBeNull();
    await u.click(within(live).getByRole("button", { name: "Open its screen" }));
    expect(router.state.location.pathname).toMatch(/^\/pages\//);
  });

  it("page built: a publish the agent asked for waits on the card, and is answered there", async () => {
    const u = user();
    const { server, queryClient } = shop();
    await say(u, "Build a landing page for the mugs");
    await idle();
    const card = await within(lastTurn()).findByTestId("page-card");
    const name = pageName(card);
    // The agent asks to put it live (what its page_publish tool does on the server).
    const asked = await server.fetch(`/api/pages/${name}/publish`, {
      method: "POST",
      headers: { "x-space-id": SPACE.cobu, "content-type": "application/json" },
      body: JSON.stringify({ version: 1 }),
    });
    expect(((await asked.json()) as { status: string }).status).toBe("needs_approval");
    await queryClient.invalidateQueries();

    await waitFor(() => expect(card).toHaveAttribute("data-state", "waiting"));
    expect(card).toHaveTextContent("Waiting for your OK");
    expect(card).toHaveTextContent(
      /asked to put version 1 live\. Nothing changes until you say yes\./,
    );
    expect(within(card).queryByRole("button", { name: "Publish…" })).toBeNull();
    await u.click(within(card).getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(card).toHaveAttribute("data-state", "live"));
    expect(within(card).getByTestId("page-live-link")).toBeInTheDocument();
  });

  it("page built: the card believes the page, whatever was said about it", async () => {
    const u = user();
    const { server, queryClient } = shop();
    await say(u, "Build a landing page for the mugs");
    await idle();
    const card = await within(lastTurn()).findByTestId("page-card");
    const name = pageName(card);
    const call = (body: unknown) =>
      server.fetch(`/api/pages/${name}/publish`, {
        method: "POST",
        headers: { "x-space-id": SPACE.cobu, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    // Published behind the card's back (approved in another window; the agent may even have
    // said it failed): the page is live, so the card is.
    const { approvalId } = (await (await call({ version: 1 })).json()) as { approvalId: string };
    await server.fetch(`/api/approvals/${approvalId}/decision`, {
      method: "POST",
      headers: { "x-space-id": SPACE.cobu, "content-type": "application/json" },
      body: JSON.stringify({ decision: "approve" }),
    });
    await call({ version: 1, approvalId });
    await queryClient.invalidateQueries();
    await waitFor(() => expect(card).toHaveAttribute("data-state", "live"));
    expect(within(card).getByTestId("page-live-link")).toBeInTheDocument();
  });

  it("handed-off work: one closed line of status, that opens to the helper's run and its own screen", async () => {
    const u = user();
    const { router } = shop();
    await say(u, "Ask the stock checker what is left");
    await idle();
    const row = await within(lastTurn()).findByTestId("handoff-card");
    await waitFor(() => expect(row.dataset.state).toBe("done"));
    expect(row).toHaveTextContent(/Stock Checker|Copywriter/);
    expect(row).toHaveTextContent("Three sources found. Two agree; one is older and less reliable.");
    expect(row).not.toHaveTextContent("Working on it…");
    // Closed by default: one line, no box of its own.
    const toggle = within(row).getAllByRole("button")[0]!;
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveAccessibleName(/^(Stock Checker|Copywriter), Done: Three sources found\./);
    expect(within(row).queryByRole("region")).toBeNull();
    expect(row).not.toHaveClass("handoff");

    await u.click(toggle);
    const work = within(row).getByRole("region", { name: /(Stock Checker|Copywriter)'s work/ });
    // The task first, as it was handed over, then what the helper did.
    const [task] = await within(work).findAllByTestId("message");
    expect(task).toHaveTextContent("Shop Assistant asked");
    expect(task).toHaveTextContent("Find two or three solid sources on: Ask the stock checker what is left");
    expect((await within(work).findAllByText(/Three sources found/)).length).toBeGreaterThan(0);
    await u.click(toggle);
    expect(within(row).queryByRole("region")).toBeNull();

    await u.click(toggle);
    await u.click(within(row).getByRole("link", { name: "Open" }));
    expect(router.state.location.pathname).toMatch(
      new RegExp(`^/chat/${threadOf(AGENT.cobuShop)}/work/`),
    );
    expect(await screen.findByText("Shop Assistant asked")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
  });

  it("handed-off work that failed says so in its line", async () => {
    const u = user();
    shop();
    await say(u, "Ask the stock checker for something impossible");
    await idle();
    const row = await within(lastTurn()).findByTestId("handoff-card");
    await waitFor(() => expect(row.dataset.state).toBe("failed"));
    expect(row).toHaveTextContent("Couldn't finish.");
    expect(row).not.toHaveTextContent("Open to see why");
  });

  it("a budget stop explains itself and offers the next step", async () => {
    const u = user();
    shop();
    await say(u, "This will be expensive");
    await idle();
    const card = await within(lastTurn()).findByTestId("end-card");
    expect(card).toHaveTextContent("Paused at the spending limit");
    expect(card).toHaveTextContent("Nothing is lost.");
    expect(within(card).getByRole("link", { name: "Change the limit" })).toHaveAttribute(
      "href",
      "/settings/budgets",
    );
    await u.click(within(card).getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.getAllByText("Continue").length).toBeGreaterThan(0));
    await idle();
    // The stop is history now; only the newest turn offers buttons.
    const cards = screen.getAllByTestId("end-card");
    expect(within(cards[0]!).queryByRole("button", { name: "Continue" })).toBeNull();
  });

  it("a failure says what happened and what to do, and Try again sends the same words", async () => {
    const u = user();
    shop();
    await say(u, "Make it crash");
    await idle();
    const card = await within(lastTurn()).findByTestId("end-card");
    expect(card).toHaveTextContent("Couldn't finish");
    expect(card).toHaveTextContent(/search service did not answer/);
    expect(card).toHaveTextContent("Try again, or say it another way.");
    await u.click(within(card).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getAllByText("Make it crash")).toHaveLength(2));
  });

  it("a picture from the agent opens large; a tidy-up mid-task is a line that explains itself", async () => {
    const u = user();
    shop();
    await say(u, "Draw a chart of sales");
    await idle();
    await u.click(await within(lastTurn()).findByRole("button", { name: /^Open picture: / }));
    const big = await screen.findByRole("dialog");
    expect(big.querySelector("img")).not.toBeNull();
    await u.keyboard("{Escape}");

    await say(u, "Tidy up what we know");
    await idle();
    const line = within(lastTurn()).getByRole("button", { name: "Conversation compacted here" });
    await u.click(line);
    expect(within(lastTurn()).getByText(/carries on from that summary/)).toBeInTheDocument();
  });
});
