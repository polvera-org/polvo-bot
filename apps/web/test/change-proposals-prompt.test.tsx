import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { AGENT, SPACE } from "../src/mock/fixtures/ids";
import { user } from "./chat-helpers";
import { renderApp } from "./helpers";

interface Row {
  id: string;
  kind: string;
  state: string;
  decisionNote: string | null;
  targetMissing: boolean;
  redacted: boolean;
  drifted: boolean;
  payload: { instructions: string };
  beforeSnapshot: unknown;
  current: unknown;
}

const TITLE = "Ask for a test result with each review";
const lines = (word: string, n: number) => Array.from({ length: n }, (_, i) => `${word} ${i}`).join("\n");

async function open(prepare?: (row: Row, update: (patch: Partial<Row>) => void) => void) {
  const u = user();
  const { server } = renderApp("/review", { spaceId: SPACE.mavu });
  const table = server.db.table<Row>("change_proposals");
  const row = table.all().find((r) => r.kind === "agent_prompt")!;
  prepare?.(row, (patch) => table.update(row.id, patch));
  await u.click(await screen.findByRole("button", { name: /^Changes/ }));
  const entry = await waitFor(() => {
    const found = screen
      .getAllByTestId("review-entry")
      .find((e) => within(e).queryByText(TITLE) !== null);
    expect(found).toBeDefined();
    return found!;
  });
  return { u, entry, server, mine: () => table.all().find((r) => r.kind === "agent_prompt")! };
}

const kinds = (group: HTMLElement) =>
  [...group.querySelectorAll(".line-diff__line")].map((l) => [
    l.className.replace("line-diff__line line-diff__line--", ""),
    (l.textContent ?? "").replace(/^(Added|Removed): /, "").trim(),
  ]);

describe("a system prompt proposal in the review queue", () => {
  it("names the agent, says why, and shows the whole prompt with the lines that go and come", async () => {
    const { entry } = await open();
    expect(await within(entry).findByText("Ask for a test result with each review.")).toBeVisible();
    expect(
      within(entry).getByText(/Approving replaces the system prompt of Code Reviewer/),
    ).toBeVisible();
    expect(within(entry).getByText("1 line now, 6 lines after")).toBeVisible();
    expect(within(entry).getByRole("link", { name: "Code Reviewer" })).toHaveAttribute(
      "href",
      `/agents/${AGENT.mavuReviewer}`,
    );
    const diff = within(entry).getByRole("group", { name: "System prompt" });
    expect(kinds(diff)).toEqual([
      ["same", "Look for bugs first, style last."],
      ["added", ""],
      ["added", "With each review:"],
      ["added", "- Say which tests you ran and what they showed."],
      ["added", "- Name the file and line for every finding."],
      ["added", "- Keep the whole review under 300 words."],
    ]);
  });

  it("shows a changed line as removed and added, with the shared lines around it", async () => {
    const before = [...Array.from({ length: 5 }, (_, i) => `rule ${i}`), "Be short.", "tail 1", "tail 2"].join("\n");
    const after = [...Array.from({ length: 5 }, (_, i) => `rule ${i}`), "Be brief.", "tail 1", "tail 2"].join("\n");
    const { entry } = await open((_row, update) =>
      update({ payload: { instructions: after }, beforeSnapshot: { instructions: before }, current: { instructions: before } }),
    );
    const diff = await within(entry).findByRole("group", { name: "System prompt" });
    const got = kinds(diff);
    expect(got.filter(([k]) => k === "removed")).toEqual([["removed", "Be short."]]);
    expect(got.filter(([k]) => k === "added")).toEqual([["added", "Be brief."]]);
    expect(got.filter(([k]) => k === "same").map(([, t]) => t)).toEqual([
      "rule 0", "rule 1", "rule 2", "rule 3", "rule 4", "tail 1", "tail 2",
    ]);
  });

  it("diffs a local edit of a long prompt, and shows old removed and new added when the middle is too large", async () => {
    // 700 shared lines at each end: a local edit still diffs line by line.
    const edge = lines("keep", 700);
    const local = await open((_row, update) =>
      update({
        payload: { instructions: `${edge}\nnew line\n${edge}` },
        beforeSnapshot: { instructions: `${edge}\nold line\n${edge}` },
        current: { instructions: `${edge}\nold line\n${edge}` },
      }),
    );
    const diff = await within(local.entry).findByRole("group", { name: "System prompt" });
    expect(within(local.entry).queryByText(/Too large to compare/)).toBeNull();
    expect(diff.querySelectorAll(".line-diff__line--removed")).toHaveLength(1);
    expect(diff.querySelector(".line-diff__line--added")).toHaveTextContent("new line");
    // Five unchanged lines either side of the change; the rest is folded, each gap one click away.
    expect(diff.querySelectorAll(".line-diff__line--same")).toHaveLength(10);
    const gaps = within(diff).getAllByRole("button", { name: /unchanged lines/ });
    expect(gaps.map((b) => b.textContent)).toEqual(["Show 695 unchanged lines", "Show 695 unchanged lines"]);
    await local.u.click(gaps[1]!);
    expect(diff.querySelectorAll(".line-diff__line--same")).toHaveLength(705);
    expect(diff.querySelector(".line-diff__line--same:last-child")).toHaveTextContent("keep 699");
  });

  it("falls back to old removed and new added, with a banner, when the changed part is too large", async () => {
    const { entry } = await open((_row, update) =>
      update({
        payload: { instructions: `top\n${lines("new", 600)}\nbottom` },
        beforeSnapshot: { instructions: `top\n${lines("old", 600)}\nbottom` },
        current: { instructions: `top\n${lines("old", 600)}\nbottom` },
      }),
    );
    expect(await within(entry).findByText(/Too large to compare line by line/)).toBeVisible();
    const diff = within(entry).getByRole("group", { name: "System prompt" });
    expect(diff.querySelectorAll(".line-diff__line--removed")).toHaveLength(600);
    expect(diff.querySelectorAll(".line-diff__line--added")).toHaveLength(600);
    expect(diff).toHaveTextContent("old 599");
    expect(diff).toHaveTextContent("new 599");
    // The lines both share are still set aside as unchanged.
    expect([...diff.querySelectorAll(".line-diff__line--same")].map((l) => l.textContent)).toEqual(["top", "bottom"]);
  });

  it("compares the prompt formatted, before and after", async () => {
    const { u, entry } = await open();
    await u.click(await within(entry).findByRole("radio", { name: "Formatted" }));
    expect(within(within(entry).getByRole("region", { name: "Before" })).getByText("Look for bugs first, style last.")).toBeVisible();
    const after = within(entry).getByRole("region", { name: "After" });
    expect(within(after).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Say which tests you ran and what they showed.",
      "Name the file and line for every finding.",
      "Keep the whole review under 300 words.",
    ]);
    expect(within(entry).queryByRole("group", { name: "System prompt" })).toBeNull();
  });

  it("reads a deleted agent's card from the snapshot taken when it was proposed", async () => {
    const { entry } = await open((_row, update) =>
      update({
        targetMissing: true,
        current: null,
        beforeSnapshot: { instructions: "Old words.\nKept." },
        payload: { instructions: "New words.\nKept." },
      }),
    );
    const diff = await within(entry).findByRole("group", { name: "System prompt" });
    expect(kinds(diff)).toEqual([
      ["removed", "Old words."],
      ["added", "New words."],
      ["same", "Kept."],
    ]);
    expect(within(entry).queryByRole("link", { name: /Code Reviewer/ })).toBeNull();
    expect(within(entry).getByText(/The target was deleted/)).toBeVisible();
    expect(within(entry).getByRole("button", { name: "Approve" })).toBeDisabled();
    expect(within(entry).getByRole("button", { name: "Reject" })).toBeEnabled();
  });

  it("blocks approval while text is hidden", async () => {
    const { entry } = await open((_row, update) => update({ redacted: true }));
    expect(await within(entry).findByText(/Some text is hidden/)).toBeVisible();
    expect(within(entry).getByRole("button", { name: "Approve" })).toBeDisabled();
  });

  it("offers 'Apply anyway' when the prompt changed since", async () => {
    const { entry } = await open((_row, update) => update({ drifted: true }));
    expect(await within(entry).findByText(/changed since this proposal was opened/)).toBeVisible();
    expect(within(entry).getByRole("button", { name: "Apply anyway" })).toBeEnabled();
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
    const { u, entry, mine, server } = await open();
    await u.click(await within(entry).findByRole("button", { name: "Request changes…" }));
    const dialog = await screen.findByRole("dialog");
    const send = within(dialog).getByRole("button", { name: "Send note" });
    expect(send).toBeDisabled();
    await u.type(within(dialog).getByRole("textbox"), "Shorter, please.");
    await u.click(send);
    await waitFor(() => expect(entry).not.toBeInTheDocument());
    expect(mine()).toMatchObject({ state: "changes_requested", decisionNote: "Shorter, please." });
    // The Review page's decision log keeps the note with the decision (#754).
    await waitFor(() =>
      expect(server.db.table<{ id: string; action: string; note?: string | null }>("reviewDecisions").all()).toContainEqual(
        expect.objectContaining({ action: "request_changes", note: "Shorter, please." }),
      ),
    );
  });
});

describe("prompt history in the agent editor", () => {
  async function editor() {
    const u = user();
    const view = renderApp(`/agents/${AGENT.mavuReviewer}/edit`, { spaceId: SPACE.mavu });
    await u.click(await screen.findByRole("button", { name: "History" }));
    const sheet = await screen.findByRole("dialog", { name: "Instructions history" });
    const list = await within(sheet).findByRole("list", { name: "Saved versions" });
    return { u, sheet, list, server: view.server };
  }

  it("lists the saved versions, newest first, with how each was saved and what restoring would change", async () => {
    const { list } = await editor();
    const items = within(list).getAllByRole("listitem");
    expect(items.map((li) => li.querySelector("strong")!.textContent)).toEqual([
      "Version 4",
      "Version 3",
      "Version 2",
      "Version 1",
    ]);
    expect(items[0]).toHaveTextContent("Restored");
    expect(items[0]).toHaveTextContent("Current");
    expect(items[0]).toHaveTextContent("Rolled back to v2");
    expect(items[1]).toHaveTextContent("Approved proposal");
    expect(items[1]).toHaveTextContent("Reviews ran too long.");
    expect(items[2]).toHaveTextContent("Edited in the editor");
    expect(items[3]).toHaveTextContent("First saved version");
    // The current one has no restore; the others show a diff against it.
    expect(within(items[0]!).queryByRole("button", { name: "Restore this version" })).toBeNull();
    const v1 = within(items[3]!).getByRole("group", { name: "Version 1 compared with the current text" });
    expect(kinds(v1)).toEqual([
      ["removed", "Look for bugs first, style last."],
      ["added", "Review the diff."],
    ]);
  });

  it("restores a version after a confirmation: the editor shows it and the history gains a version", async () => {
    const { u, list, server } = await editor();
    const v1 = within(list).getAllByRole("listitem")[3]!;
    await u.click(within(v1).getByRole("button", { name: "Restore this version" }));
    const confirm = await screen.findByRole("dialog", { name: "Restore version 1?" });
    expect(confirm).toHaveTextContent("The text it has now stays in the history");
    await u.click(within(confirm).getByRole("button", { name: "Restore this version" }));
    await waitFor(() => {
      const saved = server.db.table<{ id: string; instructions: string }>("agents").get(AGENT.mavuReviewer);
      expect(saved?.instructions).toBe("Review the diff.");
    });
    const versions = server.db
      .table<{ id: string; agentId: string; version: number; source: string; note: string | null }>("agent_prompt_versions")
      .all()
      .filter((v) => v.agentId === AGENT.mavuReviewer)
      .sort((a, b) => b.version - a.version);
    expect(versions[0]).toMatchObject({ version: 5, source: "rollback", note: "Rolled back to v1" });
    expect(await screen.findByText("Restored version 1")).toBeVisible();
  });

  it("compares versions with the prompt the agent has saved, not with the newest row", async () => {
    // A Market update changed the prompt without a version; an older version holds the same text.
    const u = user();
    const view = renderApp(`/agents/${AGENT.mavuReviewer}/edit`, { spaceId: SPACE.mavu });
    view.server.db
      .table<{ id: string; instructions: string }>("agents")
      .update(AGENT.mavuReviewer, { instructions: "Look for bugs first, style last.\nBe polite." });
    await u.click(await screen.findByRole("button", { name: "History" }));
    const sheet = await screen.findByRole("dialog", { name: "Instructions history" });
    const items = within(await within(sheet).findByRole("list", { name: "Saved versions" })).getAllByRole("listitem");
    // v2 holds what the agent has: current, nothing to restore. The newest row (v4) is not current.
    expect(items[2]).toHaveTextContent("Version 2");
    expect(items[2]).toHaveTextContent("Current");
    expect(within(items[2]!).queryByRole("button", { name: "Restore this version" })).toBeNull();
    expect(items[0]).not.toHaveTextContent("Current");
    expect(within(items[0]!).getByRole("button", { name: "Restore this version" })).toBeEnabled();
    expect(items.filter((li) => li.textContent?.includes("Current"))).toHaveLength(1);
    const v4 = within(items[0]!).getByRole("group", { name: "Version 4 compared with the current text" });
    expect(kinds(v4)).toEqual([
      ["same", "Look for bugs first, style last."],
      ["removed", "Be polite."],
    ]);
  });

  it("says so when there is no history yet", async () => {
    const u = user();
    renderApp(`/agents/${AGENT.mavuBuilder}/edit`, { spaceId: SPACE.mavu });
    await u.click(await screen.findByRole("button", { name: "History" }));
    expect(await screen.findByText(/Nothing yet/)).toBeVisible();
  });
});
