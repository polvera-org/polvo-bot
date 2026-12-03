import { ToastProvider } from "@polvo/ui";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { act, render, type RenderResult } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { RouterProvider } from "react-router";
import { vi } from "vitest";

import { createQueryClient } from "../src/api/queryClient";
import { PHONE_QUERY, TABLET_QUERY, type Viewport } from "../src/lib/viewport";
import { configureMockServer, type MockServer } from "../src/mock";
import { createTestRouter } from "../src/router";
import { setActiveSpaceId } from "../src/state/activeSpace";

/**
 * Mock transport on, a fresh in-memory mock server, zero latency, instant runs. `resume: false`
 * keeps the fixture run that is in flight exactly where the fixture left it (a "working" agent).
 */
export function startMockServer(opts: { resume?: boolean } = {}): MockServer {
  vi.stubEnv("VITE_MOCK", "1");
  setActiveSpaceId(null);
  return configureMockServer({ storage: null, latency: [0, 0], pace: 0, ...opts });
}

/**
 * Load the markdown editor's chunk ahead (in `beforeAll`). The first import of Tiptap in a test
 * file is a cold transform of most of a second, before any screen asserts; a browser that has
 * shown one editor has the chunk cached the same way.
 */
export async function warmMarkdownEditor(): Promise<void> {
  await import("../src/components/MarkdownEditorSurface");
}

/**
 * Click into a markdown editor and put the caret after its last character. jsdom lays nothing
 * out, so a click cannot say where in the text it landed (the caret stays at the start); the
 * selection is set as a click at the end would set it, and the editor reads it from the DOM.
 */
export async function clickToEnd(user: UserEvent, box: HTMLElement): Promise<void> {
  await user.click(box);
  act(() => {
    const texts = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    let last: Node = box;
    while (texts.nextNode()) last = texts.currentNode;
    const range = document.createRange();
    range.selectNodeContents(last);
    range.collapse(false);
    const selection = getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });
}

/** Pretend the window is this wide (see `src/lib/viewport.ts`). Default in jsdom: desktop. */
export function stubViewport(viewport: Viewport): void {
  const query = viewport === "phone" ? PHONE_QUERY : viewport === "tablet" ? TABLET_QUERY : "";
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: media === query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

type Router = ReturnType<typeof createTestRouter>;
export type MountedApp = RenderResult & { router: Router; queryClient: QueryClient };

/** The whole app (guards, layout, routes) at `path`, on a fresh mock. */
export function renderApp(
  path = "/",
  opts: { spaceId?: string; resume?: boolean; viewport?: Viewport; state?: unknown } = {},
): MountedApp & { server: MockServer } {
  const server = startMockServer(opts.resume === undefined ? {} : { resume: opts.resume });
  if (opts.viewport) stubViewport(opts.viewport);
  if (opts.spaceId) setActiveSpaceId(opts.spaceId);
  return { ...mountApp(path, opts.state), server };
}

/**
 * Mount the app on the current mock (a "reload": new query cache, same mock data). `state`: the
 * entry's navigation state (`START_CALL` for a call screen reached through the Call button).
 */
export function mountApp(path = "/", state?: unknown): MountedApp {
  const router = createTestRouter(path, state);
  const queryClient = createQueryClient();
  queryClient.setDefaultOptions({
    ...queryClient.getDefaultOptions(),
    queries: { ...queryClient.getDefaultOptions().queries, retry: false },
  });
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { ...utils, router, queryClient };
}
