import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { AGENT, AUTOMATION, routineThread, SPACE, threadOf } from "../src/mock/fixtures/ids";
import { mountApp, renderApp } from "./helpers";

const polvera = { spaceId: SPACE.polvera };
const roster = () => screen.findByRole("complementary", { name: "Chats" }, { timeout: 3000 });

/**
 * Chat end to end on the mock: open an agent's thread from the chat list, send, watch the
 * streamed reply with tool steps and an approval, then "reload" (fresh query cache, same mock
 * data) and see the same scroll replayed.
 */
describe("a thread on the mock", () => {
  it("opens from the list, sends, streams, approves, and replays after reload", async () => {
    const user = userEvent.setup();
    const { router, unmount } = renderApp("/", polvera);

    await user.click(await within(await roster()).findByRole("link", { name: /^Zine Editor/ }));
    expect(router.state.location.pathname).toBe(`/chat/${threadOf(AGENT.polZine)}`);
    const box = await screen.findByRole("textbox", { name: "Message" }, { timeout: 3000 });
    await waitFor(() => expect(box).toBeEnabled());
    expect(box).toHaveAttribute("placeholder", "Message Zine Editor");
    // Opening the thread read it: the row no longer counts anything new.
    const list = await roster();
    await waitFor(() =>
      expect(within(list).getByRole("link", { name: "Zine Editor" })).toBeInTheDocument(),
    );

    await user.type(box, "Install the dependencies and run the test suite");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(
      await screen.findByText("Install the dependencies and run the test suite"),
    ).toBeInTheDocument();

    const card = await screen.findByTestId("approval-card", {}, { timeout: 5000 });
    expect(screen.getAllByTestId("tool-line").length).toBeGreaterThan(0);
    await user.click(within(card).getByRole("button", { name: "Approve" }));

    await screen.findAllByText(/finished cleanly/, {}, { timeout: 5000 });
    // Run over: the live turn folds into history.
    await waitFor(() => expect(screen.queryByTestId("live-run")).toBeNull(), { timeout: 5000 });
    const path = router.state.location.pathname;
    unmount();

    mountApp(path);
    expect(
      (await screen.findAllByText(/finished cleanly/, {}, { timeout: 3000 })).length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByTestId("tool-line").length).toBeGreaterThanOrEqual(2);
  });

  it("the header shows what the agent is doing; the scroll keeps earlier conversations", async () => {
    renderApp(`/chat/${threadOf(AGENT.polLesson)}`, { ...polvera, resume: false });
    await screen.findByRole("heading", { level: 1, name: "Lesson Writer" });
    const main = screen.getByRole("main");
    expect(await within(main).findByText("Needs your OK")).toHaveClass("polvo-screen__subtitle");
    // Two segments in one scroll, with a quiet line between them.
    expect(await within(main).findByRole("separator")).toHaveTextContent("New conversation");
    expect(await within(main).findByTestId("approval-card")).toBeInTheDocument();
  });

  it("/new typed in the box starts a new conversation without sending a message", async () => {
    const user = userEvent.setup();
    renderApp(`/chat/${threadOf(AGENT.polZine)}`, polvera);
    const box = await screen.findByRole("textbox", { name: "Message" }, { timeout: 3000 });
    await waitFor(() => expect(box).toBeEnabled());
    const before = screen.queryAllByRole("separator").length;
    await user.type(box, "/new{Enter}");
    await waitFor(() => expect(screen.getAllByRole("separator").length).toBe(before + 1));
    expect(screen.queryByText("/new")).toBeNull();
    await waitFor(() => expect(box).toHaveValue(""));
  });

  it("Clear history asks first, then empties the scroll", async () => {
    const user = userEvent.setup();
    renderApp(`/chat/${threadOf(AGENT.polZine)}`, polvera);
    await screen.findByRole("textbox", { name: "Message" }, { timeout: 3000 });
    await user.click(screen.getByRole("button", { name: "Chat options" }));
    await user.click(await screen.findByRole("menuitem", { name: "Clear history" }));
    const dialog = await screen.findByRole("dialog", {
      name: /Clear your history with Zine Editor/,
    });
    await user.click(within(dialog).getByRole("button", { name: "Clear history" }));
    expect(await screen.findByText("Say hello to Zine Editor")).toBeInTheDocument();
  });

  it("a routine's thread shows its runs and offers Run now instead of a message box", async () => {
    const user = userEvent.setup();
    const { router } = renderApp(`/chat/${routineThread(AUTOMATION.digest)}`, polvera);
    await screen.findByRole("heading", { level: 1, name: "Morning research digest" });
    const runs = await screen.findAllByTestId("routine-run", {}, { timeout: 3000 });
    expect(runs.length).toBeGreaterThan(0);
    expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
    expect(screen.getByRole("button", { name: "Run now" })).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Morning research digest: open the automation" }),
    );
    expect(router.state.location.pathname).toBe(`/automations/${AUTOMATION.digest}`);
  });

  it("a handed-off task opens as read-only work, with Back to the thread", async () => {
    const user = userEvent.setup();
    const { router } = renderApp(`/chat/${threadOf(AGENT.polLesson)}`, polvera);
    const link = await screen.findByRole("link", { name: /See .*'s work/ }, { timeout: 3000 });
    await user.click(link);
    expect(router.state.location.pathname).toMatch(/\/work\//);
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(router.state.location.pathname).toBe(`/chat/${threadOf(AGENT.polLesson)}`);
  });
});
