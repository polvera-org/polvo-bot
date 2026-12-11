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
  payload: { graph: { nodes: { id: string }[]; edges: Record<string, string>[] } };
  graphDiff: unknown;
  current: unknown;
  redacted: boolean;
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
      await within(entry).findByText(
        "Approving saves this change (the automation stays on). Runs on a schedule as you, with your computer access.",
      ),
    ).toBeVisible();
    for (const line of [
      "Schedule: Every day at 08:00 → Mon, Wed at 09:00",
      "Runs on a schedule as you, with your computer access",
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
    const links = within(entry).getByRole("list", { name: "Connections" });
    expect(links).toHaveTextContent("Added: Post the digest → Ask me first");
    expect(links).not.toHaveTextContent("Removed:");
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

  const node = (id: string, type: string, config: Record<string, unknown>, policy?: Record<string, number>) => ({
    id,
    type,
    kind: "action",
    label: id,
    config,
    position: { x: 0, y: 0 },
    ...(policy ? { policy } : {}),
  });
  const graphOf = (nodes: ReturnType<typeof node>[]) => ({ nodes, edges: [] });

  it("shows everything an added step will run, and everything a removed one did", async () => {
    const prompt = "Summarise the open issues.\nThen list the owners.\n" + "More. ".repeat(300);
    const { entry } = await open((row, update) =>
      update({
        payload: {
          ...row.payload,
          graph: graphOf([
            node("when", "core.schedule", { at: "mon 07:30" }),
            node("think", "core.prompt_agent", { prompt, agentId: "agent-7" }),
            node("fetch", "core.call_tool", { tool: "github_list", input: { repo: "acme/app" } }),
          ]),
        },
        current: { graph: graphOf([node("old", "core.send_message", { text: "Bye bye." })]) },
        graphDiff: { added: ["when", "think", "fetch"], removed: ["old"], changed: [], edgesChanged: false },
      }),
    );
    const steps = await within(entry).findByRole("list", { name: "Steps" });
    const text = steps.textContent ?? "";
    for (const part of ["at: mon 07:30", "Then list the owners.", "More. More.", "tool: github_list", '"repo":"acme/app"', "agentId: agent-7"])
      expect(text).toContain(part);
    // The whole prompt, not a cut of it.
    expect(text).toContain(prompt.split("\n")[2]!);
    const removed = within(steps).getAllByRole("listitem").find((li) => li.textContent?.includes("Removed:"))!;
    expect(removed.querySelector(".line-diff__line--removed")).not.toBeNull();
    expect(removed).toHaveTextContent("text: Bye bye.");
  });

  it("shows the whole new text of an edited step when the diff is too large to compute", async () => {
    const lines = (word: string) => Array.from({ length: 600 }, (_, i) => `${word} ${i}`).join("\n");
    const { entry } = await open((row, update) =>
      update({
        payload: { ...row.payload, graph: graphOf([node("big", "core.send_message", { text: lines("new") })]) },
        current: { graph: graphOf([node("big", "core.send_message", { text: lines("old") })]) },
        graphDiff: { added: [], removed: [], changed: ["big"], edgesChanged: false },
      }),
    );
    const steps = await within(entry).findByRole("list", { name: "Steps" });
    expect(steps).toHaveTextContent("new 0");
    expect(steps).toHaveTextContent("new 599");
  });

  it("keeps unchanged steps behind a section that shows their settings", async () => {
    const { u, entry } = await open((row, update) =>
      update({
        payload: { ...row.payload, graph: graphOf([node("same", "core.send_message", { text: "Stays as is." }), node("new", "core.send_message", { text: "Fresh." })]) },
        current: { graph: graphOf([node("same", "core.send_message", { text: "Stays as is." })]) },
        graphDiff: { added: ["new"], removed: [], changed: [], edgesChanged: true },
      }),
    );
    const more = await within(entry).findByText(/Unchanged steps \(1\)/);
    await u.click(more);
    expect(within(entry).getByRole("list", { name: "Unchanged steps" })).toHaveTextContent("text: Stays as is.");
  });

  it("shows a step's policy, in an added step and in a policy-only edit", async () => {
    const policy = { retries: 3, timeoutMs: 9000 };
    const { entry } = await open((row, update) =>
      update({
        payload: {
          ...row.payload,
          graph: graphOf([
            node("tuned", "core.send_message", { text: "Same." }, { retries: 5 }),
            node("fresh", "core.send_message", { text: "New." }, policy),
          ]),
        },
        current: { graph: graphOf([node("tuned", "core.send_message", { text: "Same." }, { retries: 1 })]) },
        graphDiff: { added: ["fresh"], removed: [], changed: ["tuned"], edgesChanged: false },
      }),
    );
    const steps = await within(entry).findByRole("list", { name: "Steps" });
    const [tuned, fresh] = within(steps).getAllByRole("listitem");
    expect(tuned!.querySelector(".line-diff__line--removed")).toHaveTextContent('Policy: {"retries":1}');
    expect(tuned!.querySelector(".line-diff__line--added")).toHaveTextContent('Policy: {"retries":5}');
    expect(fresh).toHaveTextContent('Policy: {"retries":3,"timeoutMs":9000}');
  });

  it("lists connections with the port a branch leaves by, added and removed", async () => {
    const { entry } = await open((row, update) =>
      update({
        payload: {
          ...row.payload,
          graph: {
            nodes: [node("check", "core.branch", {}), node("yes", "core.send_message", {}), node("no", "core.send_message", {})],
            edges: [
              { id: "a", source: "check", target: "yes", sourcePort: "true" },
              { id: "b", source: "check", target: "no", sourcePort: "false" },
            ],
          },
        },
        current: { graph: { nodes: [node("check", "core.branch", {}), node("yes", "core.send_message", {})], edges: [{ id: "a", source: "check", target: "yes", sourcePort: "false" }] } },
        graphDiff: { added: ["no"], removed: [], changed: [], edgesChanged: true },
      }),
    );
    const links = await within(entry).findByRole("list", { name: "Connections" });
    const items = within(links).getAllByRole("listitem").map((li) => li.textContent);
    expect(items).toEqual([
      "−Removed: check → yes (false)",
      "+Added: check → yes (true)",
      "+Added: check → no (false)",
    ]);
  });

  it("warns and keeps Approve off when text of the proposal is hidden", async () => {
    const { entry } = await open((_row, update) => update({ redacted: true }));
    expect(await within(entry).findByText("Some text is hidden; this proposal can't be approved.")).toBeVisible();
    expect(within(entry).getByRole("button", { name: "Approve" })).toBeDisabled();
    expect(within(entry).getByRole("button", { name: "Reject" })).toBeEnabled();
  });

  it("reads a proposal whose steps carry no kind in flow order, trigger first", async () => {
    const bare = (id: string, type: string, config: Record<string, unknown>) => {
      const { kind: _kind, ...rest } = node(id, type, config);
      return rest;
    };
    const { entry } = await open((row, update) =>
      update({
        payload: {
          ...row.payload,
          graph: {
            nodes: [bare("say", "core.send_message", { text: "hi" }), bare("when", "core.schedule", { at: "daily 08:00" })],
            edges: [{ id: "e", source: "when", target: "say" }],
          },
        },
        current: { graph: graphOf([]) },
        graphDiff: { added: ["say", "when"], removed: [], changed: [], edgesChanged: true },
      }),
    );
    const steps = await within(entry).findByRole("list", { name: "Steps" });
    expect(within(steps).getAllByRole("listitem").map((li) => li.querySelector(".review-automation__name")?.textContent)).toEqual([
      "+Added: whencore.schedule",
      "+Added: saycore.send_message",
    ]);
  });
});
