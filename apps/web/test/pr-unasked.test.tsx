// "Open pull requests without asking" on a folder: the switch through the mock API, and the owner's
// "Open a pull request" (the Changes sheet, `/pr`), which then asks nothing and says it is on its
// way.
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { MockServer } from "../src/mock";
import { AGENT, SPACE, WORKSPACE, threadOf } from "../src/mock/fixtures/ids";
import { T } from "../src/mock/types";
import { PR_NOT_SENT, PR_UNASKED_TOAST } from "../src/routes/chat/ThreadScreen";
import { box, idle, say, user } from "./chat-helpers";
import { renderApp } from "./helpers";

const api = (server: MockServer, path: string, init: RequestInit = {}, space = SPACE.cobu) =>
  server.fetch(`/api${path}`, {
    ...init,
    headers: { "x-space-id": space, "content-type": "application/json" },
  });

/** The line under the message box: found once it is there, then read fresh each time. */
const statusLine = async () => {
  await screen.findByTestId("status-line");
  return () => screen.getByTestId("status-line");
};
/** The part of the line that opens the Changes sheet: where the branch goes and its state. */
const changes = () => screen.getByTestId("status-open");

/** The Shop Assistant's folder opens pull requests without asking. */
const unasked = (server: MockServer) =>
  server.db
    .table<{ id: string; openPrsUnasked?: boolean }>(T.workspaces)
    .update(WORKSPACE.cobuSite, { openPrsUnasked: true });

/** The Shop Assistant's folder has somewhere to send a pull request. */
const shop = () => renderApp(`/chat/${threadOf(AGENT.cobuShop)}`, { spaceId: SPACE.cobu });

describe("open pull requests without asking", () => {
  it("the mock keeps the folder's switch, off by default, like the API", async () => {
    const { server } = shop();
    const id = WORKSPACE.cobuSite;
    const list = (await (await api(server, "/workspaces")).json()).items as {
      id: string;
      openPrsUnasked?: boolean;
    }[];
    expect(list.find((w) => w.id === id)?.openPrsUnasked ?? false).toBe(false);
    const on = await api(server, `/workspaces/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ openPrsUnasked: true }),
    });
    expect((await on.json()).openPrsUnasked).toBe(true);
    const bad = await api(server, `/workspaces/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ openPrsUnasked: "yes" }),
    });
    expect(bad.status).toBe(400);
  });

  it("the sheet's Open a pull request asks nothing: a toast, no card, then it is open", async () => {
    const u = user();
    const { server } = shop();
    unasked(server);
    await say(u, "Fix the date format in the footer");
    await idle();
    const line = await statusLine();
    await waitFor(() => expect(line()).toHaveTextContent(/uncommitted files/));
    await u.click(changes());
    const sheet = await screen.findByRole("dialog", { name: "Changes" });
    await u.click(within(sheet).getByRole("button", { name: "Open a pull request…" }));
    expect(await screen.findByText(PR_UNASKED_TOAST)).toBeInTheDocument();
    // Neither the sheet nor an approval card: nothing waits for a yes.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("dialog", { name: /Needs your OK/ })).toBeNull();
    // The card the server answered with is approved already, and the pull request is open.
    const approvals = (await (await api(server, "/approvals?status=approved")).json()).items as {
      kind: string;
      status: string;
    }[];
    expect(approvals.some((a) => a.kind === "pull_request" && a.status === "approved")).toBe(true);
    await waitFor(() =>
      expect(line()).toHaveTextContent(/^agent\/\S+→ main1 commit ahead of mainPull request #\d+ open$/),
    );
  });

  it("/pr asks nothing either", async () => {
    const u = user();
    const { server } = shop();
    unasked(server);
    await say(u, "Fix the date format in the footer");
    await idle();
    const line = await statusLine();
    await waitFor(() => expect(line()).toHaveTextContent(/uncommitted files/));
    await u.type(await box(), "/pr");
    await u.keyboard("{Enter}");
    expect(await screen.findByText(PR_UNASKED_TOAST)).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: /Needs your OK/ })).toBeNull();
    await waitFor(() => expect(line()).toHaveTextContent(/Pull request #\d+ open$/));
  });

  it("an answer that is not on its way shows the failure, not \"Sending it now\"", async () => {
    const u = user();
    const { server } = shop();
    unasked(server);
    // The server answers with a card that ended without going out (cancelled).
    const real = server.fetch;
    server.fetch = async (url, init) => {
      const res = await real(url, init);
      if (init?.method !== "POST" || !/\/api\/sessions\/[^/]+\/pr$/.test(url)) return res;
      const body = (await res.json()) as Record<string, unknown>;
      return new Response(JSON.stringify({ ...body, status: "cancelled" }), {
        status: res.status,
        headers: { "content-type": "application/json" },
      });
    };
    await say(u, "Fix the date format in the footer");
    await idle();
    const line = await statusLine();
    await waitFor(() => expect(line()).toHaveTextContent(/uncommitted files/));
    await u.type(await box(), "/pr");
    await u.keyboard("{Enter}");
    expect(await screen.findByText(PR_NOT_SENT)).toBeInTheDocument();
    expect(screen.queryByText(PR_UNASKED_TOAST)).toBeNull();
    expect(screen.queryByRole("dialog", { name: /Needs your OK/ })).toBeNull();
  });
});
