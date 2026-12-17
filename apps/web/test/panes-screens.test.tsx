// The chat and file screens render from props, with no route param naming them: a pane host
// (multiplexing blueprint 2.6) mounts them under a route of its own. Outside a pane they are the
// routed screens of today; inside one, only the active pane speaks for the window.
import type { ThreadWorkspaceDto } from "@polvo/shared";
import { ToastProvider } from "@polvo/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createQueryClient } from "../src/api/queryClient";
import { BarSlot } from "../src/layout/barSlot";
import { PaneContext, type PaneInfo } from "../src/layout/panes/paneContext";
import { AGENT, K, SPACE, threadOf, WORKSPACE } from "../src/mock/fixtures/ids";
import { fid } from "../src/mock/ids";
import { SetupPanel } from "../src/routes/chat/SetupPanel";
import { ChatPane } from "../src/routes/chat/ThreadScreen";
import { FilePane } from "../src/routes/folders/FileScreen";
import { SpaceFilePane } from "../src/routes/folders/SpaceFileScreen";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { startMockServer, stubViewport } from "./helpers";

// every request the app sends: a hidden pane must not mark its chat read
/** The file's text is on screen (highlighting may split it into spans once its chunk loads). */
const fileShows = (text: string) =>
  waitFor(() => expect(document.querySelector(".file-screen")?.textContent).toContain(text));

const sent = vi.hoisted(() => [] as { url: string; method: string }[]);
vi.mock("../src/api/transport", async (orig) => {
  const real = await orig<typeof import("../src/api/transport")>();
  return {
    ...real,
    transportFetch: (url: string, init: RequestInit) => {
      sent.push({ url, method: init.method ?? "GET" });
      return real.transportFetch(url, init);
    },
  };
});

afterEach(() => {
  sent.length = 0;
  document.title = "";
});

const ZINE_CHAT = threadOf(AGENT.polZine);
const BOOK = WORKSPACE.polBook;

const pane = (over: Partial<PaneInfo> = {}): PaneInfo => ({
  tabId: "tab-1",
  leafId: "leaf-1",
  active: true,
  grouped: false,
  shown: true,
  ...over,
});

/**
 * Mount `screen` on a route that names nothing (`/host`), the way a pane host does, with the
 * top bar's end as a real element. `info`: the pane it is drawn in (none: a routed screen).
 */
function mountPane(node: ReactNode, opts: { info?: PaneInfo | null; spaceId?: string } = {}) {
  const server = startMockServer();
  setActiveSpaceId(opts.spaceId ?? SPACE.polvera);
  const slot = document.createElement("div");
  slot.dataset.testid = "bar-slot";
  document.body.append(slot);
  const queryClient = createQueryClient();
  queryClient.setDefaultOptions({
    ...queryClient.getDefaultOptions(),
    queries: { ...queryClient.getDefaultOptions().queries, retry: false },
  });
  const router = createMemoryRouter(
    [
      {
        path: "/host",
        element: (
          <BarSlot.Provider value={slot}>
            <PaneContext.Provider value={opts.info ?? null}>{node}</PaneContext.Provider>
          </BarSlot.Provider>
        ),
      },
    ],
    { initialEntries: ["/host"] },
  );
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { ...utils, router, server, slot };
}

const reads = () => sent.filter((r) => r.method === "POST" && /\/read$/.test(r.url));

describe("pane screens render from props", () => {
  it("a chat by its id, with no :threadId in the address", async () => {
    const { router, slot } = mountPane(<ChatPane threadId={ZINE_CHAT} />);
    expect(await screen.findByPlaceholderText("Message Zine Editor")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/host");
    // a routed screen (no pane): it names the browser tab and fills the top bar's end
    await waitFor(() => expect(document.title).toBe("Zine Editor · Polvo"));
    expect(slot.childElementCount).toBeGreaterThan(0);
  });

  it("a folder's file by folder id and path", async () => {
    mountPane(<FilePane workspaceId={BOOK} path="src/index.ts" />);
    await fileShows("export const book = true;");
    await waitFor(() => expect(document.title).toBe("index.ts · Polvo"));
  });

  it("a space file by its path", async () => {
    mountPane(<SpaceFilePane path="zine-editor/MEMORY.md" />);
    expect(await screen.findByRole("heading", { name: "Memory" })).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe("MEMORY.md · Zine Editor · Polvo"));
  });

  it("opens the chat's Changes sheet when pointed to it", async () => {
    mountPane(<ChatPane threadId={ZINE_CHAT} openChanges />);
    expect(await screen.findByRole("dialog", { name: /Changes/ })).toBeInTheDocument();
  });
});

describe("in a pane, only the active one speaks for the window", () => {
  it("an active pane names the browser tab and fills the top bar", async () => {
    const { slot } = mountPane(<ChatPane threadId={ZINE_CHAT} />, { info: pane() });
    await screen.findByPlaceholderText("Message Zine Editor");
    await waitFor(() => expect(document.title).toBe("Zine Editor · Polvo"));
    expect(slot.childElementCount).toBeGreaterThan(0);
  });

  it("a pane that is not active leaves the title and the top bar alone", async () => {
    document.title = "Elsewhere · Polvo";
    const { slot } = mountPane(<ChatPane threadId={ZINE_CHAT} />, {
      info: pane({ active: false, grouped: true }),
    });
    await screen.findByPlaceholderText("Message Zine Editor");
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(document.title).toBe("Elsewhere · Polvo");
    expect(slot.childElementCount).toBe(0);
  });

  it("a file's own bar is drawn in a plain tab; in a group the pane header stands for it and its controls go to the top bar while active", async () => {
    const plain = mountPane(<FilePane workspaceId={BOOK} path="src/index.ts" />, { info: pane() });
    await fileShows("export const book = true;");
    expect(screen.getByRole("button", { name: "Refresh" })).toBeInTheDocument();
    expect(within(plain.slot).queryByRole("button", { name: "Refresh" })).toBeNull();
    plain.unmount();
    plain.slot.remove();

    const active = mountPane(<FilePane workspaceId={BOOK} path="src/index.ts" />, {
      info: pane({ grouped: true }),
    });
    await fileShows("export const book = true;");
    expect(document.querySelector(".polvo-screen__bar")).toBeNull();
    expect(within(active.slot).getByRole("button", { name: "Refresh" })).toBeInTheDocument();
    // the heading stays for screen readers
    expect(screen.getByRole("heading", { name: "index.ts", level: 1 })).toBeInTheDocument();
    active.unmount();
    active.slot.remove();

    const beside = mountPane(<FilePane workspaceId={BOOK} path="src/index.ts" />, {
      info: pane({ grouped: true, active: false }),
    });
    await fileShows("export const book = true;");
    expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
    expect(beside.slot.childElementCount).toBe(0);
  });

  it("on a phone, a chat has its bar in a plain tab and none in a group", async () => {
    stubViewport("phone");
    const plain = mountPane(<ChatPane threadId={ZINE_CHAT} />, { info: pane() });
    await screen.findByPlaceholderText("Message Zine Editor");
    expect(screen.getByRole("button", { name: /^Back/ })).toBeInTheDocument();
    plain.unmount();
    plain.slot.remove();

    mountPane(<ChatPane threadId={ZINE_CHAT} />, { info: pane({ grouped: true }) });
    await screen.findByPlaceholderText("Message Zine Editor");
    expect(screen.queryByRole("button", { name: /^Back/ })).toBeNull();
    vi.unstubAllGlobals();
  });
});

describe("reading and keys follow the pane", () => {
  /** A chat of the space that holds something unread at the start. */
  async function unreadChat(server: ReturnType<typeof startMockServer>, spaceId: string) {
    const res = await server.fetch("/api/threads", { headers: { "x-space-id": spaceId } });
    const { items } = (await res.json()) as { items: { id: string; unreadCount: number }[] };
    return items.find((t) => t.unreadCount > 0)?.id;
  }

  it("a chat hidden by zoom is not marked read; shown, it is", async () => {
    const probe = startMockServer();
    let spaceId = SPACE.polvera;
    let id = await unreadChat(probe, spaceId);
    if (!id) {
      spaceId = SPACE.cobu;
      id = await unreadChat(probe, spaceId);
    }
    expect(id).toBeDefined();

    const hidden = mountPane(<ChatPane threadId={id!} />, {
      info: pane({ shown: false, active: false, grouped: true }),
      spaceId,
    });
    await screen.findByPlaceholderText(/^Message /);
    await act(() => new Promise((r) => setTimeout(r, 100)));
    expect(reads()).toEqual([]);
    hidden.unmount();
    hidden.slot.remove();

    mountPane(<ChatPane threadId={id!} />, { info: pane(), spaceId });
    await screen.findByPlaceholderText(/^Message /);
    await waitFor(() => expect(reads().map((r) => r.url)).toEqual([`/api/threads/${id}/read`]));
  });

  it("Ctrl+S saves a space file from the active pane only", async () => {
    const edit = async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
      const box = await screen.findByRole("textbox");
      fireEvent.change(box, { target: { value: "# Memory\n\nchanged\n" } });
      fireEvent.keyDown(window, { key: "s", ctrlKey: true });
      await act(() => new Promise((r) => setTimeout(r, 50)));
    };
    const saves = () => sent.filter((r) => r.method === "PUT" && /space-files/.test(r.url));

    // (Edit is in the screen's own bar: a pane that is not active, in a tab without headers)
    const idle = mountPane(<SpaceFilePane path="zine-editor/MEMORY.md" />, {
      info: pane({ active: false }),
    });
    await edit();
    expect(saves()).toEqual([]);
    idle.unmount();
    idle.slot.remove();

    mountPane(<SpaceFilePane path="zine-editor/MEMORY.md" />, { info: pane() });
    await edit();
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(within(document.body).getByText("MEMORY.md saved")).toBeInTheDocument();
  });
});

describe("the setup panel in a pane", () => {
  const NOTES = fid(K.workspace, 202);
  const ws: ThreadWorkspaceDto = {
    harness: "claude",
    model: null,
    folders: [
      {
        workspaceId: BOOK,
        name: "book",
        kind: "git",
        primary: true,
        baseBranch: "main",
        defaultBaseBranch: "main",
        branch: "agent/zine",
        remoteBranch: null,
        behind: 0,
        ahead: 0,
        changes: "none",
        status: "ready",
      },
      {
        workspaceId: NOTES,
        name: "zine-notes",
        kind: "git",
        primary: false,
        baseBranch: "main",
        defaultBaseBranch: "main",
        branch: "agent/zine",
        remoteBranch: null,
        behind: 0,
        ahead: 0,
        changes: "none",
        status: "ready",
      },
    ],
    agentDefaults: [],
    maxFolders: 5,
  };
  const panel = (key?: string) => (
    <SetupPanel
      key={key}
      ws={ws}
      agentName="Zine Editor"
      started
      sessionId={null}
      busy={false}
      onApply={() => undefined}
      onClose={() => undefined}
      frame={(body, foot) => (
        <section aria-label="Setup">
          {body}
          {foot}
        </section>
      )}
    />
  );

  /** Leave the start folder and Apply: the calm step (Switch, Cancel) shows. Then Escape on the window. */
  async function escapeOnCalmStep() {
    const setup = within(await screen.findByRole("region", { name: "Setup" }));
    // another start folder hands the conversation over: Apply asks first
    fireEvent.click(await setup.findByRole("button", { name: "Start in zine-notes" }));
    fireEvent.click(setup.getByRole("button", { name: "Apply" }));
    expect(setup.getByRole("button", { name: "Switch" })).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "Escape" });
    return setup;
  }

  it("Escape steps back from the calm step only in the active pane", async () => {
    const idle = mountPane(panel(), { info: pane({ active: false, grouped: true }) });
    const quiet = await escapeOnCalmStep();
    expect(quiet.getByRole("button", { name: "Switch" })).toBeInTheDocument();
    expect(quiet.queryByRole("button", { name: "Apply" })).toBeNull();
    idle.unmount();
    idle.slot.remove();

    mountPane(panel(), { info: pane() });
    const heard = await escapeOnCalmStep();
    expect(heard.getByRole("button", { name: "Apply" })).toBeInTheDocument();
    expect(heard.queryByRole("button", { name: "Switch" })).toBeNull();
  });

  it("twice on the page, each panel names its own sections", async () => {
    mountPane(
      <>
        {panel("one")}
        {panel("two")}
      </>,
      { info: pane() },
    );
    const panels = await screen.findAllByRole("region", { name: "Setup" });
    expect(panels).toHaveLength(2);
    const labelled = panels.flatMap((p) =>
      [...p.querySelectorAll("section[aria-labelledby]")].map((s) =>
        s.getAttribute("aria-labelledby")!,
      ),
    );
    expect(labelled).toHaveLength(4);
    expect(new Set(labelled).size).toBe(4);
    for (const id of labelled) expect(document.querySelectorAll(`[id="${id}"]`)).toHaveLength(1);
  });
});
