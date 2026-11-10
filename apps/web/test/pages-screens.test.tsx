import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { PREVIEW_RENEW_MIN_MS, previewRenewDelay } from "../src/api/pages";
import type { MockServer } from "../src/mock";
import { AGENT, K, SPACE, threadOf } from "../src/mock/fixtures/ids";
import { fid } from "../src/mock/ids";
import { readDraft } from "../src/routes/chat/drafts";
import {
  NEW_PAGE_STARTER,
  plainIssue,
  plainWarning,
  shortAddress,
  stateOf,
} from "../src/routes/pages/lib";
import { mountApp, renderApp, stubViewport } from "./helpers";

const polvera = { spaceId: SPACE.polvera };
const SITE_SKILL = fid(K.skill, 204);

const api = (server: MockServer, path: string, init: RequestInit = {}, space = SPACE.polvera) =>
  server.fetch(`/api${path}`, {
    ...init,
    headers: { "x-space-id": space, "content-type": "application/json" },
  });

const title = (name: string) => screen.findByRole("heading", { level: 1, name });

describe("pages list", () => {
  it("shows what is live first, and says where each page stands in words", async () => {
    renderApp("/pages", polvera);
    expect(await title("Pages")).toBeInTheDocument();
    const live = await screen.findByRole("heading", { level: 2, name: "Live now" });
    expect(live).toBeInTheDocument();
    const rows = await screen.findAllByTestId("page-row");
    const byTitle = (t: string) => rows.find((r) => r.textContent?.includes(t))!;

    const zine = byTitle("How a model reads a prompt");
    expect(zine).toHaveTextContent("Live");
    expect(zine).toHaveTextContent("Version 3 is waiting");
    expect(zine).toHaveTextContent("127.0.0.1:4430/polvera/zine-001");
    expect(zine).toHaveTextContent("Lesson Writer");

    expect(byTitle("Reading list, week 12")).toHaveAttribute("data-state", "live");
    expect(byTitle("Attention, in one picture")).toHaveTextContent("Not published yet");
    expect(byTitle("Spring zine sale")).toHaveTextContent("Taken down");
    await waitFor(() =>
      expect(byTitle("Welcome to the newsletter")).toHaveTextContent("Waiting for your OK"),
    );
    // live pages come before the others
    expect(rows.indexOf(zine)).toBeLessThan(rows.indexOf(byTitle("Spring zine sale")));
  });

  it("has no way to make a page: agents do that, in a chat", async () => {
    renderApp("/pages", polvera);
    await screen.findAllByTestId("page-row");
    expect(screen.queryByRole("button", { name: /new page|add a page|create/i })).toBeNull();
    expect(screen.queryByRole("link", { name: /new page/i })).toBeNull();
  });

  it("opens a page from its row", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/pages", polvera);
    const rows = await screen.findAllByTestId("page-row");
    await user.click(rows.find((r) => r.textContent?.includes("Reading list"))!);
    await waitFor(() => expect(router.state.location.pathname).toBe("/pages/reading-list"));
  });

  it("reads on a phone", async () => {
    renderApp("/pages", { ...polvera, viewport: "phone" });
    expect((await screen.findAllByTestId("page-row")).length).toBeGreaterThan(3);
  });

  it("has nothing to show in a space with no pages, and points to where to get a skill", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/pages", { spaceId: SPACE.caci });
    expect(await screen.findByText("No pages yet")).toBeInTheDocument();
    expect(screen.getByText(/Agents make pages, in a chat/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Find a page skill" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/market"));
  });

  it("offers to ask an agent that has the page skill, with a starter message", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/pages", polvera);
    await screen.findAllByTestId("page-row");
    // no pages left, and Lesson Writer is given the skill
    const list = (await (await api(server, "/pages")).json()) as { pages: { name: string }[] };
    for (const p of list.pages) await api(server, `/pages/${p.name}`, { method: "DELETE" });
    await api(server, `/agents/${AGENT.polLesson}`, {
      method: "PATCH",
      body: JSON.stringify({ skills: [SITE_SKILL] }),
    });
    cleanup();
    const { router } = mountApp("/pages");
    await user.click(await screen.findByRole("button", { name: "Ask Lesson Writer to make one" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/chat/${threadOf(AGENT.polLesson)}`),
    );
    expect(readDraft(threadOf(AGENT.polLesson))).toBe(NEW_PAGE_STARTER);
  });
});

describe("page: live, with a newer version", () => {
  it("leads with where it is live and what is waiting", async () => {
    renderApp("/pages/zine-001", polvera);
    expect(await title("How a model reads a prompt")).toBeInTheDocument();
    expect(await screen.findByRole("heading", { level: 2, name: "Live at" })).toBeInTheDocument();
    expect(screen.getByTestId("live-address")).toHaveTextContent("127.0.0.1:4430/polvera/zine-001");
    expect(screen.getByRole("button", { name: "Copy address" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open" })).toBeInTheDocument();
    expect(screen.getByText(/Version 3 is newer, and only you can see it/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Publish version 3" })).toBeInTheDocument();
    expect(screen.getByText(/Making a page public needs a domain/)).toBeInTheDocument();
    // "deploy" is not a word the owner sees
    expect(document.body.textContent).not.toMatch(/deploy/i);
  });

  it("copies the address and opens it in a new tab", async () => {
    const user = userEvent.setup();
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    const write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: write },
      configurable: true,
    });
    renderApp("/pages/zine-001", polvera);
    await user.click(await screen.findByRole("button", { name: "Copy address" }));
    expect(write).toHaveBeenCalledWith("http://127.0.0.1:4430/polvera/zine-001/");
    expect(await screen.findByText("Address copied")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open" }));
    expect(open).toHaveBeenCalledWith(
      "http://127.0.0.1:4430/polvera/zine-001/",
      "_blank",
      "noopener,noreferrer",
    );
    open.mockRestore();
  });

  it("asks for the owner's OK, says exactly what will happen, then goes live", async () => {
    const user = userEvent.setup();
    renderApp("/pages/zine-001", polvera);
    await user.click(await screen.findByRole("button", { name: "Publish version 3" }));
    const ask = await screen.findByRole("dialog", { name: "Publish version 3?" });
    expect(ask).toHaveTextContent("This needs your OK");
    expect(
      await within(ask).findByText(/Version 3 of zine-001 replaces version 2/),
    ).toBeInTheDocument();
    expect(ask).toHaveTextContent("Address");
    expect(ask).toHaveTextContent("http://127.0.0.1:4430/polvera/zine-001/");
    expect(ask).toHaveTextContent("Who can see it");
    await user.click(within(ask).getByRole("button", { name: "Publish version 3" }));
    expect(await screen.findByText("It's live")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByText(/Version 3 is live, published/)).toBeInTheDocument(),
    );
    expect(screen.queryByRole("button", { name: "Publish version 3" })).toBeNull();
    // the older versions can now be gone back to
    expect(screen.getAllByRole("button", { name: /Go back to version/ }).length).toBe(2);
  });

  it("'Decide later' leaves the question waiting; 'Not now' says no and publishes nothing", async () => {
    const user = userEvent.setup();
    renderApp("/pages/zine-001", polvera);
    await user.click(await screen.findByRole("button", { name: "Publish version 3" }));
    const ask = await screen.findByRole("dialog", { name: "Publish version 3?" });
    await user.click(within(ask).getByRole("button", { name: "Decide later" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("Waiting for your OK to publish version 3")).toBeInTheDocument();
    expect(screen.getByText(/Version 2 is live/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Not now" }));
    expect(await screen.findByText("You said no to version 3")).toBeInTheDocument();
    expect(screen.getByText(/Version 2 is live/)).toBeInTheDocument();
  });

  it("shows each version with who made it, a way into that chat, and warnings in plain words", async () => {
    renderApp("/pages/zine-001", polvera);
    const rows = await screen.findAllByTestId("version-row");
    expect(rows).toHaveLength(3);
    const v3 = rows[0]!;
    expect(v3).toHaveTextContent("Version 3");
    expect(v3).toHaveTextContent("Newest");
    expect(within(v3).getByRole("link", { name: "In Lesson Writer's chat" })).toHaveAttribute(
      "href",
      `/chat/${threadOf(AGENT.polLesson)}`,
    );
    expect(v3).toHaveTextContent("One picture has no description");
    expect(v3).not.toHaveTextContent(/alt text|image\(s\)|index\.html|line 58/);
    expect(rows[1]).toHaveAttribute("data-live", "true");
    expect(rows[1]).toHaveTextContent("Zine Editor");
    // v1: two notes, still in words
    expect(rows[2]).toHaveTextContent("2 pictures have no description");
    expect(rows[2]).toHaveTextContent("phone may show it zoomed out");
    expect(
      within(rows[2]!).getByRole("button", { name: "Go back to version 1" }),
    ).toBeInTheDocument();
    // the live one and the one the main button offers have no button of their own
    expect(within(rows[0]!).queryByRole("button")).toBeNull();
    expect(within(rows[1]!).queryByRole("button")).toBeNull();
  });

  it("goes back to an older version, asking first and saying so", async () => {
    const user = userEvent.setup();
    renderApp("/pages/reading-list", polvera);
    await user.click(await screen.findByRole("button", { name: "Go back to version 1" }));
    const ask = await screen.findByRole("dialog", { name: "Go back to version 1?" });
    expect(await within(ask).findByText(/Restore version 1 of reading-list/)).toBeInTheDocument();
    expect(ask).toHaveTextContent("Version 2 stays saved");
    await user.click(within(ask).getByRole("button", { name: "Go back to version 1" }));
    await waitFor(() => expect(screen.getByText(/Version 1 is live/)).toBeInTheDocument());
    // version 2 is still there, and is now the newer one waiting
    expect(screen.getByRole("button", { name: "Publish version 2" })).toBeInTheDocument();
  });

  it("takes the page down only after saying the address stops and nothing is deleted", async () => {
    const user = userEvent.setup();
    renderApp("/pages/reading-list", polvera);
    await user.click(await screen.findByRole("button", { name: "Take it down" }));
    const dialog = await screen.findByRole("dialog", { name: /Take down/ });
    expect(dialog).toHaveTextContent("Its address stops working right away");
    expect(dialog).toHaveTextContent("Nothing is deleted");
    await user.click(within(dialog).getByRole("button", { name: "Take it down" }));
    expect(await screen.findByText("Taken down. Nothing was deleted.")).toBeInTheDocument();
    expect(
      await screen.findByRole("heading", { level: 2, name: "Taken down" }),
    ).toBeInTheDocument();
    expect(screen.getAllByTestId("version-row")).toHaveLength(2);
    // and it can go back up
    expect(screen.getByRole("button", { name: "Publish version 2" })).toBeInTheDocument();
  });

  it("deletes from the quiet menu, after saying what is lost", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/pages/reading-list", polvera);
    await user.click(await screen.findByRole("button", { name: "More" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete page…" }));
    const dialog = await screen.findByRole("dialog", { name: /Delete "Reading list/ });
    expect(dialog).toHaveTextContent("all 2 versions");
    expect(dialog).toHaveTextContent("Its address stops working");
    expect(dialog).toHaveTextContent("can't be undone");
    await user.click(within(dialog).getByRole("button", { name: "Delete page" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/pages"), { timeout: 4000 });
    await waitFor(
      () => expect(screen.queryByText("Reading list, week 12")).not.toBeInTheDocument(),
      {
        timeout: 4000,
      },
    );
  });

  it("opens the agent's chat with a starter when the owner wants changes", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/pages/zine-001", polvera);
    await user.click(await screen.findByRole("button", { name: "Ask Lesson Writer for changes" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/chat/${threadOf(AGENT.polLesson)}`),
    );
    expect(readDraft(threadOf(AGENT.polLesson))).toBe(
      'About the page "How a model reads a prompt" (zine-001, version 3): I\'d like to change ',
    );
  });
});

describe("page: not published", () => {
  it("says only the owner can see it and offers to publish the version", async () => {
    renderApp("/pages/lesson-attention", polvera);
    expect(
      await screen.findByRole("heading", { level: 2, name: "Not published yet" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Only you can see this page/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Publish version 1" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Take it down" })).toBeNull();
    expect(screen.queryByTestId("live-address")).toBeNull();
  });

  it("tells the agent's refused build apart from the page, in plain words", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/pages/lesson-attention", polvera);
    expect(await screen.findByText("The agent's last build had problems")).toBeInTheDocument();
    expect(screen.getByText(/Nothing from it was saved/)).toBeInTheDocument();
    expect(screen.getByText(/no front page/)).toBeInTheDocument();
    expect(screen.getByText(/script written straight onto it/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/index_missing|event_handler|422/);
    await user.click(screen.getByRole("button", { name: "Ask Lesson Writer to fix it" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/chat/${threadOf(AGENT.polLesson)}`),
    );
    expect(readDraft(threadOf(AGENT.polLesson))).toMatch(/was turned away with 2 problems/);
  });

  it("shows a publish that waits for the owner, and lets them review it", async () => {
    const user = userEvent.setup();
    renderApp("/pages/newsletter-welcome", polvera);
    const waiting = await screen.findByText("Waiting for your OK to publish version 1");
    expect(waiting).toBeInTheDocument();
    // the question is a plain consent card, with no character on it
    const card = waiting.closest(".polvo-card--consent");
    expect(card).not.toBeNull();
    expect(card!.querySelector(".polvo-agent-avatar, .polvo-character")).toBeNull();
    // the main button is replaced by the question
    expect(screen.queryByRole("button", { name: "Publish version 1" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Review" }));
    const ask = await screen.findByRole("dialog", { name: 'Publish "Welcome to the newsletter"?' });
    expect(await within(ask).findByText(/goes live at/)).toBeInTheDocument();
    await user.click(within(ask).getByRole("button", { name: "Publish" }));
    expect(await screen.findByRole("heading", { level: 2, name: "Live at" })).toBeInTheDocument();
    expect(screen.queryByText(/Waiting for your OK/)).toBeNull();
  });

  it("remembers that the owner said no", async () => {
    renderApp("/pages/about-polvera", polvera);
    expect(await screen.findByText("You said no to version 2")).toBeInTheDocument();
    expect(screen.getByText(/It was not published/)).toBeInTheDocument();
    // v2 carries two notes, in words
    const v2 = (await screen.findAllByTestId("version-row"))[0]!;
    expect(v2).toHaveTextContent("doesn't say which language");
    expect(v2).toHaveTextContent("no title");
    expect(screen.getByRole("button", { name: "Publish version 2" })).toBeInTheDocument();
  });
});

describe("page: preview", () => {
  it("shows the page in a sandboxed frame from the server's link, at phone or desktop width", async () => {
    const user = userEvent.setup();
    renderApp("/pages/zine-001", polvera);
    const frame = await screen.findByTitle(/Preview of How a model reads a prompt, version 3/);
    const sandbox = frame.getAttribute("sandbox") ?? "";
    expect(sandbox).toContain("allow-scripts");
    expect(sandbox).not.toContain("allow-same-origin");
    expect(frame.getAttribute("src")).toMatch(/^(blob:|data:text\/html)/);
    expect(frame.style.width).toBe("1100px");
    await user.click(screen.getByRole("radio", { name: "Phone" }));
    expect((await screen.findByTitle(/Preview of/)).style.width).toBe("390px");
    // another version has its own link
    await user.click(screen.getByRole("combobox", { name: "Version to preview" }));
    await user.click(await screen.findByRole("option", { name: "Version 2 (live)" }));
    expect(await screen.findByTitle(/version 2/)).toBeInTheDocument();
  });

  it("opens the preview in a new tab", async () => {
    const user = userEvent.setup();
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    renderApp("/pages/zine-001", polvera);
    await screen.findByTitle(/Preview of/);
    await user.click(screen.getByRole("button", { name: "Open in a new tab" }));
    expect(open).toHaveBeenCalledTimes(1);
    expect(String(open.mock.calls[0]![0])).toMatch(/^(blob:|data:)/);
    open.mockRestore();
  });

  it("asks the server for a fresh link only when it needs one", async () => {
    const { server } = renderApp("/pages/zine-001", polvera);
    await screen.findByTitle(/Preview of/);
    const first = (await (
      await api(server, "/pages/zine-001/deployments/3/preview", { method: "POST" })
    ).json()) as { previewUrl: string; previewExpiresAt: string };
    expect(Date.parse(first.previewExpiresAt)).toBeGreaterThan(Date.now());
    const detail = (await (await api(server, "/pages/zine-001")).json()) as {
      deployments: { version: number; previewExpiresAt: string | null }[];
    };
    expect(detail.deployments.find((d) => d.version === 3)?.previewExpiresAt).toBe(
      first.previewExpiresAt,
    );
    expect(detail.deployments.find((d) => d.version === 1)?.previewExpiresAt).toBeNull();
  });
});

describe("page: not found", () => {
  it("says the page is gone and leaves the way home", async () => {
    renderApp("/pages/no-such-page", polvera);
    expect(await screen.findByText("This page is gone")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Back" })).toBeInTheDocument();
  });

  it("does not show another space's page", async () => {
    renderApp("/pages/changelog", polvera);
    expect(await screen.findByText("This page is gone")).toBeInTheDocument();
  });
});

describe("pages contract (what the mock answers matches packages/pages)", () => {
  it("lists { pages } and gets { page, deployments } with server-built addresses", async () => {
    const { server } = renderApp("/pages", polvera);
    await screen.findAllByTestId("page-row");
    const list = (await (await api(server, "/pages")).json()) as {
      pages: {
        name: string;
        status: string;
        liveUrl: string | null;
        liveVersion: number | null;
        latestVersion: number | null;
      }[];
    };
    const zine = list.pages.find((p) => p.name === "zine-001")!;
    expect(zine).toMatchObject({ status: "live", liveVersion: 2, latestVersion: 3 });
    expect(zine.liveUrl).toBe("http://127.0.0.1:4430/polvera/zine-001/");
    expect(list.pages.find((p) => p.name === "lesson-attention")!.liveUrl).toBeNull();
    const one = (await (await api(server, "/pages/zine-001")).json()) as {
      page: unknown;
      deployments: { version: number; live: boolean; checksum: string }[];
    };
    expect(one.deployments.map((d) => d.version)).toEqual([3, 2, 1]);
    expect(one.deployments.filter((d) => d.live).map((d) => d.version)).toEqual([2]);
  });

  it("asks before it publishes: 'needs_approval' first, 'ok' only after an approval", async () => {
    const { server } = renderApp("/pages", polvera);
    await screen.findAllByTestId("page-row");
    const post = async (body: unknown) =>
      (await (
        await api(server, "/pages/zine-001/publish", { method: "POST", body: JSON.stringify(body) })
      ).json()) as {
        status?: string;
        approvalId?: string;
        liveUrl?: string;
        error?: { message: string };
      };
    const asked = await post({ version: 3 });
    expect(asked.status).toBe("needs_approval");
    // not yet: still waiting
    const early = await api(server, "/pages/zine-001/publish", {
      method: "POST",
      body: JSON.stringify({ approvalId: asked.approvalId }),
    });
    expect(early.status).toBe(409);
    await api(server, `/approvals/${asked.approvalId}/decision`, {
      method: "POST",
      body: JSON.stringify({ decision: "approve" }),
    });
    const done = await post({ approvalId: asked.approvalId });
    expect(done).toMatchObject({
      status: "ok",
      version: 3,
      liveUrl: "http://127.0.0.1:4430/polvera/zine-001/",
    });
    // the approval is consumed once
    const again = await api(server, "/pages/zine-001/publish", {
      method: "POST",
      body: JSON.stringify({ approvalId: asked.approvalId }),
    });
    expect(again.status).toBe(409);
    // the live version is refused
    const live = await api(server, "/pages/zine-001/publish", {
      method: "POST",
      body: JSON.stringify({ version: 3 }),
    });
    expect(live.status).toBe(409);
  });

  it("publishes what was approved elsewhere, as the real host does", async () => {
    const { server } = renderApp("/pages", polvera);
    await screen.findAllByTestId("page-row");
    const pending = (await (await api(server, "/approvals?status=pending")).json()) as {
      items: { id: string; kind: string; details: { label: string; value: string }[] }[];
    };
    const mine = pending.items.find((a) => a.kind === "page_publish")!;
    expect(mine.details.find((d) => d.label === "Page")?.value).toBe(
      "Welcome to the newsletter (newsletter-welcome)",
    );
    await api(server, `/approvals/${mine.id}/decision`, {
      method: "POST",
      body: JSON.stringify({ decision: "approve" }),
    });
    const page = (await (await api(server, "/pages/newsletter-welcome")).json()) as {
      page: { status: string; liveVersion: number };
    };
    expect(page.page).toMatchObject({ status: "live", liveVersion: 1 });
  });

  it("deletes with 204 and no body; unpublish answers { page }", async () => {
    const { server } = renderApp("/pages", polvera);
    await screen.findAllByTestId("page-row");
    const down = (await (
      await api(server, "/pages/reading-list/unpublish", { method: "POST" })
    ).json()) as {
      page: { status: string; liveUrl: string | null };
    };
    expect(down.page).toMatchObject({ status: "unpublished", liveUrl: null });
    const del = await api(server, "/pages/reading-list", { method: "DELETE" });
    expect(del.status).toBe(204);
    expect((await api(server, "/pages/reading-list")).status).toBe(404);
  });
});

describe("words and helpers", () => {
  it("states", () => {
    const base = {
      id: "1",
      name: "a",
      title: "A",
      target: "local" as const,
      publishedAt: null,
      createdAt: "",
      updatedAt: "",
      liveUrl: null,
    };
    expect(stateOf({ ...base, status: "draft", liveVersion: null, latestVersion: 1 })).toBe(
      "never",
    );
    expect(stateOf({ ...base, status: "unpublished", liveVersion: null, latestVersion: 1 })).toBe(
      "offline",
    );
    expect(stateOf({ ...base, status: "live", liveVersion: 2, latestVersion: 2 })).toBe("live");
    expect(stateOf({ ...base, status: "live", liveVersion: 2, latestVersion: 3 })).toBe(
      "live-newer",
    );
  });

  it("puts the server's notes in plain words, never a rule or a file", () => {
    for (const raw of [
      "index.html: 3 image(s) without alt text (first on line 9).",
      "index.html: <html> has no lang attribute.",
      "index.html: the page has no <title>.",
      'index.html: no <meta name="viewport">; phones will zoom out.',
      "something unexpected",
    ]) {
      const plain = plainWarning(raw);
      expect(plain).not.toMatch(/index\.html|alt|attribute|<|line \d/);
      expect(plain.endsWith(".")).toBe(true);
    }
    expect(plainWarning("index.html: 1 image(s) without alt text (first on line 9).")).toMatch(
      /^One picture/,
    );
    expect(plainIssue({ reason: "secret", message: "x" }).text).toMatch(/password or a key/);
    expect(plainIssue({ reason: "weird", message: "Plain message." }).text).toBe("Plain message.");
    expect(plainIssue({ reason: "weird", message: "m", file: "a.html", line: 3 }).where).toBe(
      "a.html, line 3",
    );
  });

  it("shortens an address for reading", () => {
    expect(shortAddress("http://127.0.0.1:4430/polvera/x/")).toBe("127.0.0.1:4430/polvera/x");
  });

  it("renews a preview link a minute before it ends, and never in a tight loop", () => {
    const now = Date.parse("2026-01-01T00:00:00Z");
    expect(previewRenewDelay("2026-01-01T00:03:00Z", now)).toBe(120_000);
    expect(previewRenewDelay("2026-01-01T00:00:30Z", now)).toBe(PREVIEW_RENEW_MIN_MS);
    expect(previewRenewDelay("not a date", now)).toBe(PREVIEW_RENEW_MIN_MS);
    expect(previewRenewDelay("2036-01-01T00:00:00Z", now)).toBeLessThanOrEqual(2 ** 31 - 1);
  });
});

describe("stub viewport import stays used", () => {
  it("tablet", async () => {
    stubViewport("tablet");
    renderApp("/pages", polvera);
    expect((await screen.findAllByTestId("page-row")).length).toBeGreaterThan(0);
  });
});
