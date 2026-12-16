import { MAIN_AGENT_REF, type AutomationDto, type AutomationRunDto } from "@polvo/shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MockServer } from "../src/mock";
import { AUTOMATION, K, SPACE } from "../src/mock/fixtures/ids";
import { fid } from "../src/mock/ids";
import {
  costWords,
  durationWords,
  readOutput,
  runLook,
  troubleOf,
  whenWords,
} from "../src/routes/automations/words";
import { renderApp } from "./helpers";

const polvera = { spaceId: SPACE.polvera };
const REVIEW = fid(K.automation, 202);
const ZINE = fid(K.automation, 203);
const SLACK_RECAP = fid(K.automation, 204);
const run = (n: number) => fid(K.automationRun, n);

// xyflow (the editor, one tap away) measures with ResizeObserver, which jsdom lacks.
beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

const page = () => document.querySelector<HTMLElement>(".auto-page")!;
const inPage = async () => {
  await waitFor(() => expect(page()).not.toBeNull());
  return within(page());
};
const title = (name: string) => screen.findByRole("heading", { level: 1, name });

async function fetchJson<T>(server: MockServer, path: string, init: RequestInit = {}): Promise<T> {
  const res = await server.fetch(`/api${path}`, {
    ...init,
    headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
  });
  return (await res.json()) as T;
}

describe("automations list", () => {
  it("splits on from off and says when, and how the last run went", async () => {
    // The mock seeds the last run 4 h before "now": a fixed afternoon keeps it "today" whatever the
    // real clock says (it failed after local midnight). Only Date is faked; timers stay real.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 10, 10, 15, 0) });
    renderApp("/automations", polvera);
    expect(await title("Automations")).toBeInTheDocument();
    const p = await inPage();

    expect(await p.findByRole("heading", { level: 2, name: "On" })).toBeInTheDocument();
    expect(p.getByRole("heading", { level: 2, name: "Off" })).toBeInTheDocument();

    const digest = p.getByRole("link", { name: /Morning research digest/ });
    expect(digest).toHaveTextContent("Every weekday at 07:00");
    expect(digest).toHaveTextContent(/next /i);
    expect(digest).toHaveTextContent(/Ran today at/);
    expect(digest).toHaveAttribute("href", `/automations/${AUTOMATION.digest}`);

    // the steps are not on the list
    expect(p.queryByText("Collect stories")).toBeNull();
    // the ready-made ones live on the editor's start screen: the list only points there
    expect(p.getByRole("link", { name: /Start from a ready-made one/ })).toHaveAttribute(
      "href",
      "/automations/new",
    );
    expect(screen.getByRole("button", { name: "New automation" })).toBeInTheDocument();
  });

  it("says why one cannot run, in plain words, and offers the fix", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/automations", polvera);
    const p = await inPage();

    const slack = await p.findByRole("link", { name: /Friday recap for the team on Slack/ });
    expect(slack).toHaveTextContent("Needs Slack turned on");
    const turnOn = p.getByRole("button", { name: "Turn on Slack" });
    // it cannot be switched on from here until Slack is
    expect(
      p.getByRole("switch", { name: "Switch on Friday recap for the team on Slack" }),
    ).toBeDisabled();
    await user.click(turnOn);
    await waitFor(() => expect(router.state.location.pathname).toBe("/plugins/slack"));
  });

  it("names how many things to fix, and the fix opens the editor", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/automations", polvera);
    const p = await inPage();
    const row = await p.findByRole("link", { name: /Check the zine.s source/ });
    expect(row).toHaveTextContent(/\d things? to fix/);
    await user.click(p.getAllByRole("button", { name: "Fix it" })[0]!);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/automations/${ZINE}/edit`));
  });

  it("switches one on and off from the list", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/automations", polvera);
    const p = await inPage();
    await user.click(await p.findByRole("switch", { name: "Switch on Friday lesson review" }));
    await waitFor(async () =>
      expect((await fetchJson<AutomationDto>(server, `/automations/${REVIEW}`)).enabled).toBe(true),
    );
    // it moved to the On group and the switch now offers to turn it off
    expect(await p.findByRole("switch", { name: "Switch off Friday lesson review" })).toBeChecked();
    await user.click(p.getByRole("switch", { name: "Switch off Friday lesson review" }));
    await waitFor(async () =>
      expect((await fetchJson<AutomationDto>(server, `/automations/${REVIEW}`)).enabled).toBe(
        false,
      ),
    );
  });

  it("shows the main agent's face on a routine that asks it by reference", async () => {
    const { server, router } = renderApp("/automations/new", polvera);
    const made = await fetchJson<AutomationDto>(server, "/automations", {
      method: "POST",
      body: JSON.stringify({
        name: "Daily plan",
        enabled: false,
        nodes: [
          {
            id: "start",
            type: "core.manual",
            kind: "trigger",
            label: "By hand",
            config: {},
            position: { x: 0, y: 0 },
          },
          {
            id: "ask",
            type: "core.prompt_agent",
            kind: "action",
            label: "Plan the day",
            config: { agentId: MAIN_AGENT_REF, prompt: "Plan my day from what you know." },
            position: { x: 240, y: 0 },
          },
        ],
        edges: [{ id: "e1", source: "start", target: "ask" }],
      }),
    });
    await act(() => router.navigate("/automations"));
    const p = await inPage();
    const row = await p.findByRole("link", { name: /Daily plan/ });
    expect(row).toHaveAttribute("href", `/automations/${made.id}`);
    // Lesson Writer is Polvera's main agent: its face, not the generic mark.
    const face = await waitFor(() => {
      const f = row.querySelector(".polvo-agent-avatar");
      expect(f).not.toBeNull();
      return f!;
    });
    expect(face).toHaveAttribute("aria-label", "Lesson Writer");
    expect(face).toHaveAttribute("data-state", "sleeping");
  });

  it("teaches when there is nothing yet", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/automations", { spaceId: SPACE.mavu });
    expect(await screen.findByText("Nothing runs by itself yet")).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: "New automation" })[0]!);
    await waitFor(() => expect(router.state.location.pathname).toBe("/automations/new"));
  });
});

describe("one automation", () => {
  it("reads as when this, then that, and links its chat", async () => {
    renderApp(`/automations/${AUTOMATION.digest}`, polvera);
    expect(await title("Morning research digest")).toBeInTheDocument();
    const p = await inPage();
    const sentence = await p.findByRole("region", { name: "What it does" });
    expect(sentence).toHaveTextContent("WhenEvery weekday at 07:00");
    expect(
      within(sentence)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(expect.arrayContaining([expect.stringContaining("Collect stories")]));
    // the chat the runs post to
    const chat = await p.findByRole("link", { name: /Its chat/ });
    expect(chat.getAttribute("href")).toMatch(/^\/chat\//);
    // recent runs, with how each went
    expect(p.getByRole("heading", { level: 2, name: "Recent runs" })).toBeInTheDocument();
    expect(await p.findAllByRole("link", { name: /Done/ })).not.toHaveLength(0);
    expect(p.getByRole("link", { name: /Didn't work/ })).toBeInTheDocument();
    // a ready-made one with a newer version says so, and does not hide it
    expect(
      await p.findByText("A newer version of this ready-made automation is out"),
    ).toBeInTheDocument();
  });

  it("takes a newer ready-made version from the notice", async () => {
    const user = userEvent.setup();
    renderApp(`/automations/${AUTOMATION.digest}`, polvera);
    const p = await inPage();
    await p.findByText("A newer version of this ready-made automation is out");
    await user.click(p.getByRole("button", { name: "Take version 2" }));
    await waitFor(() =>
      expect(p.queryByText("A newer version of this ready-made automation is out")).toBeNull(),
    );
  });

  it("opens the editor on the update when asked what changed", async () => {
    const user = userEvent.setup();
    const { router } = renderApp(`/automations/${AUTOMATION.digest}`, polvera);
    const p = await inPage();
    await p.findByText("A newer version of this ready-made automation is out");
    await user.click(p.getByRole("button", { name: "See what changed" }));
    await waitFor(() => expect(router.state.location.search).toBe("?update=1"));
    expect(await screen.findByRole("button", { name: "Take version 2" })).toBeInTheDocument();
  });

  it("shows a missed run as missed, with the reason", async () => {
    renderApp(`/automations/${REVIEW}`, polvera);
    const p = await inPage();
    const missed = await p.findByRole("link", { name: /Missed/ });
    expect(missed).toHaveTextContent(/only came back more than 30 minutes later/);
  });

  it("runs now with a note, and lands on the run", async () => {
    const user = userEvent.setup();
    const { router, server } = renderApp(`/automations/${REVIEW}`, polvera);
    const p = await inPage();
    await user.click(await p.findByRole("button", { name: "Run with a note" }));
    const sheet = await screen.findByRole("dialog", { name: "Run it now" });
    await user.type(within(sheet).getByRole("textbox", { name: /Note/ }), "focus on lesson 6");
    await user.click(within(sheet).getByRole("button", { name: "Run it now" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toMatch(
        new RegExp(`^/automations/${REVIEW}/runs/[^/]+$`),
      ),
    );
    const runId = router.state.location.pathname.split("/").pop()!;
    const made = await fetchJson<AutomationRunDto>(server, `/automation-runs/${runId}`);
    expect(made.trigger).toBe("manual");
  });

  it("will not run one that cannot, and says why", async () => {
    renderApp(`/automations/${SLACK_RECAP}`, polvera);
    const p = await inPage();
    expect(await p.findByText("Needs Slack turned on")).toBeInTheDocument();
    expect(p.getByRole("button", { name: "Run it now" })).toBeDisabled();
    expect(p.getByRole("switch")).toBeDisabled();
    expect(p.getByRole("button", { name: "Turn on Slack" })).toBeInTheDocument();
  });

  it("makes a copy that is off", async () => {
    const user = userEvent.setup();
    const { router, server } = renderApp(`/automations/${REVIEW}`, polvera);
    const p = await inPage();
    await user.click(await p.findByRole("button", { name: /Make a copy/ }));
    await waitFor(() => expect(router.state.location.pathname).not.toBe(`/automations/${REVIEW}`));
    const id = router.state.location.pathname.split("/").pop()!;
    const copy = await fetchJson<AutomationDto>(server, `/automations/${id}`);
    expect(copy.name).toBe("Friday lesson review (copy)");
    expect(copy.enabled).toBe(false);
    expect(copy.nodes).toHaveLength(4);
  });

  it("asks before deleting, says what is lost, and then it is gone", async () => {
    const user = userEvent.setup();
    const { router, server } = renderApp(`/automations/${REVIEW}`, polvera);
    const p = await inPage();
    await user.click(await p.findByRole("button", { name: /Delete this automation/ }));
    const dialog = await screen
      .findByRole("alertdialog", { name: "Delete Friday lesson review?" })
      .catch(() => screen.findByRole("dialog", { name: "Delete Friday lesson review?" }));
    expect(dialog).toHaveTextContent(/past runs are removed too/);
    // Cancel changes nothing
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect((await fetchJson<AutomationDto>(server, `/automations/${REVIEW}`)).id).toBe(REVIEW);

    await user.click(p.getByRole("button", { name: /Delete this automation/ }));
    const again = await screen
      .findByRole("alertdialog", { name: "Delete Friday lesson review?" })
      .catch(() => screen.findByRole("dialog", { name: "Delete Friday lesson review?" }));
    await user.click(within(again).getByRole("button", { name: "Delete Friday lesson review" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/automations"));
    const list = await fetchJson<{ items: AutomationDto[] }>(server, "/automations");
    expect(list.items.some((a) => a.id === REVIEW)).toBe(false);
  });
});

describe("one run", () => {
  it("a good run: how it went, each step with its time, and the result on tap", async () => {
    const user = userEvent.setup();
    renderApp(`/automations/${AUTOMATION.digest}/runs/${run(1)}`, polvera);
    expect(await title("Morning research digest")).toBeInTheDocument();
    const p = await inPage();
    const hero = await p.findByRole("region", { name: "How this run went" });
    expect(hero).toHaveTextContent("Done");
    expect(hero).toHaveTextContent(/It took 1 min 14 s/);
    expect(hero).toHaveTextContent(/under 1 cent|0[.,]04/);

    const collect = await p.findByRole("button", { name: /Collect stories/ });
    expect(collect).toHaveTextContent("18 stories from 6 feeds");
    expect(collect).toHaveTextContent("40 s");
    expect(collect).toHaveAttribute("aria-expanded", "false");
    // the digest's text is not dumped: it opens on tap
    expect(p.queryByText(/Five things this morning/)).toBeNull();
    // the agent that did a step wears how it went, and so does the run as a whole
    const asked = p.getByRole("button", { name: /Ask Researcher/ });
    expect(asked.querySelector(".polvo-agent-avatar")).toHaveAttribute("data-state", "done");
    expect(collect.querySelector(".auto-glyph")).toHaveAttribute("data-state", "done");
    expect(hero.querySelector(".polvo-agent-avatar")).toHaveAttribute("data-state", "done");
    await user.click(asked);
    expect(await p.findByText(/Five things this morning/)).toBeInTheDocument();
  });

  it("a failed run: where it stopped, why, and what to do next", async () => {
    const user = userEvent.setup();
    const { router, server } = renderApp(
      `/automations/${AUTOMATION.digest}/runs/${run(3)}`,
      polvera,
    );
    const p = await inPage();
    const hero = await p.findByRole("region", { name: "How this run went" });
    expect(hero).toHaveTextContent("Stopped at Collect stories");
    expect(hero).toHaveTextContent("Two of the six feeds did not answer");
    // the failed step is open by itself and says what to do
    expect(await p.findByText("What to do")).toBeInTheDocument();
    expect(p.getAllByText(/Research plugin in Settings/).length).toBeGreaterThan(0);
    expect(p.getByText("What to do next")).toBeInTheDocument();
    // the steps after it say they never ran
    expect(p.getAllByText("Skipped")).toHaveLength(3);
    // the step that broke shows it, and the agent of the run says so with its face
    expect(
      p.getByRole("button", { name: /Collect stories/ }).querySelector(".auto-glyph"),
    ).toHaveAttribute("data-state", "failed");
    expect(hero.querySelector(".polvo-agent-avatar")).toHaveAttribute("data-state", "failed");

    const before = (
      await fetchJson<{ items: AutomationRunDto[] }>(
        server,
        `/automations/${AUTOMATION.digest}/runs`,
      )
    ).items.length;
    await user.click(p.getAllByRole("button", { name: /Run it again/ })[0]!);
    await waitFor(() =>
      expect(router.state.location.pathname).not.toBe(
        `/automations/${AUTOMATION.digest}/runs/${run(3)}`,
      ),
    );
    const after = (
      await fetchJson<{ items: AutomationRunDto[] }>(
        server,
        `/automations/${AUTOMATION.digest}/runs`,
      )
    ).items.length;
    expect(after).toBe(before + 1);
  });

  it("a run you said no to is not shown as a failure", async () => {
    renderApp(`/automations/${REVIEW}/runs/${run(7)}`, polvera);
    const p = await inPage();
    const hero = await p.findByRole("region", { name: "How this run went" });
    expect(hero).toHaveTextContent("You said no");
    expect(hero).toHaveTextContent("Nothing was done after that.");
    expect(p.queryByText("What to do next")).toBeNull();
  });

  it("a missed run says it did not happen", async () => {
    renderApp(`/automations/${REVIEW}/runs/${run(5)}`, polvera);
    const p = await inPage();
    const hero = await p.findByRole("region", { name: "How this run went" });
    expect(hero).toHaveTextContent("This run didn't happen");
    expect(hero).toHaveTextContent(/polvo was not open at 15:00/);
  });

  it("a run that waits for you shows the question, and Yes, go on carries it on", async () => {
    const user = userEvent.setup();
    const { server, router } = renderApp(`/automations/${REVIEW}`, polvera);
    const started = await fetchJson<AutomationRunDto>(server, `/automations/${REVIEW}/run`, {
      method: "POST",
      body: "{}",
    });
    // open the run page of the run that is going
    await act(() => router.navigate(`/automations/${REVIEW}/runs/${started.id}`));
    const ask = await screen.findByRole(
      "region",
      { name: "Waiting for your OK" },
      { timeout: 5000 },
    );
    expect(ask).toHaveTextContent("Reviewer's notes are ready");
    // the question is a plain consent card: no character on it. The agent beside it needs you.
    expect(ask).toHaveClass("polvo-card--consent");
    expect(ask.querySelector(".polvo-agent-avatar, .polvo-character")).toBeNull();
    const hero = await screen.findByRole("region", { name: "How this run went" });
    await waitFor(() =>
      expect(hero.querySelector(".polvo-agent-avatar")).toHaveAttribute("data-state", "needs-you"),
    );
    await user.click(within(ask).getByRole("button", { name: "Yes, go on" }));
    await waitFor(() => expect(hero).toHaveTextContent(/Done/), { timeout: 8000 });
  }, 20_000);

  it("a running run can be stopped, after asking", async () => {
    const user = userEvent.setup();
    const { server, router } = renderApp(`/automations/${REVIEW}`, polvera);
    const started = await fetchJson<AutomationRunDto>(server, `/automations/${REVIEW}/run`, {
      method: "POST",
      body: "{}",
    });
    await act(() => router.navigate(`/automations/${REVIEW}/runs/${started.id}`));
    await screen.findByRole("region", { name: "Waiting for your OK" }, { timeout: 5000 });
    await user.click(screen.getAllByRole("button", { name: "Stop" })[0]!);
    const dialog = await screen.findByRole("dialog", { name: "Stop this run?" });
    await user.click(within(dialog).getByRole("button", { name: "Stop the run" }));
    await waitFor(async () =>
      expect(
        (await fetchJson<AutomationRunDto>(server, `/automation-runs/${started.id}`)).status,
      ).toBe("canceled"),
    );
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "How this run went" })).toHaveTextContent(
        "You stopped it",
      ),
    );
  }, 20_000);
});

describe("the words", () => {
  it("durations and costs read like a person said them", () => {
    const t = "2026-11-10T07:00:00.000Z";
    const plus = (s: number) => new Date(new Date(t).getTime() + s * 1000).toISOString();
    expect(durationWords(t, plus(0))).toBe("under a second");
    expect(durationWords(t, plus(29))).toBe("29 s");
    expect(durationWords(t, plus(74))).toBe("1 min 14 s");
    expect(durationWords(t, plus(120))).toBe("2 min");
    expect(durationWords(t, plus(3 * 3600 + 180))).toBe("3 h 3 min");
    expect(durationWords(t, null)).toBeNull();
    expect(costWords(0)).toBeNull();
    expect(costWords(4_000)).toBe("under 1 cent");
    expect(costWords(41_000)).toMatch(/0[.,]04/);
  });

  it("dates are relative to today", () => {
    const now = new Date(2026, 10, 10, 12, 0);
    expect(whenWords(new Date(2026, 10, 10, 7, 4).toISOString(), now)).toBe("Today at 07:04");
    expect(whenWords(new Date(2026, 10, 11, 7, 0).toISOString(), now)).toBe("Tomorrow at 07:00");
    expect(whenWords(new Date(2026, 10, 9, 7, 0).toISOString(), now)).toBe("Yesterday at 07:00");
  });

  it("every failure has a next step, and a choice is not blamed", () => {
    const base = {
      nodeId: "x",
      status: "failed" as const,
      startedAt: null,
      finishedAt: null,
      summary: null,
      sessionId: null,
    };
    expect(
      troubleOf(
        { ...base, error: null, reason: "budget" },
        { type: "core.prompt_agent", label: "Ask Scout" },
      ).next,
    ).toMatch(/Spending/);
    expect(
      troubleOf(
        { ...base, error: "No answer", reason: "error" },
        { type: "slack.send", label: "Send to Slack" },
      ).next,
    ).toMatch(/Slack/);
    expect(troubleOf({ ...base, error: null, reason: "restart" }, undefined).what).toMatch(
      /closed/,
    );
    expect(
      runLook({
        status: "failed",
        missedReason: null,
        nodes: [{ ...base, error: "", reason: "denied" }],
      }).label,
    ).toBe("You said no");
    expect(
      runLook({
        status: "failed",
        missedReason: null,
        nodes: [{ ...base, error: "x", reason: "error" }],
      }).label,
    ).toBe("Didn't work");
  });

  it("a result reads as text and facts, never ids", () => {
    const out = readOutput({
      researchRunId: "rr-1",
      counts: { score: 5 },
      text: "Hello",
      sessionId: "s",
    });
    expect(out.text).toBe("Hello");
    expect(out.facts).toEqual([{ label: "Score", value: "5" }]);
  });
});
