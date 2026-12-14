import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { SPACE } from "../src/mock/fixtures/ids";
import { user } from "./chat-helpers";
import { mountApp, renderApp } from "./helpers";

interface Row {
  id: string;
  kind: string;
  state: string;
  targetId: string | null;
  decisionNote: string | null;
  currentHash: string | null;
  payload: { name: string; job: string; instructions: string };
}

const TITLE = "Hire a Docs Writer";

async function open() {
  const u = user();
  const { server } = renderApp("/review", { spaceId: SPACE.mavu });
  const table = server.db.table<Row>("change_proposals");
  const mine = () => table.all().find((r) => r.kind === "agent_hire")!;
  await u.click(await screen.findByRole("button", { name: /^Changes/ }));
  const entry = await waitFor(() => {
    const found = screen
      .getAllByTestId("review-entry")
      .find((e) => within(e).queryByText(TITLE) !== null);
    expect(found).toBeDefined();
    return found!;
  });
  return { u, entry, mine, server };
}

describe("a hire proposal in the review queue", () => {
  it("shows who proposes and the gap first, then the draft and what approval does not grant", async () => {
    const { entry } = await open();
    expect(await within(entry).findByText(/Guides and release notes fall behind/)).toBeVisible();
    expect(within(entry).getByText(/Proposed by Builder/)).toBeVisible();
    expect(within(entry).getByText("Keeps the guides and release notes current")).toBeVisible();
    expect(within(entry).getByText(/Write for users, not developers/)).toBeVisible();
    expect(within(entry).getByText(/autonomy off, can't lead, and has no credentials or folders/)).toBeVisible();
  });

  it("edit then save calls the route and shows the new text; approve is off while editing", async () => {
    const { u, entry, mine } = await open();
    await u.click(await within(entry).findByRole("button", { name: "Edit" }));
    const name = within(entry).getByRole("textbox", { name: "Name" });
    await u.clear(name);
    await u.type(name, "Guide Writer");
    expect(within(entry).getByRole("button", { name: "Approve" })).toBeDisabled();
    await u.click(within(entry).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mine().payload.name).toBe("Guide Writer"));
    expect(await within(entry).findByText("Guide Writer")).toBeVisible();
    expect(within(entry).getByRole("button", { name: "Approve" })).toBeEnabled();
  });

  it("approve after an edit sends the new hash and links to the new agent", async () => {
    const { u, entry, mine } = await open();
    const before = mine().currentHash;
    await u.click(await within(entry).findByRole("button", { name: "Edit" }));
    const job = within(entry).getByRole("textbox", { name: "Description" });
    await u.clear(job);
    await u.type(job, "Writes the guides");
    await u.click(within(entry).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mine().currentHash).not.toBe(before));
    const after = mine().currentHash;
    await u.click(await within(entry).findByRole("button", { name: "Approve" }));
    await waitFor(() => expect(mine().state).toBe("approved"));
    // The mock refuses a stale hash, so an approved row proves the new one was sent.
    expect(mine().currentHash).toBe(after);
    expect(mine().targetId).not.toBeNull();
    expect(await screen.findByRole("button", { name: "Open Docs Writer" })).toBeVisible();
  });

  it("tells the owner when the draft moved under them, and does not approve", async () => {
    const { u, entry, mine, server } = await open();
    await within(entry).findByRole("button", { name: "Approve" });
    const table = server.db.table<Row>("change_proposals");
    table.update(mine().id, { payload: { ...mine().payload, name: "Other" } } as Partial<Row>);
    await u.click(within(entry).getByRole("button", { name: "Approve" }));
    expect(await screen.findByText(/The draft changed while you were reading it/)).toBeVisible();
    expect(mine().state).toBe("open");
  });

  it("send back takes a note; reject removes the card", async () => {
    const { u, entry, mine } = await open();
    await u.click(await within(entry).findByRole("button", { name: "Send back…" }));
    await u.type(screen.getByRole("textbox", { name: "What should the lead change?" }), "Smaller scope");
    await u.click(screen.getByRole("button", { name: "Send note" }));
    await waitFor(() => expect(mine().state).toBe("changes_requested"));
    expect(mine().decisionNote).toBe("Smaller scope");
  });

  it("reject removes the card", async () => {
    const { u, entry, mine } = await open();
    await u.click(await within(entry).findByRole("button", { name: "Reject" }));
    await waitFor(() => expect(mine().state).toBe("rejected"));
    await waitFor(() => expect(screen.queryByText(TITLE)).toBeNull());
  });

  it("draws the lead's text as text: no HTML, no links", async () => {
    const u = user();
    const first = renderApp("/review", { spaceId: SPACE.mavu });
    const table = first.server.db.table<Row>("change_proposals");
    const row = table.all().find((r) => r.kind === "agent_hire")!;
    const evil = '<img src=x onerror="alert(1)"> [click](javascript:alert(1)) **bold**';
    table.update(row.id, { payload: { ...row.payload, instructions: evil } } as Partial<Row>);
    first.unmount();
    mountApp("/review");
    await u.click(await screen.findByRole("button", { name: /^Changes/ }));
    const entry = await waitFor(() => {
      const found = screen.getAllByTestId("review-entry").find((e) => within(e).queryByText(TITLE) !== null);
      expect(found).toBeDefined();
      return found!;
    });
    expect(await within(entry).findByText(evil)).toBeVisible();
    expect(entry.querySelector("img[src='x']")).toBeNull();
    expect(within(entry).queryByRole("link", { name: "click" })).toBeNull();
  });
});
