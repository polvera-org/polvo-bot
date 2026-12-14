import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { AGENT, AUTOMATION, routineThread, SPACE, threadOf } from "../src/mock/fixtures/ids";
import { CHAT } from "../src/mock/fixtures/orchestration";
import { STOP_GUARD_MS } from "../src/routes/chat/Composer";
import { recallScroll, rememberScroll } from "../src/routes/chat/scrollMemory";
import { box, composer, idle, lastTurn, say, sendButton, stopButton, user } from "./chat-helpers";
import { mountApp, renderApp } from "./helpers";

const polvera = { spaceId: SPACE.polvera };
const cobu = { spaceId: SPACE.cobu };
/** A short thread (one earlier exchange, no folder): quick to draw, so quick to test. */
const copywriter = `/chat/${threadOf(AGENT.cobuCopy)}`;
const main = () => screen.getByRole("main");
/** The chat's own controls (its status, folder, "…" menu): at the end of the shell's top bar. */
const bar = () => within(document.querySelector<HTMLElement>(".shell-bar__context")!);
/** The bar of a screen that is not a chat: back, the title, its actions. */
const screenBar = () => within(main().querySelector<HTMLElement>(".polvo-screen__bar")!);

/**
 * A thread end to end on the mock: open it from the chat list, send, watch the reply arrive with
 * its tool calls as rows between its words, approve, then "reload" (fresh query cache, same mock
 * data) and see the same scroll replayed.
 */
describe("a thread on the mock", () => {
  it("opens from the chat list, at the newest message, and reading it clears the count", async () => {
    const u = user();
    const { router } = renderApp(`/chat/${threadOf(AGENT.polZine)}`, polvera);
    // The chat list has the agent's chats, the fold below its main chat.
    const list = await screen.findByRole("complementary", { name: "Chats" });
    const row = await within(list).findByRole("link", { name: /^Zine Editor/ });
    // Its chats are open for the agent on show: the main chat is the first of them.
    const main = await within(list).findByRole("link", { name: /^Main chat/ });
    await u.click(main);
    expect(router.state.location.pathname).toBe(`/chat/${threadOf(AGENT.polZine)}`);
    expect(await box()).toHaveAttribute("placeholder", "Message Zine Editor");
    // Opening the thread read it: the row no longer counts anything new.
    await waitFor(() =>
      expect(row.querySelector(".polvo-chat-row__unread")).toBeNull(),
    );
  });

  it("sends, shows each tool call as a row in order, waits for an OK, and replays the same after reload", async () => {
    const u = user();
    const { unmount } = renderApp(copywriter, cobu);
    await say(u, "Install the dependencies and run the test suite");
    expect(await box()).toHaveValue("");

    // The run stops at an approval. What it did so far is in the turn, a row per call, between
    // its words; no activity line at the foot.
    const card = await screen.findByTestId("approval-card");
    const live = screen.getByTestId("live-turn");
    const before = within(live).getAllByTestId("tool-row");
    expect(before).toHaveLength(1);
    expect(before[0]).toHaveTextContent("Reading package.json");
    expect(before[0]).toHaveAttribute("data-state", "done");
    expect(within(live).queryByTestId("activity")).toBeNull();
    expect(within(live).queryByTestId("work-line")).toBeNull();
    // No line to see, but a screen reader is told the run stopped for the owner.
    const status = within(live).getByRole("status");
    expect(status).toHaveTextContent("Needs your OK");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status).toHaveClass("chat-sr");
    // The row sits between the two things the agent said, in order.
    const order = [...live.querySelectorAll('[data-testid="reply"], [data-testid="tool-row"]')];
    expect(order.map((el) => el.getAttribute("data-testid"))).toEqual(["reply", "tool-row", "reply"]);
    expect(await stopButton()).toBeInTheDocument();

    await u.click(within(card).getByRole("button", { name: "Allow" }));
    // Run over: the rows stay, closed, one line each; the foot is the receipt.
    await idle();
    expect(await stopButton()).toBeNull();
    const done = lastTurn();
    expect(done).toHaveTextContent(/finished cleanly/);
    const rows = within(done).getAllByTestId("tool-row");
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(within(row).getByRole("button")).toHaveAttribute("aria-expanded", "false");
    expect(within(done).getByTestId("work-line")).toHaveTextContent(/^Worked \S+/);
    expect(within(done).getByTestId("work-line")).not.toHaveTextContent(/steps?/);
    expect(within(done).getByTestId("approval-card")).toHaveTextContent("You said yes");
    unmount();

    mountApp(copywriter);
    await waitFor(() => expect(screen.getAllByTestId("turn").length).toBeGreaterThan(1));
    const again = lastTurn();
    expect(again).toHaveTextContent(/finished cleanly/);
    // the turn's face: 40 px, so the blob's body reads at about 32 px
    expect(again.querySelector<HTMLElement>(".turn__face .polvo-agent-avatar")?.style.width).toBe("40px");
    const steps = within(again).getAllByTestId("tool-row");
    expect(steps).toHaveLength(2);
    // A row opens to what it really did; the tool's own name is only there.
    expect(again).not.toHaveTextContent("read_file");
    await u.click(within(steps[0]!).getByRole("button"));
    expect(within(steps[0]!).getByTestId("tool-facts")).toHaveTextContent("read_file");
    // The receipt opens what the run took.
    await u.click(within(again).getByTestId("work-line"));
    expect(within(again).getByTestId("work-details")).toHaveTextContent(/^Took /);
  });

  it("the top bar says what the agent is doing; dividers explain themselves", async () => {
    const u = user();
    renderApp(`/chat/${threadOf(AGENT.polLesson)}`, { ...polvera, resume: false });
    await screen.findByRole("heading", { level: 1, name: "Lesson Writer" });
    // No header of its own on a wide screen: the status is in the top bar.
    expect(main().querySelector(".polvo-screen__bar")).toBeNull();
    await waitFor(() =>
      expect(bar().getByTestId("thread-status")).toHaveTextContent("Needs your OK"),
    );
    // Where it works is said once, in the line under the message box, not in the bar.
    expect(bar().queryByRole("button", { name: /Works in/ })).toBeNull();
    expect(await screen.findByTestId("status-line")).toBeInTheDocument();
    expect(await screen.findByTestId("approval-card")).toHaveTextContent(/Needs your OK:/);

    // Two conversations in one scroll, with a quiet line between them that explains itself.
    const divider = within(screen.getByTestId("divider")).getByRole("button");
    expect(divider).toHaveTextContent("New conversation");
    expect(divider).toHaveAttribute("aria-expanded", "false");
    await u.click(divider);
    expect(screen.getByTestId("divider")).toHaveTextContent(
      /does not remember what is above this line/,
    );
    // What it thinks with is said once, on the line under the box, in the owner's words.
    expect(screen.getByTestId("status-setup")).toHaveTextContent(/^Claude /);
    expect(screen.queryByTestId("pick-line")).toBeNull();
  });

  // `/new` is gone (orchestration): another conversation is another chat, from New chat.
  it("/new typed in the box sends nothing and points to New chat, which opens a fresh chat", async () => {
    const u = user();
    const { router } = renderApp(copywriter, cobu);
    const input = await box();
    const dividers = screen.queryAllByTestId("divider").length;
    const messages = screen.getAllByTestId("message").length;
    await u.type(input, "/new{Enter}");
    // The box says what replaced it: shortly in its placeholder, so it fits on a phone, and the
    // whole sentence aloud for a screen reader.
    const hint = "Use New chat to start another conversation. /clear resets this one.";
    await waitFor(() => expect(input).toHaveAttribute("placeholder", "New chat, or /clear to reset."));
    expect(screen.getByTestId("composer-status")).toHaveTextContent(hint);
    expect(input).toHaveValue("");
    expect(screen.getAllByTestId("message")).toHaveLength(messages);
    expect(screen.queryAllByTestId("divider")).toHaveLength(dividers);
    // `/new` is not offered as a command any more.
    await u.type(input, "/");
    const names = within((await composer()).getByRole("listbox"))
      .getAllByRole("option")
      .map((o) => o.querySelector(".slash__name")?.textContent);
    expect(names).not.toContain("/new");
    await u.clear(input);

    // New chat (in the chat's "…") makes another chat with the same agent; the main chat stays.
    await u.click(bar().getByRole("button", { name: "Chat options" }));
    await u.click(await screen.findByRole("menuitem", { name: "New chat" }));
    await waitFor(() => expect(router.state.location.pathname).not.toBe(copywriter));
    expect(router.state.location.pathname).toMatch(/^\/chat\//);
    expect(await screen.findByText("Say hello to Copywriter")).toBeInTheDocument();
    expect(screen.queryAllByTestId("message")).toHaveLength(0);
  });

  it("deletes a chat after asking, then opens the agent's main chat; the main chat offers no delete", async () => {
    const u = user();
    const { router } = renderApp(`/chat/${CHAT.zineGlossary}`, polvera);
    await box();
    expect(within(main()).getByText("Do we need a glossary page?")).toBeInTheDocument();
    await u.click(await bar().findByRole("button", { name: "Chat options" }, { timeout: 5000 }));
    await u.click(await screen.findByRole("menuitem", { name: "Delete chat…" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Delete this chat?");
    expect(dialog).toHaveTextContent(
      "Its messages and run history are removed. This cannot be undone.",
    );
    await u.click(within(dialog).getByRole("button", { name: "Delete chat" }));
    const zine = `/chat/${threadOf(AGENT.polZine)}`;
    await waitFor(() => expect(router.state.location.pathname).toBe(zine));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // The main chat's own menu. The router moves before the screen does, and the deleted chat is
    // Zine Editor's too (same composer), so wait for the main chat's own messages: on a busy
    // machine a click any sooner opens the menu of the screen that is about to go.
    await within(main()).findAllByText(
      "What did we decide about footnotes?",
      {},
      { timeout: 5000 },
    );
    expect(within(main()).queryByText("Do we need a glossary page?")).toBeNull();
    expect(await box()).toHaveAttribute("placeholder", "Message Zine Editor");
    await u.click(await bar().findByRole("button", { name: "Chat options" }, { timeout: 5000 }));
    await screen.findByRole("menuitem", { name: "New chat" }, { timeout: 5000 });
    expect(screen.queryByRole("menuitem", { name: "Delete chat…" })).toBeNull();
  });

  it("clearing asks first and says what happens, then leaves a marker where the messages were", async () => {
    const u = user();
    renderApp(copywriter, cobu);
    await box();
    await u.click(bar().getByRole("button", { name: "Chat options" }));
    await u.click(await screen.findByRole("menuitem", { name: "Clear this chat…" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Clear this chat with Copywriter?");
    expect(dialog).toHaveTextContent(/messages in this chat are hidden/);
    expect(dialog).toHaveTextContent(/What it made \(files, pages\) stays/);
    await u.click(within(dialog).getByRole("button", { name: "Clear this chat" }));
    expect(await screen.findByText("Say hello to Copywriter")).toBeInTheDocument();
    expect(screen.queryAllByTestId("message")).toHaveLength(0);
    const marker = within(screen.getByTestId("divider")).getByRole("button");
    expect(marker).toHaveTextContent("Earlier messages hidden");
    await u.click(marker);
    expect(screen.getByTestId("divider")).toHaveTextContent(/You cleared this chat/);
  });

  it("a cleared chat starts again from the top, in a fresh scroll, with no old place kept", async () => {
    const u = user();
    renderApp(copywriter, cobu);
    await box();
    const threadId = threadOf(AGENT.cobuCopy);
    expect(screen.getAllByTestId("message").length).toBeGreaterThan(0);
    const thread = () => main().querySelector<HTMLElement>(".thread-body")!;
    expect(thread()).not.toHaveClass("thread-body--empty");

    // The owner scrolled well up: "Jump to latest" shows, and the place is kept for a switch.
    const scroller = main().querySelector<HTMLElement>(".polvo-screen__body")!;
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 5000 });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 600 });
    scroller.scrollTop = 1000;
    fireEvent.scroll(scroller);
    expect(await screen.findByRole("button", { name: "Jump to latest" })).toBeInTheDocument();
    rememberScroll(threadId, { fromBottom: 3400, lastId: "kept" });

    await u.click(bar().getByRole("button", { name: "Chat options" }));
    await u.click(await screen.findByRole("menuitem", { name: "Clear this chat…" }));
    await u.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Clear this chat" }));
    expect(await screen.findByText("Chat cleared")).toBeInTheDocument();

    // The earlier messages are gone from the page, not just out of view.
    expect(screen.queryAllByTestId("message")).toHaveLength(0);
    // A new scroll: the old one (and whatever a phone's browser remembered of its size) is gone.
    const fresh = main().querySelector<HTMLElement>(".polvo-screen__body")!;
    expect(fresh).not.toBe(scroller);
    expect(scroller.isConnected).toBe(false);
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
    expect(recallScroll(threadId, "kept")).toBeNull();
    // The marker first, at the top, then the hello under it.
    const marker = screen.getByText("Earlier messages hidden");
    const hello = main().querySelector(".thread-hello")!;
    expect(marker.compareDocumentPosition(hello) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(thread()).toHaveClass("thread-body--empty");

    // The first new message: the chat is as tall as what it holds again.
    await say(u, "Fresh start");
    await waitFor(() => expect(screen.queryAllByTestId("message").length).toBeGreaterThan(0));
    expect(main().querySelector(".thread-hello")).toBeNull();
    expect(thread()).not.toHaveClass("thread-body--empty");
  });

  it("a chat opened with ?prs=open shows the Changes sheet once: closed, a /clear keeps it shut", async () => {
    const u = user();
    const { router } = renderApp(`${copywriter}?prs=open`, cobu);
    // Pointed at its pull requests: the sheet is open, and the address no longer says so.
    expect(await screen.findByRole("dialog", { name: "Changes" })).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.search).not.toContain("prs"));
    expect(router.state.location.pathname).toBe(copywriter);

    await u.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Changes" })).toBeNull());

    await u.click(bar().getByRole("button", { name: "Chat options" }));
    await u.click(await screen.findByRole("menuitem", { name: "Clear this chat…" }));
    await u.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Clear this chat" }));
    expect(await screen.findByText("Chat cleared")).toBeInTheDocument();
    // The cleared chat is a fresh frame; it must not open the sheet the owner already closed.
    expect(await screen.findByText("Say hello to Copywriter")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Changes" })).toBeNull();
  });

  it("an endless thread opens at the newest page and reads earlier ones on demand", async () => {
    const u = user();
    renderApp(`/chat/${threadOf(AGENT.polZine)}`, polvera);
    await box();
    const count = () => screen.getAllByTestId("message").length;
    const first = count();
    expect(first).toBeGreaterThan(10);
    expect(first).toBeLessThanOrEqual(40);
    const newest = screen.getAllByTestId("message").at(-1)!.textContent;

    const older = within(main()).getByRole("button", { name: "Show earlier messages" });
    await u.click(older);
    await waitFor(() => expect(count()).toBeGreaterThan(first));
    // Earlier messages went above; the newest one is still the last.
    expect(screen.getAllByTestId("message").at(-1)!.textContent).toBe(newest);
    // Days are named, and conversations that ended are marked along the way.
    expect(main().querySelector(".chat-day")).toHaveTextContent(/\w/);
    expect(screen.getAllByTestId("divider").length).toBeGreaterThan(0);
  });

  it("a thread nobody wrote in yet offers a few first messages from the agent's job", async () => {
    const u = user();
    renderApp(`/chat/${threadOf(AGENT.mavuReviewer)}`, { spaceId: SPACE.mavu });
    expect(await screen.findByText("Say hello to Code Reviewer")).toBeInTheDocument();
    const starters = within(screen.getByRole("list", { name: "Ways to start" })).getAllByRole(
      "button",
    );
    expect(starters.length).toBeGreaterThanOrEqual(2);
    expect(starters.length).toBeLessThanOrEqual(3);
    const input = await box();
    await u.click(starters[0]!);
    // It lands in the box, ready to send or change; nothing is sent for you.
    await waitFor(() => expect(input).toHaveValue(starters[0]!.textContent));
    expect(screen.queryAllByTestId("message")).toHaveLength(0);
    await u.click(await sendButton());
    await waitFor(() => expect(screen.queryAllByTestId("message")).toHaveLength(1));
    expect(screen.queryByText("Say hello to Code Reviewer")).toBeNull();
  });

  it("what you were typing stays with its thread", async () => {
    const u = user();
    const { unmount } = renderApp(copywriter, cobu);
    await u.type(await box(), "half a thought");
    unmount();

    const { router } = mountApp(`/chat/${threadOf(AGENT.cobuShop)}`);
    expect(await box()).toHaveValue("");
    await router.navigate(copywriter);
    await waitFor(async () => expect(await box()).toHaveValue("half a thought"));
    // Sending it uses it up.
    await u.click(await sendButton());
    await waitFor(async () => expect(await box()).toHaveValue(""));
    expect(localStorage.getItem(`polvo.draft.${threadOf(AGENT.cobuCopy)}`)).toBeNull();
  });

  it("while the agent works, what you send waits its turn and can be taken back", async () => {
    const u = user();
    renderApp(`/chat/${threadOf(AGENT.polResearch)}`, { ...polvera, resume: false });
    const input = await box();
    await waitFor(async () => expect(await stopButton()).toBeInTheDocument());
    expect(input).toHaveAttribute(
      "placeholder",
      expect.stringMatching(/is working\. What you send now waits its turn\./),
    );
    expect(screen.getByTestId("composer")).not.toHaveTextContent(
      /What you send now waits its turn/,
    );

    await u.type(input, "And the dates{Enter}");
    await waitFor(() =>
      expect(screen.getAllByTestId("message").at(-1)).toHaveTextContent("And the dates"),
    );
    const bubble = screen.getAllByTestId("message").at(-1)!;
    expect(bubble).toHaveTextContent("Waiting its turn");
    // Still working on the first thing: the queued message started nothing.
    expect(screen.getAllByTestId("live-turn")).toHaveLength(1);

    await u.click(within(bubble).getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(screen.getAllByTestId("message").at(-1)).not.toHaveTextContent("And the dates"),
    );

    // A message was just sent, and for a moment after that the button does not stop (a double
    // press on Send must not). Let that moment pass.
    await new Promise((done) => setTimeout(done, STOP_GUARD_MS));
    await u.click((await stopButton())!);
    await idle();
    expect(lastTurn()).toHaveTextContent(/Stopped after|You stopped this/);
  });

  it("the box says one thing at a time: what replaced /new first, then that the agent works", async () => {
    const u = user();
    const waits = "Researcher is working. What you send now waits its turn.";
    const hint = "Use New chat to start another conversation. /clear resets this one.";
    renderApp(`/chat/${threadOf(AGENT.polResearch)}`, { ...polvera, resume: false });
    const input = await box();
    await waitFor(async () => expect(await stopButton()).toBeInTheDocument());
    expect(input).toHaveAttribute("placeholder", waits);
    // That the agent works is not read out: only the placeholder says it.
    expect(screen.getByTestId("composer-status")).toBeEmptyDOMElement();

    // The retired `/new` takes the placeholder: the box does not also say a message would wait.
    await u.type(input, "/new{Enter}");
    await waitFor(() => expect(input).toHaveAttribute("placeholder", "New chat, or /clear to reset."));
    expect(screen.getByTestId("composer-status")).toHaveTextContent(hint);
    expect(await stopButton()).toBeInTheDocument();
    // No status is a line under the box any more.
    expect(document.querySelector(".composer__hint")).toBeNull();

    // Typing ends that; with the run still going, the working placeholder comes back.
    await u.type(input, "a");
    await u.clear(input);
    expect(await stopButton()).toBeInTheDocument();
    expect(input).toHaveAttribute("placeholder", waits);
    expect(screen.getByTestId("composer-status")).toBeEmptyDOMElement();

    // Nothing was sent, so Stop is not held back: it stops at once.
    await u.click((await stopButton())!);
    await idle();
  });

  it("a routine's thread shows its runs and offers Run now instead of a message box", async () => {
    const u = user();
    const { router } = renderApp(`/chat/${routineThread(AUTOMATION.digest)}`, polvera);
    const runs = await screen.findAllByTestId("routine-run");
    expect(runs).toHaveLength(4);
    expect(within(main()).getByRole("heading", { level: 1 })).toHaveTextContent(
      "Morning research digest",
    );
    expect(screen.queryByTestId("composer")).toBeNull();
    // Each card: how it went, what came of it, how long it took, and the way in.
    expect(runs.some((r) => /Couldn't finish/.test(r.textContent))).toBe(true);
    const done = runs.find((r) => /5 kept, 13 dropped/.test(r.textContent))!;
    expect(done).toHaveTextContent("Done");
    expect(done).toHaveTextContent(/took /);
    expect(within(done).getByRole("link", { name: /See what it did/ })).toHaveAttribute(
      "href",
      expect.stringMatching(new RegExp(`^/automations/${AUTOMATION.digest}/runs/`)),
    );

    await u.click(within(main()).getByRole("button", { name: "Run now" }));
    await waitFor(() => expect(screen.getAllByTestId("routine-run")).toHaveLength(5));
    await u.click(within(main()).getByRole("button", { name: "Open the automation" }));
    expect(router.state.location.pathname).toBe(`/automations/${AUTOMATION.digest}`);
  });

  it("a handed-off task opens as read-only work, with the way back", async () => {
    const u = user();
    const { router } = renderApp(`/chat/${threadOf(AGENT.polLesson)}`, polvera);
    const row = await screen.findByTestId("handoff-card");
    expect(row).toHaveTextContent("Researcher");
    const toggle = within(row).getAllByRole("button")[0]!;
    expect(toggle).toHaveAccessibleName(/^Researcher, Done: /);
    await u.click(toggle);
    await u.click(within(row).getByRole("link", { name: "Open" }));
    expect(router.state.location.pathname).toMatch(/\/work\//);
    await waitFor(() => expect(screen.getAllByTestId("turn").length).toBeGreaterThan(0));
    expect(screenBar().getByRole("heading", { level: 1 })).toHaveTextContent("Researcher");
    expect(screen.queryByTestId("composer")).toBeNull();
    // The task is shown as coming from the agent that asked; nothing here can be answered.
    expect(screen.getAllByTestId("message")[0]).toHaveTextContent("Lesson Writer asked");
    expect(main().textContent).not.toMatch(/Allow/);
    await u.click(within(main()).getByRole("button", { name: "Back to Lesson Writer" }));
    expect(router.state.location.pathname).toBe(`/chat/${threadOf(AGENT.polLesson)}`);
  });

  it("a paused agent says so above the box, and resumes from there", async () => {
    const u = user();
    const { server } = renderApp(`/chat/${threadOf(AGENT.mavuRelease)}`, { spaceId: SPACE.mavu });
    const note = await screen.findByTestId("thread-paused");
    expect(note).toHaveTextContent("Release Manager is paused");
    expect(note).toHaveTextContent("It takes no new work until you resume it.");
    // The box is still there: what was typed is not lost.
    expect(await box()).toBeInTheDocument();
    await u.click(within(note).getByRole("button", { name: "Resume" }));
    await waitFor(() => expect(screen.queryByTestId("thread-paused")).toBeNull());
    expect(await screen.findByText("Release Manager is back at work.")).toBeInTheDocument();
    const res = await server.fetch("/api/agent-status", { headers: { "x-space-id": SPACE.mavu } });
    const { items } = (await res.json()) as { items: { agentId: string; paused: boolean }[] };
    expect(items.find((s) => s.agentId === AGENT.mavuRelease)?.paused).toBe(false);
  });

  it("reading the end of a thread keeps it read: a reply seen as it lands is not counted", async () => {
    const u = user();
    const { server } = renderApp(copywriter, cobu);
    await say(u, "Write a tagline for the mugs");
    await idle();
    await waitFor(async () => {
      const res = await server.fetch("/api/threads", { headers: { "x-space-id": SPACE.cobu } });
      const { items } = (await res.json()) as { items: { id: string; unreadCount: number }[] };
      expect(items.find((t) => t.id === threadOf(AGENT.cobuCopy))?.unreadCount).toBe(0);
    });
  });
});
