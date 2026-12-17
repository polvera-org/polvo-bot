import type { TabLayoutDto } from "@polvo/shared";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { SPACE } from "../src/mock/fixtures/ids";
import { REFUSED_WORDS, refusedMemoryOf } from "../src/layout/panes/useStage";
import { CHAT } from "../src/mock/fixtures/orchestration";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { plainLayout, saveV1, saveV2, savedContents, v1Key, v2Key } from "./tabs-storage";
import { mountApp, renderApp, startMockServer } from "./helpers";

/*
 * The open tabs follow the owner (blueprint 2.9), in the app on the mock: the v1 tabs of 0.5.4 come
 * over, every change reaches the server, a document from the server is taken without moving the
 * screen, and a cache the app had to repair is said once.
 */

const polvera = { spaceId: SPACE.polvera };
const GLOSSARY = /^Zine Editor, Glossary for the zine/;
const COVER = /^Zine Editor, Cover ideas for issue 3/;
const QUESTIONS = /^Zine Editor, Reader questions from the newsletter/;
type Server = ReturnType<typeof renderApp>["server"];

const strip = async () =>
  within(await screen.findByRole("tablist", { name: "Open chats" }, { timeout: 3000 }));
const names = async () =>
  (await strip()).getAllByRole("tab").map((t) => t.getAttribute("aria-label") ?? "");

async function serverLayout(server: Server): Promise<TabLayoutDto> {
  const res = await server.fetch("/api/me/tab-layout", {
    headers: { "x-space-id": SPACE.polvera },
  });
  return (await res.json()) as TabLayoutDto;
}

const serverContents = (dto: TabLayoutDto) =>
  (dto.layout?.tabs ?? []).map((t) => (t.root.t === "leaf" ? t.root.c : null));

describe("tabs on the server", () => {
  it("the v1 tabs of before appear after the upgrade, in order; the v1 key stays; the server gets them", async () => {
    saveV1(SPACE.polvera, [CHAT.zineCover, CHAT.zineQuestions]);
    const v1 = localStorage.getItem(v1Key(SPACE.polvera));
    const { server } = renderApp(`/chat/${CHAT.zineGlossary}`, polvera);
    await (await strip()).findByRole("tab", { name: GLOSSARY });
    await waitFor(async () => {
      const n = await names();
      expect(n).toHaveLength(3);
      expect(n[0]).toMatch(COVER);
      expect(n[1]).toMatch(QUESTIONS);
      expect(n[2]).toMatch(GLOSSARY);
    });
    expect(localStorage.getItem(v1Key(SPACE.polvera))).toBe(v1);
    await waitFor(async () =>
      expect(serverContents(await serverLayout(server))).toEqual([
        CHAT.zineCover,
        CHAT.zineQuestions,
        CHAT.zineGlossary,
      ]),
    );
  });

  it("a close reaches the server", async () => {
    saveV2(SPACE.polvera, [CHAT.zineCover, CHAT.zineGlossary]);
    const { server } = renderApp(`/chat/${CHAT.zineGlossary}`, polvera);
    const tabs = await strip();
    await tabs.findByRole("tab", { name: COVER });
    await waitFor(async () => expect((await serverLayout(server)).rev).toBeGreaterThan(0));
    fireEvent.click(
      tabs.getByRole("button", { name: /^Close the tab "Zine Editor · Cover ideas/ }),
    );
    await waitFor(async () =>
      expect(serverContents(await serverLayout(server))).toEqual([CHAT.zineGlossary]),
    );
  });

  it("a document from the server is taken without moving the screen; the chat on screen stays as a tab at the end", async () => {
    saveV2(SPACE.polvera, [CHAT.zineGlossary]);
    const { server, router } = renderApp(`/chat/${CHAT.zineGlossary}`, polvera);
    await (await strip()).findByRole("tab", { name: GLOSSARY });
    await waitFor(async () => expect((await serverLayout(server)).rev).toBeGreaterThan(0));
    // Another device saved its own tabs (the cover and the questions, not the glossary).
    const res = await server.fetch("/api/me/tab-layout", {
      method: "PUT",
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      body: JSON.stringify({ layout: plainLayout([CHAT.zineCover, CHAT.zineQuestions], 9) }),
    });
    expect(res.status).toBe(200);
    const historyBefore = router.state.historyAction;
    fireEvent(window, new Event("focus"));
    await waitFor(async () => {
      const n = await names();
      expect(n).toHaveLength(3);
      expect(n[0]).toMatch(COVER);
      expect(n[1]).toMatch(QUESTIONS);
      expect(n[2]).toMatch(GLOSSARY);
    });
    expect(router.state.location.pathname).toBe(`/chat/${CHAT.zineGlossary}`);
    expect(router.state.historyAction).toBe(historyBefore);
    // The added tab is this device's change: it goes to the server too.
    await waitFor(async () =>
      expect(serverContents(await serverLayout(server))).toEqual([
        CHAT.zineCover,
        CHAT.zineQuestions,
        CHAT.zineGlossary,
      ]),
    );
  });

  it("a document from the server that holds the chat on screen is taken without writing back (no echo)", async () => {
    saveV2(SPACE.polvera, [CHAT.zineGlossary]);
    const { server } = renderApp(`/chat/${CHAT.zineGlossary}`, polvera);
    await (await strip()).findByRole("tab", { name: GLOSSARY });
    await waitFor(async () => expect((await serverLayout(server)).rev).toBeGreaterThan(0));
    // Another device: the cover, then the glossary looked at long ago (`at` 1).
    await server.fetch("/api/me/tab-layout", {
      method: "PUT",
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      body: JSON.stringify({ layout: plainLayout([CHAT.zineCover, CHAT.zineGlossary], 9) }),
    });
    const rev = (await serverLayout(server)).rev;
    fireEvent(window, new Event("focus"));
    await waitFor(async () => expect((await names())[0]).toMatch(COVER));
    // Longer than the push's 400 ms debounce: nothing was sent back.
    await new Promise((r) => setTimeout(r, 900));
    expect((await serverLayout(server)).rev).toBe(rev);
  });

  it("a browser that never synced takes the tabs another device saved, and says which of its own did not come over", async () => {
    // This browser's v1 tabs: the cover, the questions and the glossary (on screen).
    saveV1(SPACE.polvera, [CHAT.zineCover, CHAT.zineQuestions, CHAT.zineGlossary]);
    const startup = startMockServer();
    // Another device already saved the questions alone.
    const res = await startup.fetch("/api/me/tab-layout", {
      method: "PUT",
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      body: JSON.stringify({ layout: plainLayout([CHAT.zineQuestions], 9) }),
    });
    expect(res.status).toBe(200);
    setActiveSpaceId(SPACE.polvera);
    const { router } = mountApp(`/chat/${CHAT.zineGlossary}`);
    // The cover did not come over (the glossary is on screen and comes back as a tab).
    expect(
      await screen.findByText("1 open tab from this browser wasn't carried over."),
    ).toBeInTheDocument();
    await waitFor(async () => {
      const n = await names();
      expect(n).toHaveLength(2);
      expect(n[0]).toMatch(QUESTIONS);
      expect(n[1]).toMatch(GLOSSARY);
    });
    expect(router.state.location.pathname).toBe(`/chat/${CHAT.zineGlossary}`);
  });

  it("tabs the server refuses stay in this browser, and that is said once", async () => {
    saveV2(SPACE.polvera, [CHAT.zineCover]);
    const { server } = renderApp(`/chat/${CHAT.zineGlossary}`, polvera);
    const real = server.fetch.bind(server);
    let refused = 0;
    vi.spyOn(server, "fetch").mockImplementation((url, init) => {
      if (String(url).includes("/me/tab-layout") && init?.method === "PUT") {
        refused++;
        return Promise.resolve(
          new Response(JSON.stringify({ error: { code: "too_large", message: "no" } }), {
            status: 413,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return real(url, init);
    });
    await (await strip()).findByRole("tab", { name: GLOSSARY });
    expect(await screen.findByText(REFUSED_WORDS, {}, { timeout: 3000 })).toBeInTheDocument();
    expect(savedContents(SPACE.polvera)).toEqual([CHAT.zineCover, CHAT.zineGlossary]);
    expect(refused).toBe(1);
    expect(screen.getAllByText(REFUSED_WORDS)).toHaveLength(1);
    // A reload in the same tab touches the tab on screen (a new document): it is sent and refused
    // again, but not said again.
    cleanup();
    mountApp(`/chat/${CHAT.zineGlossary}`);
    await (await strip()).findByRole("tab", { name: GLOSSARY });
    await waitFor(() => expect(refused).toBe(2));
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.queryByText(REFUSED_WORDS)).toBeNull();
    expect(savedContents(SPACE.polvera)).toEqual([CHAT.zineCover, CHAT.zineGlossary]);
  });

  it("tabs it had to drop from a damaged cache are said once, in a small notice", async () => {
    const { tabs } = plainLayout([CHAT.zineCover, CHAT.zineGlossary]);
    const broken = { ...tabs[0]!, root: { t: "leaf", id: "bad", c: CHAT.zineCover }, focus: "bad" };
    localStorage.setItem(
      v2Key(SPACE.polvera),
      JSON.stringify({ v: 2, rev: null, dirty: false, tabs: [broken, tabs[1]] }),
    );
    renderApp(`/chat/${CHAT.zineGlossary}`, polvera);
    await (await strip()).findByRole("tab", { name: GLOSSARY });
    expect(await screen.findByText("1 open tab couldn't be restored.")).toBeInTheDocument();
    await waitFor(() => expect(savedContents(SPACE.polvera)).toEqual([CHAT.zineGlossary]));
    expect(screen.getAllByText("1 open tab couldn't be restored.")).toHaveLength(1);
  });
});

describe("the refused documents a tab session keeps", () => {
  it("are still known on the page when session storage cannot be written (full)", () => {
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    try {
      const memory = refusedMemoryOf("space-full");
      memory.set(["h1"]);
      expect(memory.get()).toEqual(["h1"]);
      // A sync started later (a space switch) gets the same memory, still holding it.
      expect(refusedMemoryOf("space-full").get()).toEqual(["h1"]);
      expect(refusedMemoryOf("space-full")).toBe(memory);
    } finally {
      write.mockRestore();
    }
  });

  it("merge what the session holds with what the page knows", () => {
    sessionStorage.setItem("polvo.tabs.refused.space-merge", JSON.stringify(["s1"]));
    const memory = refusedMemoryOf("space-merge");
    expect(memory.get()).toEqual(["s1"]);
    memory.set(["s1", "p1"]);
    expect(memory.get()).toEqual(["s1", "p1"]);
    memory.set([]);
    expect(memory.get()).toEqual([]);
    expect(sessionStorage.getItem("polvo.tabs.refused.space-merge")).toBeNull();
  });
});
