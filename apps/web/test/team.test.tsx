import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import type { MockServer } from "../src/mock";
import { OFFICE, type OfficeRow } from "../src/mock/domains/office";
import { AGENT, SPACE } from "../src/mock/fixtures/ids";
import { setActiveSpaceId } from "../src/state/activeSpace";
import type { Viewport } from "../src/lib/viewport";
import { mountApp, renderApp, startMockServer, stubViewport } from "./helpers";

const polvera = { spaceId: SPACE.polvera };

const api = (server: MockServer, path: string, init: RequestInit = {}, space = SPACE.polvera) =>
  server.fetch(`/api${path}`, {
    ...init,
    headers: { "x-space-id": space, "content-type": "application/json" },
  });

interface Line {
  id: string;
  fromAgentId: string;
  toAgentId: string;
  inUse?: boolean;
}
async function lines(server: MockServer, space = SPACE.polvera): Promise<Line[]> {
  return ((await (await api(server, "/team/edges", {}, space)).json()) as { items: Line[] }).items;
}
const has = (ls: Line[], from: string, to: string) =>
  ls.some((l) => l.fromAgentId === from && l.toAgentId === to);

/**
 * The team screen with the office's pretend runs (`fixtures/office.ts`) stopped: the screen
 * tests below start from a calm team, where no line is in use.
 */
function calmTeam(path: string, opts: { spaceId: string; viewport?: Viewport }) {
  const server = startMockServer();
  server.db.table<OfficeRow>(OFFICE).remove(opts.spaceId);
  if (opts.viewport) stubViewport(opts.viewport);
  setActiveSpaceId(opts.spaceId);
  return { ...mountApp(path), server };
}

const member = (name: string) => screen.findByRole("button", { name: new RegExp(`^${name}\\.`) });

describe("team: the mock API", () => {
  it("replaces the whole set, keeps the ids of lines that stay, and refuses a circle", async () => {
    const { server } = calmTeam("/team", polvera);
    const before = await lines(server);
    const keep = before.find((l) => l.toAgentId === AGENT.polResearch)!;
    const res = await api(server, "/team/edges", {
      method: "PUT",
      body: JSON.stringify({
        lines: [
          { fromAgentId: AGENT.polLesson, toAgentId: AGENT.polResearch },
          { fromAgentId: AGENT.polZine, toAgentId: AGENT.polLesson },
        ],
      }),
    });
    expect(res.status).toBe(200);
    const after = await lines(server);
    expect(after).toHaveLength(2);
    expect(after.find((l) => l.toAgentId === AGENT.polResearch)!.id).toBe(keep.id);

    const loop = await api(server, "/team/edges", {
      method: "PUT",
      body: JSON.stringify({
        lines: [
          { fromAgentId: AGENT.polLesson, toAgentId: AGENT.polResearch },
          { fromAgentId: AGENT.polResearch, toAgentId: AGENT.polLesson },
        ],
      }),
    });
    expect(loop.status).toBe(400);
    const body = (await loop.json()) as { error: { message: string; details: { reason: string } } };
    expect(body.error.details.reason).toBe("loop");
    expect(body.error.message).toMatch(/circle/);
  });

  it("refuses to remove a line while the helper works on it", async () => {
    const { server } = renderApp("/team", polvera);
    await api(server, "/team/demo", {
      method: "POST",
      body: JSON.stringify({
        scenario: "busy",
        fromAgentId: AGENT.polLesson,
        toAgentId: AGENT.polResearch,
      }),
    });
    const busy = (await lines(server)).find((l) => l.inUse)!;
    expect(busy.toAgentId).toBe(AGENT.polResearch);
    const res = await api(server, `/team/edges/${busy.id}`, { method: "DELETE" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { message: string } }).error.message).toBe(
      "Researcher is working on something Lesson Writer handed over. Try again when it is done.",
    );
  });

  it("suggests the catalog's team once the ready-made agents are in the space", async () => {
    const { server } = renderApp("/team", polvera);
    const none = (await (await api(server, "/team/suggested")).json()) as { lines: unknown[] };
    expect(none.lines).toHaveLength(0);
    await api(server, "/team/demo", {
      method: "POST",
      body: JSON.stringify({ scenario: "ready-made" }),
    });
    const some = (await (await api(server, "/team/suggested")).json()) as {
      lines: { why: string }[];
    };
    // Hub and spoke: one line from the main agent to each of the other eight.
    expect(some.lines).toHaveLength(8);
    expect(some.lines[0]!.why).toBe(
      "The main agent asks the architect for a design before a big job.",
    );
  });
});

describe("team: the screen", () => {
  it("draws the team with the owner on top and says who can ask whom", async () => {
    calmTeam("/team", polvera);
    expect(
      await screen.findByRole("heading", { level: 1, name: "Who can ask whom" }),
    ).toBeInTheDocument();
    const lesson = await member("Lesson Writer");
    expect(lesson).toHaveAccessibleName(
      /Lesson Writer can ask Researcher and Reviewer for help\. No other agent asks Lesson Writer/,
    );
    const reviewer = await member("Reviewer");
    expect(reviewer).toHaveAccessibleName(
      /Lesson Writer and Researcher can ask Reviewer\. Not in your chats\./,
    );
    expect(reviewer).toHaveTextContent("helper only");
    expect(screen.getByText("You")).toBeInTheDocument();
    // The text alternative of the picture.
    expect(screen.getByRole("list", { name: "Who can ask whom, in words" })).toHaveTextContent(
      "Zine Editor doesn't ask anyone for help yet.",
    );
    // Words the owner would not use never show.
    expect(document.body.textContent).not.toMatch(/\b(edge|node|graph)s?\b/i);
  });

  it("adds a helper from the picker in one tap, and Undo takes it back", async () => {
    const user = userEvent.setup();
    const { server } = calmTeam("/team", polvera);
    await user.click(await member("Zine Editor"));
    const sheet = await screen.findByRole("dialog", { name: "Zine Editor" });
    expect(
      within(sheet).getByText("Zine Editor doesn't ask anyone for help yet."),
    ).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: /Add a helper/ }));
    const picker = await screen.findByRole("dialog", { name: "Who can Zine Editor ask?" });
    const researcher = within(picker).getByRole("button", { name: /Researcher/ });
    expect(researcher).toHaveAttribute("aria-pressed", "false");
    await user.click(researcher);
    await waitFor(async () =>
      expect(has(await lines(server), AGENT.polZine, AGENT.polResearch)).toBe(true),
    );
    expect(await screen.findByText("Zine Editor can now ask Researcher.")).toBeInTheDocument();
    expect(within(picker).getByRole("button", { name: /Researcher/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(async () =>
      expect(has(await lines(server), AGENT.polZine, AGENT.polResearch)).toBe(false),
    );
  });

  it("removes a helper from the agent's sheet", async () => {
    const user = userEvent.setup();
    const { server } = calmTeam("/team", polvera);
    await user.click(await member("Lesson Writer"));
    const sheet = await screen.findByRole("dialog", { name: "Lesson Writer" });
    await user.click(
      within(sheet).getByRole("button", { name: "Stop Lesson Writer asking Reviewer" }),
    );
    await waitFor(async () =>
      expect(has(await lines(server), AGENT.polLesson, AGENT.polReview)).toBe(false),
    );
    expect(
      await screen.findByText("Lesson Writer can no longer ask Reviewer."),
    ).toBeInTheDocument();
  });

  it("refuses kindly what would make a circle", async () => {
    const user = userEvent.setup();
    calmTeam("/team", polvera);
    await user.click(await member("Reviewer"));
    await user.click(
      within(await screen.findByRole("dialog", { name: "Reviewer" })).getByRole("button", {
        name: /Add a helper/,
      }),
    );
    const picker = await screen.findByRole("dialog", { name: "Who can Reviewer ask?" });
    const lesson = within(picker).getByRole("button", { name: /Lesson Writer/ });
    expect(lesson).toHaveAttribute("aria-disabled", "true");
    expect(lesson).toHaveTextContent(
      "Lesson Writer can already ask Reviewer. That would let them pass work in a circle.",
    );
  });

  it("refuses to remove a helper at work, and says why", async () => {
    const user = userEvent.setup();
    const { server } = calmTeam("/team", polvera);
    await api(server, "/team/demo", {
      method: "POST",
      body: JSON.stringify({
        scenario: "busy",
        fromAgentId: AGENT.polLesson,
        toAgentId: AGENT.polResearch,
      }),
    });
    expect(await member("Researcher")).toHaveTextContent("for Lesson Writer");
    await user.click(await member("Lesson Writer"));
    const sheet = await screen.findByRole("dialog", { name: "Lesson Writer" });
    expect(within(sheet).getByText("Working on a task from Lesson Writer")).toBeInTheDocument();
    await user.click(
      within(sheet).getByRole("button", { name: "Stop Lesson Writer asking Researcher" }),
    );
    expect(
      await screen.findByText(
        "Researcher is working on something Lesson Writer handed over. You can change this once it's done.",
      ),
    ).toBeInTheDocument();
    expect(has(await lines(server), AGENT.polLesson, AGENT.polResearch)).toBe(true);
  });

  it("shows the suggested team before applying it", async () => {
    const user = userEvent.setup();
    const { server } = calmTeam("/team", polvera);
    await api(server, "/team/demo", {
      method: "POST",
      body: JSON.stringify({ scenario: "ready-made" }),
    });
    await user.click(await screen.findByRole("button", { name: "See it" }));
    const sheet = await screen.findByRole("dialog", { name: "The suggested team" });
    expect(
      within(sheet).getByText(
        "The main agent asks the researcher to look something up or check a fact.",
      ),
    ).toBeInTheDocument();
    expect(within(sheet).getByText(/This adds 8 helpers/)).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Use the suggested team" }));
    await waitFor(async () => expect(await lines(server)).toHaveLength(11));
    expect(await screen.findByText("Your team now works the suggested way.")).toBeInTheDocument();
  });

  it("clears everything only after asking", async () => {
    const user = userEvent.setup();
    const { server } = calmTeam("/team", polvera);
    await user.click(await screen.findByRole("button", { name: "More for the team" }));
    await user.click(await screen.findByRole("menuitem", { name: /Clear all/ }));
    const dialog = await screen.findByRole("dialog", { name: "Clear who can ask whom?" });
    expect(await lines(server)).toHaveLength(3);
    await user.click(within(dialog).getByRole("button", { name: "Clear all" }));
    await waitFor(async () => expect(await lines(server)).toHaveLength(0));
    expect(await screen.findByText("Nobody hands work to anyone yet")).toBeInTheDocument();
  });

  it("is reachable by keyboard: Tab to an agent, Enter opens it", async () => {
    const user = userEvent.setup();
    calmTeam("/team", polvera);
    const zine = await member("Zine Editor");
    zine.focus();
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("dialog", { name: "Zine Editor" })).toBeInTheDocument();
  });

  it("opens one agent straight from a link (?agent=)", async () => {
    calmTeam(`/team?agent=${AGENT.polResearch}`, polvera);
    const sheet = await screen.findByRole("dialog", { name: "Researcher" });
    expect(within(sheet).getByText("Researcher can ask Reviewer for help.")).toBeInTheDocument();
  });

  it("keeps the picture on a phone, with the list one tap away and the same one-tap change", async () => {
    const user = userEvent.setup();
    calmTeam("/team", { ...polvera, viewport: "phone" });
    // The picture is the phone's view too: every agent is a button that says who it can ask.
    const picture = await screen.findByRole("region", { name: "Team picture" });
    expect(
      within(picture).getByRole("button", { name: /^Lesson Writer\. Lesson Writer can ask/ }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "List" }));
    const list = await screen.findByRole("region", { name: "Your team" });
    const lesson = within(list).getByRole("button", { name: /Lesson Writer/ });
    expect(lesson).toHaveTextContent("Can ask");
    expect(lesson).toHaveTextContent("Researcher, Reviewer");
    expect(screen.queryByRole("region", { name: "Team picture" })).toBeNull();
    await user.click(lesson);
    expect(await screen.findByRole("dialog", { name: "Lesson Writer" })).toBeInTheDocument();
  });

  it("draws what each agent is doing on the picture: a hand-off, and its own state", async () => {
    const { server } = calmTeam("/team", polvera);
    await api(server, "/team/demo", {
      method: "POST",
      body: JSON.stringify({
        scenario: "busy",
        fromAgentId: AGENT.polLesson,
        toAgentId: AGENT.polResearch,
      }),
    });
    const researcher = await member("Researcher");
    await waitFor(() => expect(researcher).toHaveAttribute("data-state", "working"));
    expect(researcher).toHaveAccessibleName(/Working for Lesson Writer right now\./);
    // Its octopus wears the state as well: the same face on every screen.
    expect(researcher.querySelector(".polvo-agent-avatar")).toHaveAttribute(
      "data-state",
      "working",
    );
  });
});

describe("team: few agents", () => {
  it("says so warmly with one agent", async () => {
    const server = startMockServer();
    for (const id of [AGENT.mavuBuilder, AGENT.mavuReviewer])
      await api(server, `/agents/${id}`, { method: "DELETE" }, SPACE.mavu);
    setActiveSpaceId(SPACE.mavu);
    mountApp("/team");
    expect(await screen.findByText("Release Manager is on its own for now")).toBeInTheDocument();
  });

  it("with no agents, leads to making one", async () => {
    const user = userEvent.setup();
    const server = startMockServer();
    for (const id of [AGENT.mavuBuilder, AGENT.mavuReviewer, AGENT.mavuRelease])
      await api(server, `/agents/${id}`, { method: "DELETE" }, SPACE.mavu);
    setActiveSpaceId(SPACE.mavu);
    const { router } = mountApp("/team");
    const empty = (await screen.findByText("No agents yet")).closest<HTMLElement>(".polvo-empty")!;
    expect(screen.queryByRole("button", { name: "Add a helper" })).toBeNull();
    await user.click(within(empty).getByRole("button", { name: "New agent" }));
    expect(router.state.location.pathname).toBe("/agents/new");
  });
});
