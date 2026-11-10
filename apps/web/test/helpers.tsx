import { ToastProvider } from "@polvo/ui";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { render, type RenderResult } from "@testing-library/react";
import { RouterProvider } from "react-router";
import { vi } from "vitest";

import { createQueryClient } from "../src/api/queryClient";
import { configureMockServer, type MockServer } from "../src/mock";
import { createTestRouter } from "../src/router";
import { setActiveSpaceId } from "../src/state/activeSpace";

/** Mock transport on, a fresh in-memory mock server, zero latency, instant runs. */
export function startMockServer(): MockServer {
  vi.stubEnv("VITE_MOCK", "1");
  setActiveSpaceId(null);
  return configureMockServer({ storage: null, latency: [0, 0], pace: 0 });
}

type Router = ReturnType<typeof createTestRouter>;
export type MountedApp = RenderResult & { router: Router; queryClient: QueryClient };

/** The whole app (guards, layout, routes) at `path`, on a fresh mock. */
export function renderApp(
  path = "/",
  opts: { spaceId?: string } = {},
): MountedApp & { server: MockServer } {
  const server = startMockServer();
  if (opts.spaceId) setActiveSpaceId(opts.spaceId);
  return { ...mountApp(path), server };
}

/** Mount the app on the current mock (a "reload": new query cache, same mock data). */
export function mountApp(path = "/"): MountedApp {
  const router = createTestRouter(path);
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
