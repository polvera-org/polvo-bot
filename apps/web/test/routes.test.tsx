import { render, screen, within } from "@testing-library/react";
import { BrowserRouter } from "react-router";
import { describe, expect, it } from "vitest";

import { PageScaffold } from "../src/components/PageScaffold";
import { sidebarOf } from "../src/layout/sidebars";
import { seed } from "../src/mock/fixtures";
import { AGENT, SPACE, threadOf } from "../src/mock/fixtures/ids";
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
  renderApp(path, { spaceId: SPACE.polvera });
  // Markdown bodies (skill detail) may hold their own h1, hence "all".
  const h1s = await screen.findAllByRole(
    "heading",
    { level: 1, ...(heading ? { name: heading } : {}) },
    { timeout: 3000 },
  );
  expect(h1s.length).toBeGreaterThan(0);
  expect(screen.queryByText("This view couldn't load.")).toBeNull();
  // The frame is there: the sidebar (the place's own, else the chat list) and the strip with its
  // places, Home first.
  expect(
    screen.getByRole("complementary", { name: sidebarOf(path)?.label ?? "Chats" }),
  ).toBeInTheDocument();
  const dock = screen.getByRole("navigation", { name: "Main" });
  expect(
    within(dock)
      .getAllByRole("link")
      .map((l) => l.getAttribute("href")),
  ).toEqual(["/office", "/", "/review", "/automations", "/folders", "/github", "/settings"]);
}

const agent = AGENT.polZine;
const automation = () => first(T.automations);

/** Every route of the inventory in docs/design/ux.md, by the step that owns it. */
describe("route smoke tests (mock transport)", () => {
  // proto-chat
  it("home", () => expectView("/", "polvera"));
  it("thread", () => expectView(`/chat/${threadOf(agent)}`, "Zine Editor"));
  it("handed-off work", () =>
    expectView(`/chat/${threadOf(AGENT.polLesson)}/work/${first(T.sessions)}`));

  // ui-agent-profile, ui-agent-editor
  it("agents", () => expectView("/agents", "Agents"));
  it("agent profile", () => expectView(`/agents/${agent}`, "Zine Editor"));
  it("new agent", () => expectView("/agents/new", "New agent"));
  it("edit agent", () => expectView(`/agents/${agent}/edit`, /^Edit /));

  // ui-skills, ui-skill-editor
  it("skills", () => expectView("/skills", "Skills"));
  it("skill", () => expectView(`/skills/${first(T.skills)}`));
  it("new skill", () => expectView("/skills/new", "New skill"));
  it("edit skill", () => expectView(`/skills/${first(T.skills)}/edit`, /^Edit /));

  // ui-team, ui-plugins, ui-market
  it("team", () => expectView("/team", "Who can ask whom"));
  it("plugins", () => expectView("/plugins", "Plugins"));
  it("plugin", () => expectView("/plugins/claude"));
  it("marketplace listing", () => expectView("/plugins/catalog/some-entry"));

  // ui-automations, ui-automation-editor
  it("automations", () => expectView("/automations", "Automations"));
  it("automation", () => expectView(`/automations/${automation()}`));
  it("automation run", () => expectView(`/automations/${automation()}/runs/some-run`, "Run"));
  it("new automation", () => expectView("/automations/new", "New automation"));
  it("edit automation", () => expectView(`/automations/${automation()}/edit`, /^Edit /));

  // Pages were removed (#620): an old link lands on the app's own "Not found".
  it("pages are gone", () => expectView("/pages", "Not found"));
  it("a page is gone", () => expectView("/pages/zine-001", "Not found"));

  // ui-settings
  it("settings home", () => expectView("/settings", "Settings"));
  it("settings: general", () => expectView("/settings/general", "General"));
  it("settings: spaces", () => expectView("/settings/spaces", "Spaces"));
  it("settings: workspaces", () => expectView("/settings/workspaces", "Folders"));
  it("settings: keys & logins", () => expectView("/settings/credentials", "Keys & logins"));
  it("settings: spending", () => expectView("/settings/budgets", "Spending"));
  it("settings: about", () => expectView("/settings/about", "About"));
  it("github", () => expectView("/github", "GitHub"));
  it("settings: updates", () => expectView("/settings/updates", "Updates"));
  it("settings: network and safety checks", () =>
    expectView("/settings/security", "Network and safety checks"));
  // The AI connection page is gone: its programs are the Harnesses on Plugins.
  it("settings: AI connection lands on Plugins", () => expectView("/settings/ai", "Plugins"));
  it("settings: your account", () => expectView("/settings/account", "Your account"));
  it("settings: advanced", () => expectView("/settings/advanced", "Advanced"));

  // web-proto (orchestration)
  it("review", () => expectView("/review", "Review"));
  it("one agent's chats", () => expectView(`/chats/${agent}`, "Chats with Zine Editor"));
  it("settings: helpers and merging", () =>
    expectView("/settings/leads", "Helpers and merging"));

  // calls-screen (voice calls): the mock's scripted call
  it("call", () => expectView(`/call/${agent}?thread=${threadOf(agent)}`, "Call with Zine Editor"));

  it("unknown path keeps the frame and offers the way home", () =>
    expectView("/nope", "Not found"));
});

/** The `Screen` the route draws, once its heading is there. */
async function screenOf(path: string, heading?: string | RegExp): Promise<HTMLElement> {
  renderApp(path, { spaceId: SPACE.polvera });
  const name = heading === undefined ? {} : { name: heading };
  const h1 = (await screen.findAllByRole("heading", { level: 1, ...name }, { timeout: 3000 }))[0];
  const section = h1?.closest<HTMLElement>(".polvo-screen");
  if (!section) throw new Error(`no screen around the heading of ${path}`);
  return section;
}

describe("column width", () => {
  // Every page of the Settings place takes the column that grows with the window.
  it.each([
    ["/settings", "Settings"],
    ["/settings/general", "General"],
    ["/settings/credentials", "Keys & logins"],
    ["/agents", "Agents"],
    ["/skills", "Skills"],
    ["/plugins", "Plugins"],
    ["/plugins/claude", /Claude Code/],
    [`/agents/${agent}/edit`, /^Edit /],
    ["/team", "Who can ask whom"],
    [`/skills/${first(T.skills)}`, undefined],
    ["/skills/new", "New skill"],
    // past the loading screen's "Edit skill", to the form's own "Edit <name>"
    [`/skills/${first(T.skills)}/edit`, /^Edit (?!skill$)/],
  ])("%s steps up with the window", async (path, heading) => {
    expect(await screenOf(path, heading)).toHaveClass("polvo-screen--stepped");
  });

  it("the chat thread steps up the same way", async () => {
    expect(await screenOf(`/chat/${threadOf(agent)}`, "Zine Editor")).toHaveClass(
      "polvo-screen--stepped",
    );
  });

  it("a page outside Settings keeps the reading column", async () => {
    expect(await screenOf("/automations", "Automations")).toHaveClass("polvo-screen--reading");
  });

  it("a Settings page that asks for its own width keeps it", async () => {
    window.history.replaceState(null, "", "/settings/general");
    render(
      <BrowserRouter>
        <PageScaffold title="Own width" width="wide">
          <input className="polvo-input" aria-label="Field" />
        </PageScaffold>
      </BrowserRouter>,
    );
    const page = screen.getByRole("heading", { level: 1, name: "Own width" }).closest(".polvo-screen");
    expect(page).toHaveClass("polvo-screen--wide");
    // the form cap belongs to the defaulted column only
    expect(page).not.toHaveClass("page-settings");
  });
});
