import { ToastProvider } from "@polvo/ui";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { Composer } from "../src/routes/chat/Composer";
import { user } from "./chat-helpers";

const SKILLS = [
  { name: "review-pr", description: "Review a pull request line by line" },
  { name: "plan-week", description: "Plan the week from the calendar" },
];

function setup(threadId: string) {
  const send = vi.fn(() => Promise.resolve());
  const onCommand = vi.fn();
  render(
    <ToastProvider>
      <Composer
        threadId={threadId}
        agentName="Ada"
        running={false}
        commands={{
          running: false,
          hasChanges: false,
          hasKept: false,
          canOpenPr: false,
          hasConversation: true,
          hasHistory: true,
        }}
        skills={SKILLS}
        onSend={send}
        onCommand={onCommand}
        onStop={vi.fn()}
        upload={() => Promise.reject(new Error("not in this test"))}
        onUploadError={vi.fn()}
        voice={{ status: null, transcribe: () => Promise.resolve(""), openSettings: vi.fn() }}
      />
    </ToastProvider>,
  );
  const input = screen.getByRole("textbox", { name: "Message" });
  const names = () =>
    screen.queryAllByRole("option").map((o) => o.querySelector(".slash__name")?.textContent);
  return { send, onCommand, input, names };
}

describe("the agent's skills after / in the box", () => {
  it("lists them under the app's commands, with what each does, and filters as you type", async () => {
    const u = user();
    const { input, names } = setup("thread-skills-list");
    await u.type(input, "/");
    expect(names().slice(-2)).toEqual(["/review-pr", "/plan-week"]);
    expect(screen.getByText("Ada's skills")).toBeInTheDocument();
    expect(screen.getByText("Review a pull request line by line")).toBeInTheDocument();
    await u.type(input, "rev");
    expect(names()).toEqual(["/review-pr"]);
    await u.type(input, "x");
    expect(names()).toEqual([]);
  });

  it("tells a screen reader the skills are the agent's: a group named by its heading", async () => {
    const u = user();
    const { input } = setup("thread-skills-group");
    await u.type(input, "/");
    const group = screen.getByRole("group", { name: "Ada's skills" });
    const inGroup = within(group)
      .getAllByRole("option")
      .map((o) => o.querySelector(".slash__name")?.textContent);
    expect(inGroup).toEqual(["/review-pr", "/plan-week"]);
    // The app's commands stay outside it.
    const all = screen.getAllByRole("option");
    expect(all.length).toBeGreaterThan(inGroup.length);
    for (const o of all.slice(0, all.length - inGroup.length)) expect(group).not.toContainElement(o);
  });

  it("puts the picked skill in the box (keyboard), marks it, and sends it to the agent as typed", async () => {
    const u = user();
    const { input, send, onCommand } = setup("thread-skills-keys");
    await u.type(input, "/pla");
    expect(screen.getByRole("option", { name: /plan-week/ })).toHaveAttribute("aria-selected", "true");
    await u.keyboard("{Enter}");
    expect(input).toHaveValue("/plan-week ");
    expect(send).not.toHaveBeenCalled();
    expect(screen.queryAllByRole("option")).toEqual([]);
    expect(screen.getByTestId("skill-token")).toHaveTextContent("/plan-week");
    await u.type(input, "for Monday{Enter}");
    expect(send).toHaveBeenCalledWith("/plan-week for Monday", []);
    expect(onCommand).not.toHaveBeenCalled();
  });

  it("moves with the arrows, picks with Tab or a click, and Escape closes the list", async () => {
    const u = user();
    const { input, names } = setup("thread-skills-nav");
    await u.type(input, "/rev");
    // "/rev": no app command matches it ("/re" would find "/pr" by "request").
    expect(names()).toEqual(["/review-pr"]);
    await u.keyboard("{Tab}");
    expect(input).toHaveValue("/review-pr ");

    await u.clear(input);
    await u.type(input, "/");
    const rows = screen.getAllByRole("option");
    await u.keyboard("{ArrowUp}");
    expect(rows.at(-1)).toHaveAttribute("aria-selected", "true");
    await u.keyboard("{Escape}");
    expect(screen.queryAllByRole("option")).toEqual([]);

    await u.clear(input);
    await u.type(input, "/r");
    await u.click(screen.getByRole("option", { name: /review-pr/ }));
    expect(input).toHaveValue("/review-pr ");
  });

  it("marks only a known skill at the start of the box", async () => {
    const u = user();
    const { input } = setup("thread-skills-mark");
    await u.type(input, "/review-p");
    expect(screen.queryByTestId("skill-token")).toBeNull();
    await u.type(input, "r");
    expect(screen.getByTestId("skill-token")).toHaveTextContent("/review-pr");
    await u.clear(input);
    await u.type(input, "please /review-pr");
    expect(screen.queryByTestId("skill-token")).toBeNull();
  });
});
