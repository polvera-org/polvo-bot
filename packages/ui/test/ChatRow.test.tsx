import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ChatList, ChatRow } from "../src/index.js";

const avatar = <span data-testid="avatar" />;

describe("ChatRow", () => {
  it("is one link named by the conversation, with last line, time and unread", () => {
    render(
      <ChatList aria-label="Agents">
        <ChatRow
          avatar={avatar}
          name="Zine Editor"
          previewPrefix="You: "
          preview="Tighten the intro."
          time="Tue"
          unread={2}
          href="/chat/1"
        />
      </ChatList>,
    );
    const row = screen.getByRole("listitem");
    const link = within(row).getByRole("link", { name: "Zine Editor" });
    expect(link).toHaveAttribute("href", "/chat/1");
    expect(link).not.toHaveAttribute("aria-current");
    expect(row).toHaveClass("polvo-chat-row--unseen");
    expect(within(row).getByText("You:")).toHaveClass("polvo-chat-row__prefix");
    expect(within(row).getByText("Tue")).toHaveClass("polvo-chat-row__time");
    expect(row.querySelector(".polvo-count-badge")).toHaveTextContent("2");
    expect(within(row).getAllByRole("link")).toHaveLength(1);
  });

  it("selected marks the open conversation; no unread, no badge", () => {
    render(
      <ChatList aria-label="Agents">
        <ChatRow avatar={avatar} name="Researcher" preview="Done." selected href="/chat/2" />
      </ChatList>,
    );
    const row = screen.getByRole("listitem");
    expect(row).toHaveClass("polvo-chat-row--selected");
    expect(row).not.toHaveClass("polvo-chat-row--unseen");
    expect(screen.getByRole("link")).toHaveAttribute("aria-current", "page");
    expect(row.querySelector(".polvo-count-badge")).toBeNull();
  });

  it("working: dots and an accent line; waiting: a warning dot instead of the count", () => {
    render(
      <ChatList aria-label="Agents">
        <ChatRow
          avatar={avatar}
          name="Researcher"
          typing
          tone="accent"
          preview="Working…"
          href="/a"
          actionLabel="Researcher, working"
        />
        <ChatRow
          avatar={avatar}
          name="Lesson Writer"
          tone="warning"
          attention
          unread={3}
          preview="Needs your OK"
          href="/b"
        />
      </ChatList>,
    );
    const [working, waiting] = screen.getAllByRole("listitem") as [HTMLElement, HTMLElement];
    expect(working).toHaveClass("polvo-chat-row--accent");
    expect(working.querySelector(".polvo-typing")).not.toBeNull();
    expect(within(working).getByRole("link", { name: "Researcher, working" })).toBeInTheDocument();
    expect(waiting).toHaveClass("polvo-chat-row--warning", "polvo-chat-row--unseen");
    const badge = waiting.querySelector(".polvo-count-badge")!;
    expect(badge).toHaveClass("polvo-count-badge--dot", "polvo-count-badge--warning");
    expect(badge).toHaveTextContent("");
  });

  it("without href it is a button", async () => {
    const onClick = vi.fn();
    render(
      <ChatList aria-label="Pick">
        <ChatRow avatar={avatar} name="Builder" onClick={onClick} />
      </ChatList>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Builder" }));
    expect(onClick).toHaveBeenCalledOnce();
  });
});

describe("ChatList", () => {
  it("names itself by its title", () => {
    render(
      <ChatList title="Routines">
        <ChatRow avatar={avatar} name="Morning digest" href="/r" />
      </ChatList>,
    );
    const region = screen.getByRole("region", { name: "Routines" });
    expect(within(region).getByRole("list")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Routines" })).toBeInTheDocument();
  });
});
