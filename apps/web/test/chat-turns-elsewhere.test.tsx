import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { spaceKey } from "../src/api/queryClient";
import { RE_READ_AFTER_END_MS } from "../src/routes/chat/useLiveRun";
import { AGENT, SPACE, threadOf } from "../src/mock/fixtures/ids";
import { idle, lastTurn, say, user } from "./chat-helpers";
import { renderApp, type MountedApp } from "./helpers";

/**
 * Turns this screen did not start (#474): a child's report waking its lead, a routine posting, a
 * message from another tab or channel. The open chat learns of them from the chat list it already
 * polls, attaches to the run, streams it, and folds the answer in, with no reload.
 */
const cobu = { spaceId: SPACE.cobu };
const COPY = threadOf(AGENT.cobuCopy);
/** This script stops at an approval: the run is still going when the chat catches up. */
const ASKS = "Install the dependencies and run the test suite";

type App = MountedApp & { server: ReturnType<typeof renderApp>["server"] };

/** Say something in the chat from somewhere else (another tab, a channel): not from this screen. */
async function sayElsewhere(app: App, text: string): Promise<void> {
  const res = await app.server.fetch(`/api/threads/${COPY}/messages`, {
    method: "POST",
    headers: { "x-space-id": SPACE.cobu, "content-type": "application/json" },
    body: JSON.stringify({ text, attachmentIds: [] }),
  });
  expect(res.ok).toBe(true);
}

/** One tick of the chat list's poll (`useKeepThreadsFresh`), without waiting four seconds for it. */
async function listPolls(app: App): Promise<void> {
  await act(() =>
    app.queryClient.invalidateQueries({ queryKey: spaceKey(SPACE.cobu, "threads"), exact: true }),
  );
}

/** The newest page of this chat answers 503 while `on()` says so; everything else goes through. */
function failNewestPage(app: App, on: () => boolean): void {
  const real = app.server.fetch;
  app.server.fetch = async (url, init) =>
    on() &&
    (init?.method ?? "GET") === "GET" &&
    new URL(String(url), "http://x").pathname.endsWith(`/threads/${COPY}/messages`)
      ? new Response(JSON.stringify({ error: { code: "unavailable", message: "Down" } }), {
          status: 503,
          headers: { "content-type": "application/json" },
        })
      : real(url, init);
}

interface PageRun {
  id: string;
  status: string;
}
interface Page {
  runs: PageRun[];
  activeRun: PageRun | null;
}

/**
 * The server lags at a run's end: while `on()` says so, the newest page of this chat has the run in
 * flight now still running after it finished. `lagged()`: pages that lag held back so far.
 * `reads()`: reads of the newest page so far.
 */
async function lagRunEnds(
  app: App,
  on: () => boolean,
): Promise<{ reads: () => number; lagged: () => number }> {
  const real = app.server.fetch;
  const now = await real(`/api/threads/${COPY}/messages`, {
    headers: { "x-space-id": SPACE.cobu },
  });
  const inFlight = ((await now.json()) as Page).activeRun?.id;
  expect(inFlight).toBeTruthy();
  let reads = 0;
  let lagged = 0;
  app.server.fetch = async (url, init) => {
    const res = await real(url, init);
    const at = new URL(String(url), "http://x");
    const newest =
      (init?.method ?? "GET") === "GET" &&
      at.pathname.endsWith(`/threads/${COPY}/messages`) &&
      !at.searchParams.has("before");
    if (!newest) return res;
    reads++;
    if (!on() || !res.ok) return res;
    const page = (await res.json()) as Page;
    const done = page.runs.find(
      (r) => r.id === inFlight && r.status !== "running" && r.status !== "queued",
    );
    if (done) {
      done.status = "running";
      page.activeRun = done;
      lagged++;
    }
    return new Response(JSON.stringify(page), {
      status: res.status,
      headers: { "content-type": "application/json" },
    });
  };
  return { reads: () => reads, lagged: () => lagged };
}

/** Wait `ms` of real time. */
const pause = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

/** The newest turn, followed live or in history. */
const newestTurn = () =>
  [...document.querySelectorAll<HTMLElement>('[data-testid="turn"], [data-testid="live-turn"]')].at(
    -1,
  )!;

const bar = () => within(document.querySelector<HTMLElement>(".shell-bar__context")!);

describe("an open chat picks up turns it did not start", () => {
  it("attaches to a run started elsewhere, streams it, and keeps its answer when it ends", async () => {
    const u = user();
    const app = renderApp(`/chat/${COPY}`, cobu);
    await screen.findByTestId("composer");
    const turns = (await screen.findAllByTestId("turn")).length;
    expect(screen.queryByTestId("live-turn")).toBeNull();

    await sayElsewhere(app, ASKS);
    await listPolls(app);

    // The run is followed live: its message, the turn in flight, the question it stopped at.
    await waitFor(() => expect(screen.getAllByTestId("message").at(-1)).toHaveTextContent(ASKS));
    const live = await screen.findByTestId("live-turn");
    expect(within(live).getAllByTestId("tool-row")[0]).toHaveTextContent("Reading package.json");
    const card = await screen.findByTestId("approval-card");
    await waitFor(() =>
      expect(bar().getByTestId("thread-status")).toHaveTextContent("Needs your OK"),
    );

    await u.click(within(card).getByRole("button", { name: "Allow" }));
    await idle();
    expect(screen.getAllByTestId("turn")).toHaveLength(turns + 1);
    expect(lastTurn()).toHaveTextContent(/finished cleanly/);
    expect(screen.queryByText(/may be behind/)).toBeNull();
  });

  it("folds in a whole turn that started and ended between two polls", async () => {
    const app = renderApp(`/chat/${COPY}`, cobu);
    await screen.findByTestId("composer");
    const turns = (await screen.findAllByTestId("turn")).length;

    await sayElsewhere(app, "Write a tagline for the spring sale");
    await listPolls(app);

    await waitFor(() => expect(screen.getAllByTestId("turn")).toHaveLength(turns + 1));
    expect(screen.getAllByTestId("message").at(-1)).toHaveTextContent(
      "Write a tagline for the spring sale",
    );
    await idle();
  });

  it("says it may be behind while it cannot read the chat, and catches up at the next poll", async () => {
    const app = renderApp(`/chat/${COPY}`, cobu);
    await screen.findByTestId("composer");
    let down = true;
    failNewestPage(app, () => down);

    await sayElsewhere(app, ASKS);
    await listPolls(app);
    expect(await screen.findByText(/may be behind/)).toBeInTheDocument();
    expect(screen.queryByTestId("live-turn")).toBeNull();

    down = false;
    await listPolls(app);
    expect(await screen.findByTestId("live-turn")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(/may be behind/)).toBeNull());
  });

  it("keeps a followed run's last state when the read at its end fails, and says so", async () => {
    const u = user();
    const app = renderApp(`/chat/${COPY}`, cobu);
    await say(u, ASKS);
    const card = await screen.findByTestId("approval-card");
    let down = true;
    failNewestPage(app, () => down);

    await u.click(within(card).getByRole("button", { name: "Allow" }));
    // The stream saw the run finish; the page that would fold it in did not come. The turn stays
    // where the stream left it, never back to "Getting ready", and the screen says it may be behind.
    expect(await screen.findByText(/may be behind/)).toBeInTheDocument();
    await waitFor(() => expect(newestTurn()).toHaveTextContent(/finished cleanly/));
    expect(newestTurn()).not.toHaveTextContent(/Getting ready/);

    down = false;
    await listPolls(app);
    await idle();
    expect(lastTurn()).toHaveTextContent(/finished cleanly/);
    await waitFor(() => expect(screen.queryByText(/may be behind/)).toBeNull());
  });

  it("reads the page once more when the server still had the run going at its end", async () => {
    const u = user();
    const app = renderApp(`/chat/${COPY}`, cobu);
    await say(u, ASKS);
    const card = await screen.findByTestId("approval-card");
    let lag = true;
    const server = await lagRunEnds(app, () => lag);

    await u.click(within(card).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(server.lagged()).toBeGreaterThan(0));
    // Every read around the end (the read at the end, the chat list moving) still has it running.
    await pause(RE_READ_AFTER_END_MS / 2);
    expect(screen.getByTestId("live-turn")).toHaveTextContent(/finished cleanly/);

    // The server catches up; the chat list does not move again: only the delayed read folds it in.
    lag = false;
    await waitFor(() => expect(screen.queryByTestId("live-turn")).toBeNull(), {
      timeout: RE_READ_AFTER_END_MS * 2,
    });
    expect(lastTurn()).toHaveTextContent(/finished cleanly/);
    expect(screen.queryByText(/may be behind/)).toBeNull();
  });

  it("reads it once more only, not again and again, while the server keeps lagging", async () => {
    const u = user();
    const app = renderApp(`/chat/${COPY}`, cobu);
    await say(u, ASKS);
    const card = await screen.findByTestId("approval-card");
    const server = await lagRunEnds(app, () => true);

    await u.click(within(card).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(server.lagged()).toBeGreaterThan(0));
    await pause(RE_READ_AFTER_END_MS / 2);
    const settled = server.reads();

    await waitFor(() => expect(server.reads()).toBe(settled + 1), {
      timeout: RE_READ_AFTER_END_MS * 2,
    });
    await pause(RE_READ_AFTER_END_MS * 2);
    expect(server.reads()).toBe(settled + 1);
    // The turn stays where the stream left it.
    expect(newestTurn()).toHaveTextContent(/finished cleanly/);
  });
});
