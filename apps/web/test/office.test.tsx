import { officeSchema } from "@polvo/shared";
import { getConfig, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { OFFICE_REFRESH_MS, type Agent, type DelegationEdge, type OfficeDto } from "../src/api";
import { spaceKey } from "../src/api/queryClient";
import { OFFICE_UNREAD } from "../src/routes/office/OfficePage";
import type { MockServer } from "../src/mock";
import { OFFICE, type OfficeRow } from "../src/mock/domains/office";
import { CHILD_CHAT } from "../src/mock/fixtures/orchestration";
import { AGENT, SPACE, threadOf } from "../src/mock/fixtures/ids";
import { T, type RunRow, type SessionRow, type ThreadRow } from "../src/mock/types";
import { buildTeam, forSentence, forWord, memberNow, type Asker } from "../src/routes/team/model";
import { TeamPicture } from "../src/routes/team/TeamPicture";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { mountApp, renderApp, startMockServer } from "./helpers";

const polvera = { spaceId: SPACE.polvera };

// ---- the model: who an agent works for, in words ----------------------------------------------

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const NAMES = ["", "Polvo", "Juno", "Quill", "Scout", "Bram", "Noor"];
const agent = (n: number): Agent =>
  ({
    id: id(n),
    name: NAMES[n]!,
    slug: NAMES[n]!.toLowerCase(),
    job: "",
    avatarSeed: null,
    directChat: true,
  }) as Agent;
const edge = (a: number, b: number, inUse = false): DelegationEdge => ({
  id: `e-${a}-${b}`,
  fromAgentId: id(a),
  toAgentId: id(b),
  createdAt: "2026-01-01T00:00:00.000Z",
  inUse,
});
const ag = (n: number): Asker => ({ kind: "agent", id: id(n), name: NAMES[n]! });
const you: Asker = { kind: "owner", id: null, name: "you" };
const capacity = { max: 6, running: 3, queued: 2 };

describe("office: the words", () => {
  it("lists who an agent works for: one, two, more, and you", () => {
    expect(forWord([ag(1)])).toBe("for Polvo");
    expect(forWord([ag(1), ag(2)])).toBe("for Polvo, Juno");
    expect(forWord([ag(1), ag(2), ag(4)])).toBe("for Polvo, Juno +1");
    expect(forWord([ag(1), ag(2), ag(4), ag(5)])).toBe("for Polvo, Juno +2");
    expect(forWord([you, ag(1)])).toBe("for you, Polvo");
    // Alone, a run you started says only "Working".
    expect(forWord([you])).toBeNull();
    expect(forWord([])).toBeNull();
    expect(forSentence([ag(1), ag(2)])).toBe("Working for Polvo and Juno right now.");
    expect(forSentence([you, ag(1), ag(2)])).toBe("Working for you, Polvo and Juno right now.");
  });

  it("reads the office: several askers, you first, the lines they use lit", () => {
    const office: OfficeDto = {
      capacity,
      agents: [
        {
          agentId: id(3),
          running: 3,
          waiting: 1,
          workingFor: [
            { kind: "agent", agentId: id(2), name: "Juno" },
            { kind: "agent", agentId: id(1), name: "Polvo" },
            { kind: "owner", agentId: null, name: "Sam" },
          ],
        },
        {
          agentId: id(1),
          running: 1,
          waiting: 0,
          workingFor: [{ kind: "owner", agentId: null, name: "Sam" }],
        },
        { agentId: id(4), running: 0, waiting: 2, workingFor: [] },
      ],
    };
    const t = buildTeam([1, 2, 3, 4].map(agent), [edge(1, 3), edge(2, 3), edge(1, 4)], office);
    expect(t.workingFor(id(3)).map((a) => a.name)).toEqual(["you", "Juno", "Polvo"]);
    expect(t.inUse(id(1), id(3))).toBe(true);
    expect(t.inUse(id(2), id(3))).toBe(true);
    expect(t.inUse(id(1), id(4))).toBe(false);
    expect(t.runsOf(id(3))).toEqual({ running: 3, waiting: 1 });

    const quill = memberNow(t, t.byId.get(id(3))!);
    expect(quill).toMatchObject({ state: "working", word: "for you, Juno +1", tone: "working" });
    expect(quill.sentence).toBe(
      "Working for you, Juno and Polvo right now. 1 more waits for a free place.",
    );
    expect(memberNow(t, t.byId.get(id(1))!)).toMatchObject({ state: "working", word: "Working" });
    // Your own run that needs your OK says so, not "Working".
    expect(
      memberNow(t, t.byId.get(id(1))!, { state: "needs-you", line: "Needs your OK" }).word,
    ).toBe("Needs you");
    expect(memberNow(t, t.byId.get(id(4))!)).toMatchObject({
      word: "Waiting",
      tone: "quiet",
      sentence: "2 runs wait for a free place.",
    });
  });

  it("a run in a child chat counts: the lead's line lights and the helper works for it", () => {
    // The edge alone knows nothing (`inUse: false`); the office says Scout runs for Polvo.
    const office: OfficeDto = {
      capacity,
      agents: [
        {
          agentId: id(4),
          running: 1,
          waiting: 0,
          workingFor: [{ kind: "agent", agentId: id(1), name: "Polvo" }],
        },
      ],
    };
    const t = buildTeam([agent(1), agent(4)], [edge(1, 4)], office);
    expect(t.inUse(id(1), id(4))).toBe(true);
    expect(memberNow(t, t.byId.get(id(4))!)).toMatchObject({
      state: "working",
      word: "for Polvo",
    });
  });
});

// ---- the picture, read-only ---------------------------------------------------------------------

function picture(office: OfficeDto, onOpen = vi.fn(), onConnect = vi.fn()) {
  const t = buildTeam([1, 3, 4].map(agent), [edge(1, 3), edge(1, 4)], office);
  render(<TeamPicture team={t} readOnly onOpen={onOpen} onConnect={onConnect} />);
  return { onOpen, onConnect };
}
const member = (name: string) => screen.findByRole("button", { name: new RegExp(`^${name}\\.`) });

describe("office: the picture", () => {
  const office: OfficeDto = {
    capacity,
    agents: [
      {
        agentId: id(3),
        running: 3,
        waiting: 0,
        workingFor: [{ kind: "agent", agentId: id(1), name: "Polvo" }],
      },
      {
        agentId: id(4),
        running: 1,
        waiting: 0,
        workingFor: [{ kind: "agent", agentId: id(1), name: "Polvo" }],
      },
    ],
  };

  it("prints how many runs at once only from two", async () => {
    picture(office);
    const quill = await member("Quill");
    expect(within(quill).getByTestId("run-count")).toHaveTextContent("×3");
    expect(quill).toHaveAccessibleName(/^Quill\. 3 runs at once\./);
    expect(within(await member("Scout")).queryByTestId("run-count")).toBeNull();
    expect(within(await member("Polvo")).queryByTestId("run-count")).toBeNull();
  });

  it("lights the lines in use", () => {
    picture(office);
    expect(document.querySelectorAll(".team-line[data-busy]")).toHaveLength(2);
  });

  it("is read-only: a drag connects nothing, a tap opens", async () => {
    const user = userEvent.setup();
    const { onOpen, onConnect } = picture(office);
    const scout = await member("Scout");
    const quill = await member("Quill");
    await user.pointer([
      { keys: "[MouseLeft>]", target: scout, coords: { clientX: 10, clientY: 10 } },
      { target: quill, coords: { clientX: 200, clientY: 10 } },
      { keys: "[/MouseLeft]", target: quill, coords: { clientX: 200, clientY: 10 } },
    ]);
    expect(onConnect).not.toHaveBeenCalled();
    expect(document.querySelector(".team-picture")).toHaveAttribute("data-read-only");
    onOpen.mockClear();
    await user.click(scout);
    expect(onOpen).toHaveBeenCalledWith(id(4));
  });
});

// ---- the sidebar line ---------------------------------------------------------------------------

describe("office: the sidebar line", () => {
  const setCapacity = (server: MockServer, row: { running: number; max: number; queued: number }) =>
    server.db.table<{ id: string }>("capacity").update("capacity", row as never);

  it("says how many run, in words only, with no Home and no limit", async () => {
    renderApp("/", polvera);
    const meter = await screen.findByTestId("slot-meter");
    expect(meter).toHaveTextContent(/^5 running · 2 waiting$/);
    expect(meter).not.toHaveTextContent(/home|out of/i);
    expect(within(meter).getByRole("status")).toHaveAccessibleName(
      "Run slots: 5 running · 2 waiting",
    );
    expect(within(meter).queryByRole("link")).toBeNull();
    expect(meter.className).not.toContain("slot-meter--full");
    expect(within(meter).queryByRole("button")).toBeNull();
  });

  it("says nothing while no run goes", async () => {
    const { server } = renderApp("/", polvera);
    await screen.findByTestId("slot-meter");
    setCapacity(server, { running: 0, max: 6, queued: 0 });
    await waitFor(() => expect(screen.queryByTestId("slot-meter")).toBeNull(), { timeout: 7000 });
  }, 10000);

  it("at the limit turns to the warning colour and the info button explains it, on hover and focus", async () => {
    const { server } = renderApp("/", polvera);
    await screen.findByTestId("slot-meter");
    setCapacity(server, { running: 6, max: 6, queued: 2 });
    await waitFor(() => expect(screen.getByTestId("slot-meter")).toHaveTextContent("6 running"), {
      timeout: 7000,
    });
    const meter = screen.getByTestId("slot-meter");
    expect(meter.className).toContain("slot-meter--full");
    const info = within(meter).getByRole("button", { name: "About the run limit" });
    expect(info).not.toHaveAttribute("title");
    const hint =
      "This instance runs at most 6 agent runs at a time. New runs wait for a free slot.";
    const u = userEvent.setup();
    await u.hover(info);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(hint);
    expect(info).toHaveAccessibleDescription(hint);
    await u.unhover(info);
    expect(screen.queryByRole("tooltip")).toBeNull();
    await u.tab();
    while (document.activeElement !== info) await u.tab();
    expect(await screen.findByRole("tooltip")).toHaveTextContent(hint);
    await u.keyboard("{Escape}");
    expect(screen.queryByRole("tooltip")).toBeNull();
  }, 15000);

  it("keeps waiting after running, and shows it even when nothing runs", async () => {
    const { server } = renderApp("/", polvera);
    await screen.findByTestId("slot-meter");
    setCapacity(server, { running: 5, max: 6, queued: 2 });
    await waitFor(
      () => expect(screen.getByTestId("slot-meter")).toHaveTextContent(/^5 running · 2 waiting$/),
      { timeout: 7000 },
    );
    setCapacity(server, { running: 0, max: 6, queued: 1 });
    await waitFor(
      () => expect(screen.getByTestId("slot-meter")).toHaveTextContent(/^0 running · 1 waiting$/),
      { timeout: 7000 },
    );
  }, 20000);

  it("leaves out waiting when nothing waits", async () => {
    const { server } = renderApp("/", polvera);
    await screen.findByTestId("slot-meter");
    setCapacity(server, { running: 5, max: 6, queued: 0 });
    await waitFor(() => expect(screen.getByTestId("slot-meter")).toHaveTextContent(/^5 running$/), {
      timeout: 7000,
    });
    expect(screen.getByTestId("slot-meter")).not.toHaveTextContent("waiting");
  }, 15000);

  it("on a phone the Home link is marked while the office is open", async () => {
    renderApp("/office", { ...polvera, viewport: "phone" });
    const meter = await screen.findByTestId("slot-meter");
    expect(within(meter).getByRole("link", { name: "Home" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("on a phone the office is a house link named Home, beside the words, and stays at 0 runs", async () => {
    const { router, server } = renderApp("/", { ...polvera, viewport: "phone" });
    const meter = await screen.findByTestId("slot-meter");
    expect(meter).toHaveTextContent(/^5 running · 2 waiting$/);
    await userEvent.setup().click(within(meter).getByRole("link", { name: "Home" }));
    expect(router.state.location.pathname).toBe("/office");
    setCapacity(server, { running: 0, max: 6, queued: 0 });
    await waitFor(() => expect(screen.getByTestId("slot-meter")).not.toHaveTextContent(/running/), {
      timeout: 7000,
    });
    expect(
      within(screen.getByTestId("slot-meter")).getByRole("link", { name: "Home" }),
    ).toBeInTheDocument();
  }, 20000);
});

// ---- the page, on the mock ----------------------------------------------------------------------

/** End every run of `agentId` except those in `keep` (thread ids), so only those stay live. */
function onlyRunsIn(server: MockServer, agentId: string, keep: string[]) {
  const threads = server.db.table<ThreadRow>(T.threads).where(() => true);
  const kept = new Set(threads.filter((t) => keep.includes(t.id)).map((t) => t.currentSessionId));
  const sessions = server.db
    .table<SessionRow>(T.sessions)
    .where((s) => s.agentId === agentId && !kept.has(s.id));
  const ids = new Set(sessions.map((s) => s.id));
  const runs = server.db.table<RunRow>(T.runs);
  for (const r of runs.where(
    (x) => ids.has(x.sessionId) && (x.status === "running" || x.status === "queued"),
  ))
    runs.update(r.id, { status: "succeeded" });
}

describe("office: the page", () => {
  it("draws the team live, read-only, under the machine's line", async () => {
    renderApp("/office", { ...polvera, resume: false });
    expect(await screen.findByRole("heading", { level: 1, name: "Home" })).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId("office-line")).toHaveTextContent("5 of 6 running · 2 waiting"),
    );
    const reviewer = await member("Reviewer");
    await waitFor(() => expect(within(reviewer).getByTestId("run-count")).toHaveTextContent("×3"));
    expect(reviewer).toHaveTextContent("for Lesson Writer, Researcher");
    expect(reviewer).toHaveAttribute("data-state", "working");
    expect(await member("Zine Editor")).toHaveTextContent("Waiting");
    // Nothing to change here: no helper to add, no sheet.
    expect(screen.queryByRole("button", { name: "Add a helper" })).toBeNull();
  });

  it("the picture follows the poll: a new answer changes the run count on screen", async () => {
    const { server } = renderApp("/office", { ...polvera, resume: false });
    const reviewer = await member("Reviewer");
    await waitFor(() => expect(within(reviewer).getByTestId("run-count")).toHaveTextContent("×3"));
    const offices = server.db.table<OfficeRow>(OFFICE);
    const row = offices.get(SPACE.polvera)!;
    offices.update(SPACE.polvera, {
      agents: row.agents.map((a) => (a.agentId === AGENT.polReview ? { ...a, running: 2 } : a)),
    });
    // The next answer comes with the next poll, up to OFFICE_REFRESH_MS from now.
    await waitFor(() => expect(within(reviewer).getByTestId("run-count")).toHaveTextContent("×2"), {
      timeout: getConfig().asyncUtilTimeout + OFFICE_REFRESH_MS,
    });
  });

  it("a tap opens that agent's main chat", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/office", { ...polvera, resume: false });
    await user.click(await member("Zine Editor"));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/chat/${threadOf(AGENT.polZine)}`),
    );
  });

  it("works at phone width", async () => {
    renderApp("/office", { ...polvera, viewport: "phone", resume: false });
    expect(await member("Reviewer")).toBeInTheDocument();
  });

  it("is a root: the menu opens the drawer on a phone and there is no back arrow", async () => {
    renderApp("/office", { ...polvera, viewport: "phone", resume: false });
    await member("Reviewer");
    const main = within(screen.getByRole("main"));
    expect(main.getByRole("button", { name: /^Open navigation/ })).toBeInTheDocument();
    expect(main.queryByRole("button", { name: /^Back/ })).toBeNull();
  });

  it("on a desktop it has no menu button and no back arrow either", async () => {
    renderApp("/office", { ...polvera, resume: false });
    await member("Reviewer");
    expect(screen.queryByRole("button", { name: /^Open navigation/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Back/ })).toBeNull();
  });
});

describe("team: runs in a child chat", () => {
  it("an agent whose only run is in a child chat works for the lead, on /team too", async () => {
    // No pretend runs, and Researcher's only run is the child chat Lesson Writer spawned.
    const server = startMockServer({ resume: false });
    server.db.table<OfficeRow>(OFFICE).remove(SPACE.polvera);
    onlyRunsIn(server, AGENT.polResearch, [CHILD_CHAT.running]);
    setActiveSpaceId(SPACE.polvera);
    mountApp("/team");
    const researcher = await member("Researcher");
    await waitFor(() => expect(researcher).toHaveAttribute("data-state", "working"));
    expect(researcher).toHaveTextContent("for Lesson Writer");
    expect(researcher).toHaveAccessibleName(/Working for Lesson Writer right now\./);
    expect(document.querySelectorAll(".team-line[data-busy]").length).toBeGreaterThan(0);
  });
});

// ---- the wire: the API's answer, the mock's, a failure, the poll --------------------------------

/**
 * `GET /api/office` as `apps/api/src/modules/office/office.routes.ts` sends it: agents by id, the
 * owner as "you" first then askers by name, waiting runs naming who they are for too, and a
 * routine's run counted but listed for nobody (Bram).
 */
const SERVER_BODY = JSON.stringify({
  agents: [
    {
      agentId: id(1),
      running: 1,
      waiting: 0,
      workingFor: [{ kind: "owner", agentId: null, name: "you" }],
    },
    {
      agentId: id(3),
      running: 2,
      waiting: 1,
      workingFor: [
        { kind: "owner", agentId: null, name: "you" },
        { kind: "agent", agentId: id(2), name: "Juno" },
        { kind: "agent", agentId: id(1), name: "Polvo" },
      ],
    },
    {
      agentId: id(4),
      running: 0,
      waiting: 1,
      workingFor: [{ kind: "agent", agentId: id(1), name: "Polvo" }],
    },
    { agentId: id(5), running: 1, waiting: 0, workingFor: [] },
  ],
  capacity: { max: 6, running: 4, queued: 2 },
});

const getOfficeFrom = async (server: MockServer): Promise<unknown> =>
  (await server.fetch("/api/office", { headers: { "x-space-id": SPACE.polvera } })).json();

describe("office: the wire", () => {
  it("parses the server's answer with the shared schema, and the screen reads it", () => {
    const office: OfficeDto = officeSchema.parse(JSON.parse(SERVER_BODY));
    const t = buildTeam([1, 2, 3, 4, 5].map(agent), [edge(1, 3), edge(2, 3), edge(1, 4)], office);
    expect(t.workingFor(id(3)).map((a) => a.name)).toEqual(["you", "Juno", "Polvo"]);
    expect(t.runsOf(id(3))).toEqual({ running: 2, waiting: 1 });
    expect(t.inUse(id(1), id(3))).toBe(true);
    // Scout only waits: its line is not in use yet and it works for nobody yet.
    expect(t.inUse(id(1), id(4))).toBe(false);
    expect(memberNow(t, t.byId.get(id(4))!)).toMatchObject({ word: "Waiting" });
    // A routine's run: working, for nobody named.
    expect(memberNow(t, t.byId.get(id(5))!)).toMatchObject({ state: "working", word: "Working" });
    expect(t.runsOf(id(2))).toEqual({ running: 0, waiting: 0 });
  });

  it("the schema refuses drift: another owner shape or capacity names", () => {
    const body = JSON.parse(SERVER_BODY) as { agents: unknown[]; capacity: unknown };
    expect(
      officeSchema.safeParse({
        ...body,
        agents: [{ agentId: id(1), running: 1, waiting: 0, workingFor: [{ kind: "you" }] }],
      }).success,
    ).toBe(false);
    expect(
      officeSchema.safeParse({ ...body, capacity: { slots: 6, busy: 4, waiting: 2 } }).success,
    ).toBe(false);
  });

  it("the mock answers the same shape, ordered and named as the API does", async () => {
    const server = startMockServer({ resume: false });
    const office = officeSchema.parse(await getOfficeFrom(server));
    const ids = office.agents.map((a) => a.agentId);
    expect(ids).toEqual([...ids].sort());
    const lesson = office.agents.find((a) => a.agentId === AGENT.polLesson)!;
    expect(lesson.workingFor[0]).toEqual({ kind: "owner", agentId: null, name: "you" });
    const reviewer = office.agents.find((a) => a.agentId === AGENT.polReview)!;
    const names = reviewer.workingFor.map((w) => w.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
  });

  it("when the office cannot be read, the team is still drawn with a quiet note", async () => {
    const { server } = renderApp("/office", { ...polvera, resume: false });
    const real = server.fetch;
    vi.spyOn(server, "fetch").mockImplementation((url, init) =>
      String(url).includes("/office")
        ? Promise.resolve(
            new Response(JSON.stringify({ error: { code: "internal", message: "down" } }), {
              status: 500,
              headers: { "content-type": "application/json" },
            }),
          )
        : real(url, init),
    );
    await waitFor(() => expect(screen.getByTestId("office-line")).toHaveTextContent(OFFICE_UNREAD));
    const reviewer = await member("Reviewer");
    // No live counts from the office: no "×3".
    expect(within(reviewer).queryByTestId("run-count")).toBeNull();
    expect(await member("Zine Editor")).toBeInTheDocument();
  });

  it("polls every 2 s, not in the background, on one key shared by every screen", async () => {
    const { queryClient } = renderApp("/office", { ...polvera, resume: false });
    await member("Reviewer");
    const queries = queryClient
      .getQueryCache()
      .findAll({ queryKey: spaceKey(SPACE.polvera, "office") });
    expect(queries).toHaveLength(1);
    const options = queries[0]!.observers[0]!.options;
    expect(options.refetchInterval).toBe(OFFICE_REFRESH_MS);
    expect(options.refetchIntervalInBackground).toBe(false);
    // The sidebar's numbers come along with each answer.
    expect(queryClient.getQueryData(["capacity"])).toEqual(
      (queries[0]!.state.data as OfficeDto).capacity,
    );
  });
});
