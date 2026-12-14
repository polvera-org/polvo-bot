// `useNavPrefs` on the mock: empty lists until the read answers, a save shows at once, the server's
// answer replaces it, a failed save goes back to the lists before with a danger toast, and a save
// sends only the list it names.
import { ToastProvider } from "@polvo/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { useNavPrefs } from "../src/api/navPrefs";
import { createQueryClient } from "../src/api/queryClient";
import { AGENT, SPACE } from "../src/mock/fixtures/ids";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { startMockServer } from "./helpers";

function setup() {
  const server = startMockServer();
  setActiveSpaceId(SPACE.polvera);
  const queryClient = createQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>{children}</ToastProvider>
    </QueryClientProvider>
  );
  return { server, ...renderHook(() => useNavPrefs(), { wrapper }) };
}

describe("useNavPrefs", () => {
  it("is empty until the read answers, then keeps what a save wrote", async () => {
    const { result } = setup();
    expect(result.current.sectionOrder).toEqual([]);
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => result.current.save({ sectionOrder: ["chats", "overview"] }));
    await waitFor(() => expect(result.current.sectionOrder).toEqual(["chats", "overview"]));
    act(() => result.current.save({ agentOrder: [AGENT.polZine] }));
    await waitFor(() => expect(result.current.agentOrder).toEqual([AGENT.polZine]));
    // The first list is still there: each save sent only its own list.
    expect(result.current.sectionOrder).toEqual(["chats", "overview"]);
  });

  it("a save shows at once, before the server answers", async () => {
    const { result, server } = setup();
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    const real = server.fetch;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    vi.spyOn(server, "fetch").mockImplementation(async (u, i) => {
      if (i?.method === "PUT") await gate;
      return real(u, i);
    });
    act(() => result.current.save({ sectionOrder: ["folders"] }));
    await waitFor(() => expect(result.current.sectionOrder).toEqual(["folders"]));
    release();
    await waitFor(() => expect(result.current.sectionOrder).toEqual(["folders"]));
  });

  it("a failed save puts the lists back and says so", async () => {
    const { result, server } = setup();
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => result.current.save({ sectionOrder: ["review"] }));
    await waitFor(() => expect(result.current.sectionOrder).toEqual(["review"]));
    const real = server.fetch;
    vi.spyOn(server, "fetch").mockImplementation((u, i) =>
      i?.method === "PUT"
        ? Promise.resolve(
            new Response(JSON.stringify({ error: { code: "internal", message: "no" } }), {
              status: 500,
              headers: { "content-type": "application/json" },
            }),
          )
        : real(u, i),
    );
    act(() => result.current.save({ sectionOrder: ["folders", "review"] }));
    expect(await screen.findByText("Could not save the new order.")).toBeTruthy();
    expect(result.current.sectionOrder).toEqual(["review"]);
    act(() => result.current.save({ agentOpen: [{ agentId: AGENT.polZine, open: false }] }, { toggle: true }));
    expect(await screen.findByText("Could not save that.")).toBeTruthy();
    expect(result.current.agentOpen).toEqual([]);
  });
});
