import type { RunEgressDto, SessionWorkDto, SpaceEgressDto } from "@polvo/shared";
import { ToastProvider } from "@polvo/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { createQueryClient } from "../src/api/queryClient";
import {
  checksStatus,
  hostPort,
  networkSummary,
  prStatus,
  refusalWords,
  workBranch,
  workPushed,
} from "../src/lib/work";
import { createMockServer, type MockServer } from "../src/mock";
import { spaceEgress, type RunEgressRow } from "../src/mock/domains/work";
import { rid } from "../src/mock/fixtures/chat";
import { SPACE } from "../src/mock/fixtures/ids";
import { CHAT } from "../src/mock/fixtures/orchestration";
import { NetworkSection } from "../src/routes/chat/Activity";
import { IsolationReportView, TrustedHostsView } from "../src/routes/settings/SecuritySettings";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { user } from "./chat-helpers";
import { mountApp, renderApp, startMockServer } from "./helpers";

/*
 * The agent's computer in the web (agent-computer design 8.5, 10): the read-only rows of a chat's
 * work on GitHub (in its Changes sheet), a run's Network section and Settings › Security, on the mock
 * (`mock/domains/work.ts`, fixtures in `mock/fixtures/work.ts`).
 */

const polvera = { spaceId: SPACE.polvera };

let server: MockServer | null = null;
afterEach(() => {
  server?.dispose();
  server = null;
  setActiveSpaceId(null);
});

const pr = (o: Partial<NonNullable<SessionWorkDto["pr"]>> = {}) => ({
  number: 42,
  url: "https://github.com/o/r/pull/42",
  state: "open" as const,
  draft: false,
  title: "Fix login timeout",
  base: "main",
  ...o,
});

describe("work words", () => {
  it("names the branch, where it goes and what is not pushed yet", () => {
    expect(workBranch({ remoteBranch: "polvo/login-timeout", pr: pr() })).toBe(
      "polvo/login-timeout → main",
    );
    expect(workBranch({ remoteBranch: "polvo/x", pr: null })).toBe("polvo/x");
    expect(workBranch({ remoteBranch: null, pr: null })).toBeNull();
    expect(workPushed({ remoteBranch: "polvo/x", unpushed: 1 })).toBe(
      "On GitHub · 1 commit not pushed yet",
    );
    expect(workPushed({ remoteBranch: "polvo/x", unpushed: 0 })).toBe("On GitHub, up to date");
    expect(workPushed({ remoteBranch: null, unpushed: 2 })).toBe(
      "Nothing on GitHub yet · 2 commits not pushed yet",
    );
  });

  it("says a pull request's state, draft first", () => {
    expect(prStatus(pr()).label).toBe("Open");
    expect(prStatus(pr({ draft: true })).label).toBe("Draft");
    expect(prStatus(pr({ state: "merged" })).label).toBe("Merged");
    expect(prStatus(pr({ state: "closed", draft: true })).label).toBe("Closed");
  });

  it("tells checks not read yet from checks the token cannot read", () => {
    expect(checksStatus("passing", null)).toEqual({ label: "Checks passing", tone: "done" });
    expect(checksStatus("failing", null).tone).toBe("failed");
    expect(checksStatus("unknown", null).label).toBe("Checks not read yet");
    expect(checksStatus("unknown", "2026-11-22T10:00:00.000Z").label).toBe(
      "Checks not readable with this token",
    );
  });

  it("sums the network up", () => {
    const h = (host: string, allowed: boolean) => ({ host, allowed });
    expect(networkSummary([h("github.com", true), h("github.com", true), h("a.io", true)])).toBe(
      "Reached 2 hosts",
    );
    expect(networkSummary([h("github.com", true), h("localhost", false)])).toBe(
      "Reached 1 host · 1 refused",
    );
    expect(hostPort({ host: "github.com", port: 443 })).toBe("github.com");
    expect(hostPort({ host: "localhost", port: 5432 })).toBe("localhost:5432");
    expect(refusalWords("private_address")).toBe("A private network address");
    expect(refusalWords(null)).toBe("Refused");
  });
});

describe("the mock's network log", () => {
  const row = (o: Partial<RunEgressRow> & Pick<RunEgressRow, "runId" | "host">): RunEgressRow => ({
    id: `${o.runId}:${o.host}`,
    spaceId: SPACE.polvera,
    port: 443,
    allowed: true,
    reason: null,
    connects: 1,
    firstAt: "2026-11-20T10:00:00.000Z",
    lastAt: "2026-11-20T10:00:00.000Z",
    ...o,
  });
  const now = Date.parse("2026-11-22T10:00:00.000Z");

  it("adds runs up per host, most connections first, within the days asked", () => {
    const rows = [
      row({ runId: "a", host: "github.com", connects: 3 }),
      row({ runId: "b", host: "github.com", connects: 4 }),
      row({ runId: "a", host: "registry.npmjs.org", connects: 9 }),
      row({ runId: "c", host: "old.example", connects: 50, lastAt: "2026-11-01T10:00:00.000Z" }),
      row({ runId: "a", host: "localhost", port: 5432, allowed: false, reason: "local_name" }),
    ];
    const all = spaceEgress(rows, { days: 7, refused: false, now });
    expect(all.map((h: SpaceEgressDto) => [h.host, h.connects, h.runs])).toEqual([
      ["registry.npmjs.org", 9, 1],
      ["github.com", 7, 2],
      ["localhost", 1, 1],
    ]);
    expect(spaceEgress(rows, { days: 30, refused: false, now })[0]?.host).toBe("old.example");
    expect(spaceEgress(rows, { days: 7, refused: true, now })).toEqual([
      expect.objectContaining({ host: "localhost", allowed: false, reason: "local_name" }),
    ]);
  });

  it("answers the three routes, and refuses days out of range", async () => {
    server = createMockServer({ storage: null, latency: [0, 0], pace: 0 });
    const get = async (path: string) => {
      const res = await server!.fetch(`/api${path}`, { headers: { "x-space-id": SPACE.polvera } });
      return { status: res.status, body: (await res.json()) as { items: unknown[] } };
    };
    const work = await get(`/threads/${CHAT.leadSprint}/work`);
    expect(work.status).toBe(200);
    expect((work.body.items as SessionWorkDto[]).map((w) => w.remoteBranch)).toContain(
      "polvo/chapter-4-sprint",
    );
    const run = await get(`/runs/${rid(440, 0)}/egress`);
    expect((run.body.items as RunEgressDto[]).length).toBeGreaterThan(0);
    expect((await get("/space/egress?days=7&refused=true")).body.items.length).toBeGreaterThan(0);
    expect((await get("/space/egress?days=31")).status).toBe(400);
  });
});

/** The chat's work on GitHub: in the Changes sheet, which the line under the message box opens. */
async function openWork() {
  const u = user();
  renderApp(`/chat/${CHAT.leadSprint}`, { ...polvera, resume: false });
  await u.click(await screen.findByTestId("status-open", {}, { timeout: 3000 }));
  const work = await screen.findByTestId("work-rows", {}, { timeout: 3000 });
  return { u, work };
}

describe("the chat's work on GitHub, in the Changes sheet", () => {
  it("lists the chat's branch, then its helpers', read-only", async () => {
    const { work } = await openWork();
    // No strip above the message box: the rows are in the sheet, under a small heading.
    expect(screen.queryByTestId("work-strip")).toBeNull();
    expect(work.closest('[role="dialog"]')).toHaveAccessibleName("Changes");
    expect(within(work).getByRole("heading", { name: "On GitHub" })).toBeInTheDocument();
    const rows = within(work).getAllByTestId("work-row");
    expect(rows).toHaveLength(3);
    const rowWith = (text: string) => rows.find((r) => r.textContent?.includes(text))!;
    // The chat's own row first; its helpers' after it.
    const own = rows[0]!;
    const exercises = rowWith("From Tighten the chapter 4 exercises");
    const proofread = rowWith("proofread/chapter-4");

    expect(own).toHaveTextContent("polvo/chapter-4-sprint → main");
    expect(own).toHaveTextContent("On GitHub · 1 commit not pushed yet");
    expect(within(own).getByTestId("work-pr")).toHaveTextContent("Open");
    expect(within(own).getByTestId("work-checks")).toHaveTextContent("Checks passing");
    expect(
      within(own).getByRole("link", { name: /#42 Chapter 4: proofreading/ }),
    ).toHaveAttribute("href", "https://github.com/polvera/book/pull/42");
    expect(within(own).getByRole("link", { name: /Open on GitHub/ })).toBeInTheDocument();

    expect(exercises).toHaveTextContent("From Tighten the chapter 4 exercises");
    expect(within(exercises).getByTestId("work-pr")).toHaveTextContent("Draft");
    expect(within(exercises).getByTestId("work-checks")).toHaveTextContent("Checks running");

    expect(proofread).toHaveTextContent("proofread/chapter-4");
    expect(proofread).toHaveTextContent("Pushed outside polvo/");
    expect(proofread).toHaveTextContent("History was rewritten");
    expect(within(proofread).getByTestId("work-checks")).toHaveTextContent(
      "Checks not readable with this token",
    );

    // Nothing to approve: the only buttons look, they change nothing.
    expect(
      within(work)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["View changes", "View changes", "View changes"]);
  });

  it("opens the folder's changes from a row", async () => {
    const { u, work } = await openWork();
    const own = within(work).getAllByTestId("work-row")[0]!;
    await u.click(within(own).getByRole("button", { name: "View changes" }));
    const sheet = await screen.findByRole("dialog", { name: "Changes in polvo/chapter-4-sprint" });
    // Pushed: the branch base to tip, from the host's mirror.
    // The file's name shows in its header and in the patch lines.
    expect((await within(sheet).findAllByText(/part-1\.md/)).length).toBeGreaterThan(0);
  });
});

describe("a run's Network section", () => {
  it("lists the hosts with counts and the refused ones with why", async () => {
    startMockServer();
    setActiveSpaceId(SPACE.polvera);
    const qc = createQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <ToastProvider>
          <NetworkSection runId={rid(440, 0)} />
        </ToastProvider>
      </QueryClientProvider>,
    );
    const section = await screen.findByTestId("work-network");
    expect(section).toHaveTextContent(/Network · Reached 4 hosts/);
    expect(section).toHaveTextContent("registry.npmjs.org");
    expect(section).toHaveTextContent(/Refused: /);
  });
});

describe("Settings › Security", () => {
  it("lists the space's hosts of the last 7 days, and the refused ones on their own", async () => {
    const u = user();
    renderApp("/settings/security", polvera);
    const list = await screen.findByTestId("space-egress", {}, { timeout: 3000 });
    expect(list).toHaveTextContent("registry.npmjs.org");
    expect(list).toHaveTextContent("github.com");
    await u.click(screen.getByRole("radio", { name: "Refused" }));
    const refused = await screen.findByRole("region", { name: "Refused hosts" });
    expect(refused).not.toHaveTextContent("registry.npmjs.org");
    expect(refused).toHaveTextContent("Refused: A private network address");
  });

  it("shows the owner the self-test, and says the demo's computer is off", async () => {
    renderApp("/settings/security", polvera);
    const computer = await screen.findByTestId("isolation-computer", {}, { timeout: 3000 });
    expect(computer).toHaveTextContent("The computer is off");
    expect(computer).toHaveTextContent("POLVO_COMPUTER");
    expect(screen.getByTestId("isolation-walls")).toHaveTextContent("Not applicable");
  });

  it("lists the agent's computer lines apart from the walls, with pass or fail", () => {
    const line = (id: string, ok: boolean) => ({ id, name: `check ${id}`, ok, reason: `why ${id}` });
    render(
      <IsolationReportView
        report={{
          status: "passed",
          ran: true,
          ranAt: "2026-11-22T10:00:00.000Z",
          passed: true,
          probeUid: 61001,
          reason: null,
          lines: [line("child-caps", true) as never],
          computerOn: true,
          computerLines: [
            line("api-environ-refused", true) as never,
            line("data-not-readable", false) as never,
          ],
        }}
      />,
    );
    const walls = screen.getByRole("region", { name: "Walls" });
    expect(walls).toHaveTextContent("check child-caps");
    expect(walls).not.toHaveTextContent("check data-not-readable");
    const computer = screen.getByRole("region", { name: "Agent's computer" });
    expect(within(computer).getByText("check api-environ-refused")).toBeInTheDocument();
    expect(computer).toHaveTextContent("Fail");
    expect(computer).toHaveTextContent("No run gets the computer");
  });

  it("shows the owner the trusted hosts, read-only, and says none are set in the demo", async () => {
    renderApp("/settings/security", polvera);
    const list = await screen.findByTestId("trusted-hosts", {}, { timeout: 3000 });
    expect(list).toHaveTextContent("No trusted hosts");
    expect(list).toHaveTextContent("POLVO_EGRESS_TRUSTED_HOSTS");
    expect(within(list).queryByRole("button")).toBeNull();
    expect(within(list).queryByRole("textbox")).toBeNull();
  });

  it("shows no trusted hosts to anyone but the space's owner (the API refuses them)", async () => {
    server = startMockServer();
    setActiveSpaceId(SPACE.polvera);
    const real = server.fetch;
    let asked = 0;
    server.fetch = (url, init) => {
      if (!url.includes("/space/trusted-hosts")) return real(url, init);
      asked++;
      return Promise.resolve(
        new Response(
          JSON.stringify({ error: { code: "forbidden", message: "Only the space's owner can see the trusted hosts." } }),
          { status: 403, headers: { "content-type": "application/json" } },
        ),
      );
    };
    mountApp("/settings/security");
    await screen.findByTestId("isolation-computer", {}, { timeout: 3000 });
    await screen.findByTestId("space-egress");
    expect(asked).toBeGreaterThan(0);
    expect(screen.queryByTestId("trusted-hosts")).toBeNull();
    expect(screen.queryByText(/POLVO_EGRESS_TRUSTED_HOSTS/)).toBeNull();
  });

  it("lists each trusted host with its port, IPv6 in brackets, and what it gives up", () => {
    render(
      <TrustedHostsView
        items={[
          { host: "10.0.0.5", port: 22 },
          { host: "build.example.com", port: 443 },
          { host: "fd7a:115c:a1e0::1", port: 2222 },
        ]}
      />,
    );
    const list = screen.getByRole("region", { name: "Trusted hosts" });
    expect(within(list).getByText("10.0.0.5:22")).toBeInTheDocument();
    expect(within(list).getByText("build.example.com:443")).toBeInTheDocument();
    expect(within(list).getByText("[fd7a:115c:a1e0::1]:2222")).toBeInTheDocument();
    expect(list).toHaveTextContent(/every run may reach/i);
    expect(list).not.toHaveTextContent("No trusted hosts");
  });
});
