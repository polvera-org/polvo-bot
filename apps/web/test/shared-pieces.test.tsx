import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, Link, RouterProvider } from "react-router";
import { describe, expect, it, vi } from "vitest";

import { ApiError } from "../src/api/client";
import { LeaveDialog, LeaveGuard } from "../src/components/LeaveGuard";
import { Moment } from "../src/components/Moment";
import { Section } from "../src/components/Section";
import {
  helpIsOff,
  LineDiff,
  markOffExplained,
  offWasExplained,
  resetOffExplained,
  SuggestionCard,
  WritingHelpOff,
} from "../src/components/WritingHelp";
import { lineDiff } from "../src/lib/diff";

/** The pieces more than one screen shares (docs/design/ux.md, section 6). */

function inRouter(element: React.ReactNode, path = "/") {
  const router = createMemoryRouter(
    [
      { path: "/", element },
      { path: "/elsewhere", element: <p>Elsewhere</p> },
      { path: "/settings/credentials", element: <p>Keys and logins</p> },
    ],
    { initialEntries: [path] },
  );
  return { router, ...render(<RouterProvider router={router} />) };
}

describe("Section", () => {
  it("is a region named by its h2, with one muted line", () => {
    render(
      <Section id="skills" title="Skills" description="What it knows how to do.">
        <p>rows</p>
      </Section>,
    );
    const region = screen.getByRole("region", { name: "Skills" });
    expect(within(region).getByRole("heading", { level: 2, name: "Skills" })).toBeInTheDocument();
    expect(within(region).getByText("What it knows how to do.").tagName).toBe("P");
    expect(region).toHaveAttribute("id", "skills");
  });

  it("puts a description that is more than a line in a block, not a paragraph", () => {
    render(
      <Section
        title="Before you start"
        description={
          <ul>
            <li>one</li>
          </ul>
        }
      >
        <p>rows</p>
      </Section>,
    );
    expect(screen.getByRole("list").parentElement?.tagName).toBe("DIV");
  });
});

describe("LeaveDialog", () => {
  it("asks once, with Keep editing as the safe answer", async () => {
    const user = userEvent.setup();
    const onStay = vi.fn();
    const onLeave = vi.fn();
    render(
      <LeaveDialog
        open
        description="Your changes will be lost."
        onStay={onStay}
        onLeave={onLeave}
      />,
    );
    const dialog = await screen.findByRole("dialog", { name: "Leave without saving?" });
    expect(dialog).toHaveTextContent("Your changes will be lost.");
    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "Keep editing" })).toHaveFocus(),
    );
    expect(within(dialog).queryByRole("button", { name: "Throw the draft away" })).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Leave" }));
    expect(onLeave).toHaveBeenCalledOnce();
    expect(onStay).not.toHaveBeenCalled();
  });

  it("offers to throw the draft away only where a draft is kept", async () => {
    const user = userEvent.setup();
    const onDiscard = vi.fn();
    render(
      <LeaveDialog
        open
        description="It is kept as a draft on this device."
        onStay={() => undefined}
        onLeave={() => undefined}
        onDiscard={onDiscard}
      />,
    );
    await user.click(await screen.findByRole("button", { name: "Throw the draft away" }));
    expect(onDiscard).toHaveBeenCalledOnce();
  });
});

describe("LeaveGuard", () => {
  function Form({ dirty }: { dirty: boolean }) {
    return (
      <>
        <LeaveGuard dirty={dirty} />
        <Link to="/elsewhere">Go</Link>
      </>
    );
  }

  it("lets a clean form go", async () => {
    const user = userEvent.setup();
    inRouter(<Form dirty={false} />);
    await user.click(screen.getByRole("link", { name: "Go" }));
    expect(await screen.findByText("Elsewhere")).toBeInTheDocument();
  });

  it("holds a changed form until the owner answers", async () => {
    const user = userEvent.setup();
    const { router } = inRouter(<Form dirty />);
    await user.click(screen.getByRole("link", { name: "Go" }));
    const dialog = await screen.findByRole("dialog", { name: "Leave without saving?" });
    expect(dialog).toHaveTextContent("What you changed on this screen will be lost.");
    await user.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    expect(router.state.location.pathname).toBe("/");

    await user.click(screen.getByRole("link", { name: "Go" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Leave" }),
    );
    expect(await screen.findByText("Elsewhere")).toBeInTheDocument();
  });
});

describe("Moment", () => {
  it("is a named dialog with a title, a line and the next step", () => {
    render(
      <Moment
        label="Meet Scribe"
        title="Meet Scribe"
        line="Keeps the notes tidy"
        action={<button type="button">Say hello</button>}
        more={<button type="button">Not now</button>}
      />,
    );
    const moment = screen.getByRole("dialog", { name: "Meet Scribe" });
    expect(within(moment).getByRole("heading", { name: "Meet Scribe" })).toBeInTheDocument();
    expect(within(moment).getByText("Keeps the notes tidy")).toBeInTheDocument();
    expect(within(moment).getByRole("button", { name: "Say hello" })).toBeInTheDocument();
    expect(within(moment).getByRole("button", { name: "Not now" })).toBeInTheDocument();
  });
});

describe("writing help", () => {
  it("knows when it is off, and remembers that it said so", () => {
    expect(helpIsOff(new ApiError(503, "not_configured", "no key"))).toBe(true);
    expect(helpIsOff(new ApiError(500, "internal", "boom"))).toBe(false);
    expect(helpIsOff(new Error("offline"))).toBe(false);

    expect(offWasExplained()).toBe(false);
    markOffExplained();
    expect(offWasExplained()).toBe(true);
    resetOffExplained();
    expect(offWasExplained()).toBe(false);
  });

  it("explains in plain words: the way by hand first, then where the key goes", async () => {
    const user = userEvent.setup();
    const onOutline = vi.fn();
    inRouter(
      <WritingHelpOff
        onOutline={onOutline}
        outlineHint="built from the name and job"
        onDismiss={() => undefined}
      />,
    );
    expect(screen.getByText("Writing help isn't switched on here")).toBeInTheDocument();
    expect(
      screen.getByText(/start from a plain outline built from the name and job/),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Keys & logins/ })).toHaveAttribute(
      "href",
      "/settings/credentials",
    );
    await user.click(screen.getByRole("button", { name: "Use an outline" }));
    expect(onOutline).toHaveBeenCalledOnce();
  });

  it("shows a suggestion beside the owner's text and never replaces it unasked", async () => {
    const user = userEvent.setup();
    const onUse = vi.fn();
    const onReject = vi.fn();
    const onEdit = vi.fn();
    render(
      <SuggestionCard
        summary="Written from the name and job."
        current={"Be kind.\nBe brief."}
        text={"Be kind.\nBe clear."}
        editing={false}
        onEdit={onEdit}
        onText={() => undefined}
        onUse={onUse}
        onReject={onReject}
      />,
    );
    const card = screen.getByRole("group", { name: "Suggestion" });
    expect(card).toHaveTextContent("Yours stays as it is until you use this.");
    // There is text already: the card shows what would change, and says so on the button.
    expect(within(card).getByText("Added:")).toBeInTheDocument();
    expect(within(card).getByText("Removed:")).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Edit it first" }));
    expect(onEdit).toHaveBeenCalledWith(true);
    await user.click(within(card).getByRole("button", { name: "Not this" }));
    expect(onReject).toHaveBeenCalledOnce();
    await user.click(within(card).getByRole("button", { name: "Use this instead" }));
    expect(onUse).toHaveBeenCalledOnce();
  });

  it("lists only what changed when asked to", () => {
    const { container } = render(
      <LineDiff lines={lineDiff("a\nb\nc", "a\nx\nc")} onlyChanges label="What changed" />,
    );
    expect(screen.getByRole("group", { name: "What changed" })).toHaveClass("polvo-scroll");
    expect(container.querySelectorAll(".line-diff__line")).toHaveLength(2);
  });
});
