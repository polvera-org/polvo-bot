// An agent's own compaction target in the editor (#644): shown for a harness that takes one, with
// what an empty field stands for (the model's default and window); saved, cleared back to the
// model's default, refused outside 1 to 100, and kept by a draft written before the field.
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, expect, it, vi } from "vitest";

import { AGENT, SPACE } from "../src/mock/fixtures/ids";
import { T, type AgentRow } from "../src/mock/types";
import { draftKey } from "../src/routes/agents/editor/draftStore";
import {
  formFromAgent,
  inheritedCompactAt,
  parseCompactAt,
} from "../src/routes/agents/editor/form";
import { mountApp, renderApp, warmMarkdownEditor } from "./helpers";

beforeAll(warmMarkdownEditor);

const agentPath = `/agents/${AGENT.mavuBuilder}`;
const editPath = `${agentPath}/edit?focus=advanced`;
const label = "Compact at (% of the context window)";
const DEFAULT_HINT = "Empty: SubQ Savant 1.4's default, 40 % of its 4,000,000-token window.";

/** Mavu with crabagent on (SubQ) and its Builder on SubQ Savant 1.4, saved with `compactAtPct`. */
async function setup(compactAtPct: number | null, harness = "crabagent") {
  const { server } = renderApp("/", { spaceId: SPACE.mavu });
  const on = await server.fetch("/api/plugins/crabagent", {
    method: "PATCH",
    headers: { "x-space-id": SPACE.mavu, "content-type": "application/json" },
    body: JSON.stringify({ enabled: true, config: { provider: "subq" } }),
  });
  expect(on.status).toBe(200);
  const model = harness === "crabagent" ? "subq-savant-1.4" : null;
  const saved = server.db
    .table<AgentRow>(T.agents)
    .update(AGENT.mavuBuilder, { harness, model, compactAtPct })!;
  cleanup();
  const requests = vi.spyOn(server, "fetch");
  return { server, saved, requests, user: userEvent.setup() };
}

const patches = (requests: { mock: { calls: [unknown, RequestInit?][] } }) =>
  requests.mock.calls
    .filter(([, init]) => init?.method === "PATCH")
    .map(
      ([, init]) =>
        JSON.parse(typeof init?.body === "string" ? init.body : "null") as Record<string, unknown>,
    );

const field = () => screen.findByRole("textbox", { name: label });

it("reads a whole percent from 1 to 100, or empty for the model's default", () => {
  expect(parseCompactAt("")).toBeNull();
  expect(parseCompactAt(" 40 ")).toBe(40);
  expect(parseCompactAt("40%")).toBe(40);
  expect(parseCompactAt("1")).toBe(1);
  expect(parseCompactAt("100")).toBe(100);
  for (const bad of ["0", "101", "40.5", "-1", "forty"])
    expect(parseCompactAt(bad), bad).toBeUndefined();
});

it("says what an empty field stands for: the model's own target, or the one all share", () => {
  const program = {
    models: [
      { id: "a", name: "A", contextWindowTokens: 4_000_000, compactAtPct: 40 },
      { id: "b", name: "B", compactAtPct: 40 },
    ],
  };
  expect(inheritedCompactAt(program, "a")).toBe(
    "Empty: A's default, 40 % of its 4,000,000-token window.",
  );
  expect(inheritedCompactAt(program, "b")).toBe("Empty: B's default, 40 %.");
  expect(inheritedCompactAt(program, "")).toBe("Empty: the model's default, 40 %.");
  expect(
    inheritedCompactAt(
      { models: [...program.models, { id: "c", name: "C", compactAtPct: 60 }] },
      "",
    ),
  ).toBe("Empty: the default of the model it runs on.");
});

it("shows the model's default, and saves the agent's own target", async () => {
  const { server, requests, user } = await setup(null);
  const { router } = mountApp(editPath);
  const box = await field();
  expect(box).toHaveValue("");
  expect(box).toHaveAccessibleDescription(DEFAULT_HINT);
  await user.type(box, "25");
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(router.state.location.pathname).toBe(agentPath));
  expect(patches(requests)).toEqual([{ compactAtPct: 25 }]);
  expect(server.db.table<AgentRow>(T.agents).get(AGENT.mavuBuilder)?.compactAtPct).toBe(25);
});

it("clears a saved target back to the model's default", async () => {
  const { server, requests, user } = await setup(25);
  const { router } = mountApp(editPath);
  expect(await field()).toHaveValue("25");
  await user.click(screen.getByRole("button", { name: "Use the model's default" }));
  expect(await field()).toHaveValue("");
  expect(screen.queryByRole("button", { name: "Use the model's default" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Review 1 change" }));
  const sheet = await screen.findByRole("heading", { name: "Compacts at" });
  expect(sheet.closest("li") ?? sheet.parentElement!).toHaveTextContent(
    /25 % of the context window.*The model's default/,
  );
  await user.click(screen.getByRole("button", { name: "Back to editing" }));
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(router.state.location.pathname).toBe(agentPath));
  expect(patches(requests)).toEqual([{ compactAtPct: null }]);
  expect(server.db.table<AgentRow>(T.agents).get(AGENT.mavuBuilder)?.compactAtPct).toBeNull();
});

it.each(["0", "101", "40.5"])("refuses %s and sends nothing", async (typed) => {
  const { requests, user } = await setup(null);
  mountApp(editPath);
  await user.type(await field(), typed);
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  expect(
    await screen.findByText(
      "Use a whole number from 1 to 100, or leave it empty for the model's default.",
    ),
  ).toBeInTheDocument();
  expect(patches(requests)).toEqual([]);
});

it("is not offered for a harness that takes no target", async () => {
  await setup(null, "claude");
  mountApp(editPath);
  expect(await screen.findByText("What it may use")).toBeInTheDocument();
  expect(screen.queryByRole("textbox", { name: label })).toBeNull();
});

it("stays, with why it is not used, while one is saved on a harness that takes none, so it can be cleared", async () => {
  await setup(30, "claude");
  mountApp(editPath);
  expect(await field()).toHaveValue("30");
  const group = screen.getByRole("region", { name: /Long conversations/ });
  expect(
    within(group).getByText(/compacts on its own and takes no target, so this is not used/),
  ).toBeInTheDocument();
});

it("keeps the saved target when a draft from before the field is restored and saved", async () => {
  const { server, saved, requests, user } = await setup(30);
  const { compactAt: _dropped, ...older } = formFromAgent(saved);
  localStorage.setItem(
    draftKey(SPACE.mavu, saved.id),
    JSON.stringify({ baseUpdatedAt: saved.updatedAt, form: { ...older, job: "Builds more" } }),
  );
  const { router } = mountApp(editPath);
  expect(await screen.findByDisplayValue("Builds more")).toBeInTheDocument();
  expect(await field()).toHaveValue("30");
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(router.state.location.pathname).toBe(agentPath));
  expect(patches(requests)).toEqual([{ job: "Builds more" }]);
  expect(server.db.table<AgentRow>(T.agents).get(saved.id)?.compactAtPct).toBe(30);
});
