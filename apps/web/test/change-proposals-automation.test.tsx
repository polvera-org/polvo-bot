import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { SPACE } from "../src/mock/fixtures/ids";
import { user } from "./chat-helpers";
import { renderApp } from "./helpers";

interface Row {
  id: string;
  kind: string;
  state: string;
  decisionNote: string | null;
  payload: { graph: { nodes: { id: string }[]; edges: { id: string }[] } };
  graphDiff: unknown;
}

const TITLE = /Run the digest twice a week/;

async function open(prepare?: (row: Row, update: (patch: Partial<Row>) => void) => void) {
  const u = user();
  const { server } = renderApp("/review", { spaceId: SPACE.mavu });
  const table = server.db.table<Row>("change_proposals");
  const row = table.all().find((r) => r.kind === "automation")!;
  prepare?.(row, (patch) => table.update(row.id, patch));
  await u.click(await screen.findByRole("button", { name: /^Changes/ }));
  const entry = await waitFor(() => {
    const found = screen
      .getAllByTestId("review-entry")
      .find((e) => within(e).queryByText(TITLE) !== null);
    expect(found).toBeDefined();
    return found!;
  });
  return { u, entry, mine: () => table.all().find((r) => r.kind === "automation")! };
}

describe("an automation proposal in the review queue", () => {
  it("says the change in plain words, then shows each step added, edited and unchanged", async () => {
    const { entry } = await open();
    expect(
      await within(entry).findByText("Approving saves this automation and switches it on."),
    ).toBeVisible();
    for (const line of [
      "Schedule: Every day at 08:00 → Mon, Wed at 09:00",
      "Daily limit: space default → $5.00",
      'Step added: "Ask me first"',
    ])
      expect(within(entry).getByText(line)).toBeVisible();
    const steps = within(entry).getByRole("list", { name: "Steps" });
    const [when, ask, check] = within(steps).getAllByRole("listitem");
    expect(when).toHaveTextContent("Edited: Every morning");
    expect(ask).toHaveTextContent("Edited: Post the digest");
    expect(check).toHaveTextContent("Added: Ask me first");
    // The edited step's own settings, as a diff.
    const schedule = within(when!).getByRole("group", { name: "Changes to Every morning" });
    expect(schedule.querySelector(".line-diff__line--removed")).toHaveTextContent("at: daily 08:00");
    expect(schedule.querySelector(".line-diff__line--added")).toHaveTextContent("at: mon,wed 09:00");
    // A long text shows only the lines that changed.
    const text = within(ask!).getByRole("group", { name: "Changes to Post the digest" });
    expect([...text.querySelectorAll(".line-diff__line--added")].map((l) => l.textContent)).toEqual([
      "Added: It covers the last two days.",
      "Added: Open items come first.",
    ]);
    expect(text.querySelector(".line-diff__line--removed")).toHaveTextContent("It covers yesterday.");
    expect(
      within(entry).getByText("The connections between steps changed."),
    ).toBeInTheDocument();
  });

  it("shows a removed step and one left as it was", async () => {
    const { entry } = await open((row, update) =>
      update({
        payload: { ...row.payload, graph: { nodes: [row.payload.graph.nodes[0]!], edges: [] } },
        graphDiff: { added: [], removed: ["ask"], changed: ["when"], edgesChanged: true },
      }),
    );
    const steps = await within(entry).findByRole("list", { name: "Steps" });
    const [when, ask] = within(steps).getAllByRole("listitem");
    expect(when).toHaveTextContent("Edited: Every morning");
    expect(ask).toHaveTextContent("Removed: Post the digest");
  });

  it.each([
    ["Approve", "approved"],
    ["Reject", "rejected"],
  ])("%s decides it", async (action, state) => {
    const { u, entry, mine } = await open();
    await u.click(await within(entry).findByRole("button", { name: action }));
    await waitFor(() => expect(entry).not.toBeInTheDocument());
    expect(mine().state).toBe(state);
  });

  it("asks for a note before requesting changes", async () => {
    const { u, entry, mine } = await open();
    await u.click(await within(entry).findByRole("button", { name: "Request changes…" }));
    const dialog = await screen.findByRole("dialog");
    const send = within(dialog).getByRole("button", { name: "Send note" });
    expect(send).toBeDisabled();
    await u.type(within(dialog).getByRole("textbox"), "Keep it daily.");
    await u.click(send);
    await waitFor(() => expect(entry).not.toBeInTheDocument());
    expect(mine()).toMatchObject({ state: "changes_requested", decisionNote: "Keep it daily." });
  });
});
