import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { SPACE } from "../src/mock/fixtures/ids";
import { user } from "./chat-helpers";
import { renderApp } from "./helpers";

interface Row {
  id: string;
  kind: string;
  state: string;
  targetId: string | null;
  decisionNote: string | null;
  payload: { action: string; name: string; description: string; body: string };
  current: unknown;
  usedBy: { id: string; name: string }[];
  redacted: boolean;
  drifted: boolean;
}

async function open(title: RegExp, prepare?: (row: Row, update: (patch: Partial<Row>) => void) => void) {
  const u = user();
  const { server } = renderApp("/review", { spaceId: SPACE.mavu });
  const table = server.db.table<Row>("change_proposals");
  const find = () => table.all().find((r) => r.kind === "skill" && title.test((r as unknown as { title: string }).title))!;
  const row = find();
  prepare?.(row, (patch) => table.update(row.id, patch));
  await u.click(await screen.findByRole("button", { name: /^Changes/ }));
  const entry = await waitFor(() => {
    const found = screen.getAllByTestId("review-entry").find((e) => within(e).queryByText(title) !== null);
    expect(found).toBeDefined();
    return found!;
  });
  return { u, entry, mine: find };
}

const EDIT = /security check to code-review/;
const NEW = /New skill: changelog-entry/;
const lines = (el: HTMLElement, kind: string) =>
  [...el.querySelectorAll(`.line-diff__line--${kind}`)].map((l) =>
    (l.textContent ?? "").replace(/^(Added|Removed): /, "").trim() === "" ? "" : (l.textContent ?? "").replace(/^(Added|Removed): /, ""),
  );

describe("a skill proposal in the review queue", () => {
  it("shows an edit: the skill, who uses it, what changed in its description and the whole text", async () => {
    const { entry } = await open(EDIT);
    expect(await within(entry).findByText("Approving changes this skill for 1 agent: each uses the new text from its next run.")).toBeVisible();
    expect(within(entry).getByText("Edit skill")).toBeVisible();
    expect(within(entry).getByRole("link", { name: "code-review" })).toHaveAttribute("href", expect.stringMatching(/^\/skills\/.+/));
    const used = within(entry).getByRole("region", { name: "Used by" });
    expect(within(used).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Reviewer"]);
    const description = within(entry).getByRole("group", { name: "Change to the description" });
    expect(lines(description, "removed")).toEqual(["Review a diff: correctness, tests, then readability."]);
    expect(lines(description, "added")).toEqual(["Review a diff: correctness, tests, security, then readability."]);
    // Every line of the new text is on the card: the unchanged ones too, the removed ones marked.
    const body = within(entry).getByRole("group", { name: "SKILL.md" });
    expect(lines(body, "same")).toContain("# Code review");
    expect(lines(body, "same")).toContain("1. Does it do what it says?");
    expect(lines(body, "removed")).toEqual(["2. Is it tested?", "3. Would a newcomer follow it?"]);
    expect(lines(body, "added")).toEqual([
      "2. Is it tested? Ask for the test result.",
      "3. Could it leak or break a secret?",
      "4. Would a newcomer follow it?",
    ]);
    expect(within(entry).queryByRole("group", { name: "Change to the name" })).toBeNull();
    expect(
      within(entry).getByText("Support files kept as they are: scripts/lint.sh, checklist.md. A proposal never changes them."),
    ).toBeVisible();
  });

  it("shows a long edit as the change with five lines around it, and each folded gap expands", async () => {
    const long = Array.from({ length: 200 }, (_, i) => `Line ${i}`).join("\n");
    const { u, entry } = await open(EDIT, (row, update) =>
      update({
        current: { name: "code-review", description: "d", body: long },
        payload: { ...row.payload, description: "d", body: long.replace("Line 100", "Line 100 changed") },
      }),
    );
    const body = await within(entry).findByRole("group", { name: "SKILL.md" });
    expect(lines(body, "same")).toEqual(["Line 95", "Line 96", "Line 97", "Line 98", "Line 99", "Line 101", "Line 102", "Line 103", "Line 104", "Line 105"]);
    expect(lines(body, "removed")).toEqual(["Line 100"]);
    expect(lines(body, "added")).toEqual(["Line 100 changed"]);
    const gaps = within(body).getAllByRole("button", { name: /^Show \d+ unchanged lines$/ });
    expect(gaps.map((b) => b.textContent)).toEqual(["Show 95 unchanged lines", "Show 94 unchanged lines"]);
    await u.click(gaps[0]!);
    expect(lines(body, "same")).toHaveLength(105);
    expect(lines(body, "same")[0]).toBe("Line 0");
    expect(within(body).getAllByRole("button", { name: /unchanged lines/ }).map((b) => b.textContent)).toEqual(["Show 94 unchanged lines"]);
    await u.click(within(body).getByRole("button", { name: "Show 94 unchanged lines" }));
    expect(body.querySelectorAll(".line-diff__line")).toHaveLength(201);
    expect(within(body).queryByRole("button")).toBeNull();
  });

  it("compares the text formatted, and keeps the exact line changes one switch away", async () => {
    const { u, entry } = await open(EDIT);
    await within(entry).findByRole("group", { name: "SKILL.md" });
    await u.click(within(entry).getByRole("radio", { name: "Formatted" }));
    const before = within(entry).getByRole("region", { name: "Before" });
    const after = within(entry).getByRole("region", { name: "After" });
    expect(within(before).getByRole("heading", { name: "Code review" })).toBeVisible();
    expect(within(before).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Does it do what it says?",
      "Is it tested?",
      "Would a newcomer follow it?",
    ]);
    expect(within(after).getAllByRole("listitem")).toHaveLength(4);
    expect(within(entry).queryByRole("group", { name: "SKILL.md" })).toBeNull();
    await u.click(within(entry).getByRole("radio", { name: "Line changes" }));
    expect(lines(within(entry).getByRole("group", { name: "SKILL.md" }), "removed")).toEqual(["2. Is it tested?", "3. Would a newcomer follow it?"]);
  });

  it("shows a new skill formatted as only its new text", async () => {
    const { u, entry } = await open(NEW);
    await u.click(await within(entry).findByRole("radio", { name: "Formatted" }));
    expect(within(entry).queryByRole("region", { name: "Before" })).toBeNull();
    expect(within(within(entry).getByRole("region", { name: "After" })).getByRole("heading", { name: "Changelog entry" })).toBeVisible();
  });

  it("diffs a local edit to a text over 500 lines, with no notice", async () => {
    const long = Array.from({ length: 700 }, (_, i) => `Line ${i}`).join("\n");
    const { entry } = await open(EDIT, (row, update) =>
      update({
        current: { name: "code-review", description: "d", body: long },
        payload: { ...row.payload, description: "d", body: long.replace("Line 350\n", "") },
      }),
    );
    const body = await within(entry).findByRole("group", { name: "SKILL.md" });
    expect(lines(body, "removed")).toEqual(["Line 350"]);
    expect(lines(body, "added")).toEqual([]);
    expect(within(entry).queryByText(/Too large to compare/)).toBeNull();
  });

  it("never shows a too-large edit as only added: old text removed, new text added, with a notice", async () => {
    const big = (tag: string) => Array.from({ length: 700 }, (_, i) => (i % 2 ? `${tag} ${i}` : `Line ${i}`)).join("\n");
    const { entry } = await open(EDIT, (row, update) =>
      update({
        current: { name: "code-review", description: "d", body: big("old") },
        payload: { ...row.payload, description: "d", body: big("new") },
      }),
    );
    const body = await within(entry).findByRole("group", { name: "SKILL.md" });
    expect(within(entry).getByText(/Too large to compare line by line/)).toBeVisible();
    expect(lines(body, "removed")).toContain("old 351");
    expect(lines(body, "added")).toContain("new 351");
    expect(lines(body, "same")).toContain("Line 0");
  });

  it("labels an edit whose skill was deleted as an edit, from the stored snapshot", async () => {
    const { entry } = await open(EDIT, (row, update) =>
      update({
        current: null,
        targetMissing: true,
        beforeSnapshot: { name: "code-review", description: "old description", body: "old body" },
        payload: { ...row.payload, description: "new description", body: "new body" },
      } as Partial<Row>),
    );
    expect(await within(entry).findByText("Edit skill")).toBeVisible();
    expect(within(entry).queryByText("New skill")).toBeNull();
    const body = within(entry).getByRole("group", { name: "SKILL.md" });
    expect(lines(body, "removed")).toEqual(["old body"]);
  });

  it("shows a rename, and a new skill's whole text with who gets it", async () => {
    const renamed = await open(EDIT, (row, update) => update({ payload: { ...row.payload, name: "review-code" } }));
    const name = await within(renamed.entry).findByRole("group", { name: "Change to the name" });
    expect(lines(name, "removed")).toEqual(["code-review"]);
    expect(lines(name, "added")).toEqual(["review-code"]);
  });

  it("shows a new skill in full", async () => {
    const { entry } = await open(NEW);
    expect(await within(entry).findByText("Approving adds this skill and gives it to the agent that proposed it.")).toBeVisible();
    expect(within(entry).getByText("New skill")).toBeVisible();
    expect(within(entry).getByText("Given to Reviewer")).toBeVisible();
    expect(within(entry).queryByRole("region", { name: "Used by" })).toBeNull();
    expect(within(entry).queryByText(/Support files kept/)).toBeNull();
    expect(lines(within(entry).getByRole("group", { name: "SKILL.md" }), "added")).toEqual([
      "# Changelog entry",
      "",
      "One sentence, in the user's words.",
      "Lead with what they can now do.",
      "",
    ]);
    expect(lines(within(entry).getByRole("group", { name: "Description" }), "added")).toEqual([
      "Write one changelog line for a merged change.",
    ]);
  });

  it.each([
    ["Approve", "approved"],
    ["Reject", "rejected"],
  ])("%s decides it", async (action, state) => {
    const { u, entry, mine } = await open(EDIT);
    await u.click(await within(entry).findByRole("button", { name: action }));
    await waitFor(() => expect(entry).not.toBeInTheDocument());
    expect(mine().state).toBe(state);
  });

  it("asks for a note before requesting changes", async () => {
    const { u, entry, mine } = await open(EDIT);
    await u.click(await within(entry).findByRole("button", { name: "Request changes…" }));
    const dialog = await screen.findByRole("dialog");
    const send = within(dialog).getByRole("button", { name: "Send note" });
    expect(send).toBeDisabled();
    await u.type(within(dialog).getByRole("textbox"), "Keep step 3 short.");
    await u.click(send);
    await waitFor(() => expect(entry).not.toBeInTheDocument());
    expect(mine()).toMatchObject({ state: "changes_requested", decisionNote: "Keep step 3 short." });
  });

  it("warns and keeps Approve off when text of the proposal is hidden", async () => {
    const { entry } = await open(EDIT, (_row, update) => update({ redacted: true }));
    expect(await within(entry).findByText("Some text is hidden; this proposal can't be approved.")).toBeVisible();
    expect(within(entry).getByRole("button", { name: "Approve" })).toBeDisabled();
    expect(within(entry).getByRole("button", { name: "Reject" })).toBeEnabled();
  });
});
