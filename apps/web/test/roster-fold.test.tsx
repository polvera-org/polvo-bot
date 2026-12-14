// The chats dropdown under each sidebar agent: open by default for the agent on show, a saved
// choice wins, the main chat is first, and "See all chats" appears only with other chats.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { AGENT, SPACE, threadOf } from "../src/mock/fixtures/ids";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { mountApp, startMockServer } from "./helpers";

const roster = () => screen.findByRole("complementary", { name: "Chats" }, { timeout: 3000 });
const agentBody = async (name: RegExp) =>
  (await within(await roster()).findByRole("link", { name }, { timeout: 3000 })).closest<HTMLElement>(
    "[data-testid=roster-agent]",
  )!;
const caret = (body: HTMLElement) => within(body).getByRole("button", { name: /(show|hide) chats$/ });

function start(openPrefs?: { agentId: string; open: boolean }[]) {
  const server = startMockServer({ resume: false });
  setActiveSpaceId(SPACE.polvera);
  return {
    server,
    seed: async () => {
      if (!openPrefs) return;
      await server.fetch("/api/me/nav-prefs", {
        method: "PUT",
        headers: { "content-type": "application/json", "x-space-id": SPACE.polvera },
        body: JSON.stringify({ agentOpen: openPrefs }),
      });
    },
  };
}

describe("the per-agent chats dropdown", () => {
  it("is open for the agent whose chat is on show and closed for the others", async () => {
    start();
    mountApp(`/chat/${threadOf(AGENT.polLesson)}`);
    const lesson = await agentBody(/^Lesson/);
    await waitFor(() => expect(caret(lesson)).toHaveAttribute("aria-expanded", "true"));
    const other = await agentBody(/^Research/);
    expect(caret(other)).toHaveAttribute("aria-expanded", "false");
    expect(within(other).queryByTestId("fold-chat")).toBeNull();
  });

  it("lists the main chat first, then the other chats, then See all chats", async () => {
    start();
    const { router } = mountApp(`/chat/${threadOf(AGENT.polLesson)}`);
    const lesson = await agentBody(/^Lesson/);
    const rows = await within(lesson).findAllByTestId("fold-chat");
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.length).toBeLessThanOrEqual(6);
    expect(within(rows[0]!).getByRole("link")).toHaveAccessibleName(/^Main chat/);
    const all = within(lesson).getByRole("button", { name: "See all chats" });
    await userEvent.setup().click(all);
    expect(router.state.location.pathname).toBe(`/chats/${AGENT.polLesson}`);
  });

  it("chat rows are one line: title and a short age, no preview", async () => {
    start();
    mountApp(`/chat/${threadOf(AGENT.polLesson)}`);
    const lesson = await agentBody(/^Lesson/);
    const rows = await within(lesson).findAllByTestId("fold-chat");
    for (const row of rows) {
      expect(row).toHaveClass("polvo-chat-row--compact");
      expect(row.querySelector(".polvo-chat-row__preview")).toBeNull();
      // title, then one short age on the same line ("Now", "5m", "2h", "3d", or a date)
      const name = row.querySelector(".polvo-chat-row__name")!;
      const time = row.querySelector(".polvo-chat-row__time")!;
      expect(time.textContent).toMatch(/^.{1,12}$/);
      expect(name.nextElementSibling).toBe(time);
      // an icon, not a dot
      expect(row.querySelector(".roster-chat__dot")).toBeNull();
      expect(row.querySelector("svg.roster-chat__mark")).not.toBeNull();
    }
    // home for the main chat, the chat icon for the others; See all chats keeps its list icon
    const icon = (r: Element) => r.querySelector("svg.roster-chat__mark")!.innerHTML;
    expect(icon(rows[0]!)).not.toBe(icon(rows[1]!));
    if (rows.length > 2) expect(icon(rows[1]!)).toBe(icon(rows[2]!));
    const all = within(lesson).getByRole("button", { name: "See all chats" });
    expect(all.querySelector("svg")).not.toBeNull();
    // the connector tree: every child, "See all chats" last, is an item of one list
    const items = within(lesson).getAllByRole("listitem").filter((li) => li.parentElement?.classList.contains("roster-agent__chats"));
    expect(items.at(-1)).toContain(all);
    {
    }
  });

  it("the agent row's second line is its chat count, with no preview or time", async () => {
    const { seed } = start(Object.values(AGENT).map((agentId) => ({ agentId, open: true })));
    await seed();
    mountApp("/");
    const zine = await agentBody(/^Zine Editor/);
    const row = within(zine).getAllByRole("listitem")[0]!;
    await waitFor(() => expect(row.querySelector(".polvo-chat-row__preview")).toHaveTextContent(/^\d+ chats?$/));
    expect(row.querySelector(".polvo-chat-row__time")).toBeNull();
    const total = (await within(zine).findAllByTestId("fold-chat")).length;
    expect(total).toBe(6);
    expect(row.querySelector(".polvo-chat-row__preview")).toHaveTextContent("8 chats");
  });

  it("a saved closed state wins over the default, and the caret saves the toggle", async () => {
    const user = userEvent.setup();
    const { seed } = start([{ agentId: AGENT.polLesson, open: false }]);
    await seed();
    const first = mountApp(`/chat/${threadOf(AGENT.polLesson)}`);
    const lesson = await agentBody(/^Lesson/);
    await waitFor(() => expect(caret(lesson)).toHaveAttribute("aria-expanded", "false"));
    expect(within(lesson).queryByTestId("fold-chat")).toBeNull();
    await user.click(caret(lesson));
    await waitFor(() => expect(caret(lesson)).toHaveAttribute("aria-expanded", "true"));
    expect(caret(lesson)).toHaveAccessibleName(/Lesson.*: hide chats$/);
    // a reload reads the saved choice: still open although another agent could be the active one
    first.unmount();
    mountApp("/");
    const again = await agentBody(/^Lesson/);
    await waitFor(() => expect(caret(again)).toHaveAttribute("aria-expanded", "true"));
  });

  it("shows the link only when the agent has other chats", async () => {
    const { seed } = start(Object.values(AGENT).map((agentId) => ({ agentId, open: true })));
    await seed();
    mountApp("/");
    const bodies = await waitFor(async () => {
      const list = within(await roster()).getAllByTestId("roster-agent");
      expect(list.length).toBeGreaterThan(2);
      return list;
    });
    for (const body of bodies.filter((b) => within(b).queryByRole("button", { name: /(show|hide) chats$/ }))) {
      await waitFor(() => expect(within(body).queryAllByTestId("fold-chat").length).toBeGreaterThan(0));
      const others = within(body).queryAllByTestId("fold-chat").length - 1;
      const link = within(body).queryByRole("button", { name: "See all chats" });
      expect(link !== null).toBe(others > 0);
    }
  });

  it("the demo shows every state: seven other chats, none, and a main chat that is not the newest", async () => {
    const { seed } = start(Object.values(AGENT).map((agentId) => ({ agentId, open: true })));
    await seed();
    mountApp("/");
    const zine = await agentBody(/^Zine Editor/);
    await waitFor(() => expect(within(zine).queryAllByTestId("fold-chat")).toHaveLength(6));
    expect(within(zine).getByRole("button", { name: "See all chats" })).toBeInTheDocument();
    // a chat newer than the main one sits below it: the main chat is first anyway
    expect(within(within(zine).getAllByTestId("fold-chat")[0]!).getByRole("link")).toHaveAccessibleName(
      /^Main chat/,
    );
    const researcher = await agentBody(/^Researcher/);
    await waitFor(() => expect(within(researcher).queryAllByTestId("fold-chat")).toHaveLength(1));
    expect(within(researcher).queryByRole("button", { name: "See all chats" })).toBeNull();
  });
});
