// "Open pull requests without asking" on a folder: the switch through the mock API, and the chat's
// "Open a pull request", which then asks nothing and says it is on its way.
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { MockServer } from "../src/mock";
import { AGENT, SPACE, WORKSPACE, threadOf } from "../src/mock/fixtures/ids";
import { T } from "../src/mock/types";
import { PR_UNASKED_TOAST } from "../src/routes/chat/ThreadScreen";
import { idle, lastTurn, say, user } from "./chat-helpers";
import { renderApp } from "./helpers";

const api = (server: MockServer, path: string, init: RequestInit = {}, space = SPACE.caci) =>
  server.fetch(`/api${path}`, {
    ...init,
    headers: { "x-space-id": space, "content-type": "application/json" },
  });

/** The Shop Assistant's folder has somewhere to send a pull request. */
const shop = () => renderApp(`/chat/${threadOf(AGENT.caciShop)}`, { spaceId: SPACE.caci });

describe("open pull requests without asking", () => {
  it("the mock keeps the folder's switch, off by default, like the API", async () => {
    const { server } = shop();
    const id = WORKSPACE.caciSite;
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

  it("the chat's Open a pull request asks nothing: no sheet, a toast, it opens", async () => {
    const u = user();
    const { server } = shop();
    server.db
      .table<{ id: string; openPrsUnasked?: boolean }>(T.workspaces)
      .update(WORKSPACE.caciSite, { openPrsUnasked: true });
    await say(u, "Fix the date format in the footer");
    await idle();
    const card = await within(lastTurn()).findByTestId("changes-card");
    await u.click(within(card).getByRole("button", { name: "More about these changes" }));
    await u.click(await screen.findByRole("menuitem", { name: "Open a pull request…" }));
    expect(await screen.findByText(PR_UNASKED_TOAST)).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: /Needs your OK/ })).toBeNull();
    // The card the server answered with is approved already, and the pull request is open.
    const approvals = (await (await api(server, "/approvals?status=approved")).json()).items as {
      kind: string;
      status: string;
    }[];
    expect(approvals.some((a) => a.kind === "pull_request" && a.status === "approved")).toBe(true);
    await waitFor(async () => {
      const sessions = (await (await api(server, "/sessions")).json()).items as {
        changes: string;
        prUrl: string | null;
      }[];
      expect(sessions.some((s) => s.changes === "pr_open" && s.prUrl !== null)).toBe(true);
    });
  });
});
