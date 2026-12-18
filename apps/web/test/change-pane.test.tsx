// "Open beside" (multiplexing blueprint step 13, #813): a chat's Edited file row opens the chat's
// change to that file to the right of the chat, as a pane of its own. On a phone, a plain tab.
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { leavesOf } from "../src/layout/panes/tree";
import { AGENT, SPACE, threadOf } from "../src/mock/fixtures/ids";
import { changeContentId, changeUrl } from "../src/routes/folders/changeUrls";
import { box, idle, sendButton, user } from "./chat-helpers";
import { mountApp, renderApp } from "./helpers";
import { storedLayout } from "./tabs-storage";

const polvera = { spaceId: SPACE.polvera };
const THREAD = threadOf(AGENT.polZine);
const chatUrl = `/chat/${THREAD}`;
const change = (path: string) => ({ threadId: THREAD, folder: "-", path });
const layout = () => storedLayout(SPACE.polvera);
const contents = (i = 0) => leavesOf(layout().tabs[i]!.root).map((l) => l.c);

/** The chat has run a fix: its edit row says which file, and the session has changes waiting. */
async function afterAFix(opts?: Parameters<typeof renderApp>[1]) {
  const u = user();
  const app = renderApp(chatUrl, { ...polvera, ...opts });
  // On a phone Enter is a new line: send with the button.
  await u.click(await box());
  await u.paste("Fix the bad dates");
  await u.click(await sendButton());
  await waitFor(() => expect(screen.getAllByTestId("message").at(-1)).toHaveTextContent("Fix the bad dates"));
  await idle();
  return { u, ...app };
}

/** The turn's folded steps opened, then the edit row of `src/lib/dates.ts`, opened. */
async function openRow(u: ReturnType<typeof user>) {
  const fold = screen.getAllByTestId("tool-fold").at(-1)!;
  await u.click(within(fold).getAllByRole("button")[0]!);
  const rows = within(fold).getAllByTestId("tool-row").filter((r) => r.dataset.kind === "edit");
  expect(rows).toHaveLength(2);
  await u.click(within(rows[0]!).getAllByRole("button")[0]!);
  return rows[0]!;
}

describe("Open beside on an edited file", () => {
  it("opens the change to the right of the chat, in the same tab, at the change's address", async () => {
    const { u, router } = await afterAFix();
    const row = await openRow(u);
    await u.click(within(row).getByRole("button", { name: /Open beside/ }));

    expect(layout().tabs).toHaveLength(1);
    expect(layout().tabs[0]!.root).toMatchObject({ t: "split", dir: "row" });
    expect(contents()).toEqual([THREAD, changeContentId(change("src/lib/dates.ts"))]);
    expect(router.state.location.pathname).toBe(changeUrl(change("src/lib/dates.ts")));

    // The pane: the file's name, the session's patch with both line numbers, no second header.
    const pane = document.querySelector<HTMLElement>(`[data-leaf="${layout().tabs[0]!.focus}"]`)!;
    const region = await within(pane).findByRole("region", { name: "Changes in src/lib/dates.ts" });
    expect(region.querySelector(".polvo-diff__lines")).toHaveAttribute("data-numbers");
    expect(region.textContent).toContain("12");
    expect(pane.querySelector(".polvo-diff__head")).toBeNull();
    expect(within(pane).getAllByText("dates.ts").length).toBeGreaterThan(0);
    // the chat is still there, on its left
    expect(screen.getByTestId("composer")).toBeInTheDocument();
  });

  it("the chat's own address brings the chat's pane back to the front; both panes stay", async () => {
    const { u, router } = await afterAFix();
    const row = await openRow(u);
    await u.click(within(row).getByRole("button", { name: /Open beside/ }));
    await router.navigate(chatUrl);
    await waitFor(() => expect(router.state.location.pathname).toBe(chatUrl));
    expect(contents()).toEqual([THREAD, changeContentId(change("src/lib/dates.ts"))]);
    expect(layout().tabs).toHaveLength(1);
  });

  it("reloads onto the change: the address alone brings the pane back", async () => {
    const { u, unmount } = await afterAFix();
    const row = await openRow(u);
    await u.click(within(row).getByRole("button", { name: /Open beside/ }));
    unmount();
    // the same mock data, a new page: what a reload is
    const again = mountApp(changeUrl(change("src/lib/dates.ts")));
    expect(await screen.findByRole("region", { name: "Changes in src/lib/dates.ts" })).toBeVisible();
    expect(again.router.state.location.pathname).toBe(changeUrl(change("src/lib/dates.ts")));
  });

  it("on a phone opens a plain tab, never a split", async () => {
    const { u, router } = await afterAFix({ viewport: "phone" });
    const row = await openRow(u);
    await u.click(within(row).getByRole("button", { name: /Open beside/ }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(changeUrl(change("src/lib/dates.ts"))),
    );
    expect(layout().tabs.map((t) => leavesOf(t.root).map((l) => l.c))).toEqual([
      [THREAD],
      [changeContentId(change("src/lib/dates.ts"))],
    ]);
    expect(await screen.findByRole("region", { name: "Changes in src/lib/dates.ts" })).toBeVisible();
  });
});

describe("the change pane", () => {
  it("shows no patch for a private file, whatever the server sent", async () => {
    const { server, router } = await afterAFix();
    const real = server.fetch.bind(server);
    server.fetch = async (url, init) => {
      const res = await real(url, init);
      if (!/\/sessions\/[^/]+\/diff/.test(String(url))) return res;
      const diff = (await res.json()) as { files: { path: string; patch: string }[] };
      for (const f of diff.files) if (f.path === ".env.local") f.patch = "@@ -1 +1 @@\n-SECRET=a\n+SECRET=b\n";
      return new Response(JSON.stringify(diff), { status: 200, headers: res.headers });
    };
    await router.navigate(changeUrl(change(".env.local")));
    expect(await screen.findByText("A private file.")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("SECRET");
    expect(screen.queryByRole("region", { name: /Changes in/ })).toBeNull();
  });

  it("says so when no change to that file is waiting", async () => {
    const { router } = renderApp(changeUrl(change("src/nothing.ts")), polvera);
    expect(await screen.findByText("No change to this file is waiting.")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(changeUrl(change("src/nothing.ts")));
    fireEvent.click(screen.getByRole("link", { name: "Back to the chat" }));
  });

  it("closes like any pane", async () => {
    const { u } = await afterAFix();
    const row = await openRow(u);
    await u.click(within(row).getByRole("button", { name: /Open beside/ }));
    await screen.findByRole("region", { name: "Changes in src/lib/dates.ts" });
    const pane = document.querySelector<HTMLElement>(`[data-leaf="${layout().tabs[0]!.focus}"]`)!;
    await u.click(within(pane).getByRole("button", { name: /Close/ }));
    await waitFor(() => expect(contents()).toEqual([THREAD]));
  });
});
