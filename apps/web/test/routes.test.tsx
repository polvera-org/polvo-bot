import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { seed } from "../src/mock/fixtures";
import { SPACE } from "../src/mock/fixtures/ids";
import { T } from "../src/mock/types";
import { renderApp } from "./helpers";

/** First fixture row of `table` in the polvera space: detail routes need a real id. */
function first(table: string, key = "id"): string {
  const rows = (seed()[table] ?? []) as unknown as Record<string, unknown>[];
  const row = rows.find((r) => r.spaceId === SPACE.polvera);
  if (!row) throw new Error(`no ${table} fixture in polvera`);
  return String(row[key]);
}

async function expectView(path: string, heading?: string | RegExp) {
  const { container } = renderApp(path, { spaceId: SPACE.polvera });
  // Markdown bodies (skill detail) may hold their own h1; the page header is the first.
  const [h1] = await screen.findAllByRole("heading", { level: 1 }, { timeout: 3000 });
  if (heading) expect(h1).toHaveTextContent(heading);
  expect(screen.queryByText("This view couldn't load.")).toBeNull();
  // The frame is there: primary nav with the chat entry.
  expect(within(container).getAllByRole("link", { name: /chat/i }).length).toBeGreaterThan(0);
}

describe("route smoke tests (mock transport)", () => {
  it("chat home", () => expectView("/"));
  it("chat thread", () => expectView(`/chat/${first(T.sessions)}`));
  it("all chats", () => expectView("/chats", /chats/i));
  it("agents", () => expectView("/agents", "Agents"));
  it("agent detail", () => expectView(`/agents/${first(T.agents)}`));
  it("skills", () => expectView("/skills", "Skills"));
  it("skill detail", () => expectView(`/skills/${first(T.skills)}`));
  it("team", () => expectView("/team", "Team"));
  it("automations", () => expectView("/automations", "Automations"));
  it("automation detail", () => expectView(`/automations/${first(T.automations)}`));
  it("pages", () => expectView("/pages", "Pages"));
  it("page detail", () => expectView(`/pages/${first(T.pages, "name")}`));
  it("plugins", () => expectView("/plugins", "Plugins"));
  it("market", () => expectView("/market", "Market"));
  it("settings redirects to general", () => expectView("/settings", "General"));
  it("settings: workspaces", () => expectView("/settings/workspaces", "Workspaces"));
  it("settings: credentials", () => expectView("/settings/credentials", "Credentials"));

  it("unknown path keeps the frame and shows the route error", async () => {
    renderApp("/nope");
    expect(await screen.findByText("This view couldn't load.")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /agents/i }).length).toBeGreaterThan(0);
  });
});
