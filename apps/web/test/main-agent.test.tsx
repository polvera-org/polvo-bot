// The space's main agent in the app, on the mock: the editor marks it beside Can lead; "Make main
// agent" on another saved agent with direct chat asks first, then moves the mark, Can lead and the
// main agent's skills to it, and the lead avatar follows (`useLeadAgent`).
import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeAll, describe, expect, it } from "vitest";

import { useDeleteAgent, useUpdateAgent } from "../src/api/agents";
import { createQueryClient } from "../src/api/queryClient";
import { useLeadAgent } from "../src/lib/agents";
import type { MockServer } from "../src/mock";
import { AGENT, SPACE } from "../src/mock/fixtures/ids";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { mountApp, renderApp, startMockServer, warmMarkdownEditor } from "./helpers";

beforeAll(warmMarkdownEditor);

const polvera = { spaceId: SPACE.polvera };

async function getJson<T>(server: MockServer, path: string): Promise<T> {
  const res = await server.fetch(path, { headers: { "x-space-id": SPACE.polvera } });
  return (await res.json()) as T;
}

/** Opens the editor's Advanced section (the editor is already on screen or loading). */
async function openAdvanced(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole("heading", { level: 1, name: /^Edit / });
  await user.click(await screen.findByRole("button", { name: /Advanced/ }));
}

describe("main agent", () => {
  it("the editor marks the main agent and offers no button for it", async () => {
    const user = userEvent.setup();
    // The demo stores none: the oldest agent with Can lead and direct chat is the main agent.
    renderApp(`/agents/${AGENT.polLesson}/edit`, polvera);
    await openAdvanced(user);
    expect(await screen.findByText("Main agent")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Make main agent" })).toBeNull();
  });

  it("Make main agent asks first, then moves the mark, Can lead and the skills", async () => {
    const user = userEvent.setup();
    const { server } = renderApp(`/agents/${AGENT.polZine}/edit`, polvera);
    await openAdvanced(user);
    expect(screen.getByRole("switch", { name: /Can lead/ })).not.toBeChecked();
    const before = await getJson<{ skills: string[] }>(server, `/api/agents/${AGENT.polZine}`);

    await user.click(await screen.findByRole("button", { name: "Make main agent" }));
    const dialog = await screen.findByRole("dialog", { name: "Make Zine Editor the main agent?" });
    expect(dialog).toHaveTextContent(/Routines and channels will ask Zine Editor/);
    expect(dialog).toHaveTextContent(/Can lead turns on/);
    expect(dialog).toHaveTextContent(/main agent's skills/);
    await user.click(within(dialog).getByRole("button", { name: "Make main agent" }));

    expect(await screen.findByText("Main agent")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: /Can lead/ })).toBeChecked();
    const settings = await getJson<{ mainAgentId: string }>(server, "/api/space/settings");
    expect(settings.mainAgentId).toBe(AGENT.polZine);
    const after = await getJson<{ canLead: boolean; skills: string[] }>(
      server,
      `/api/agents/${AGENT.polZine}`,
    );
    expect(after.canLead).toBe(true);
    expect(after.skills.slice(0, before.skills.length)).toEqual(before.skills);
    expect(after.skills.length).toBeGreaterThan(before.skills.length);
    // The draft took the change: nothing to save, so a save cannot undo it.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled(),
    );
  });

  it("Make main agent keeps a saved skill the draft removed out of the draft", async () => {
    const user = userEvent.setup();
    renderApp(`/agents/${AGENT.polZine}/edit`, polvera);
    // Its one saved skill, removed in the draft and not saved.
    await user.click(await screen.findByRole("button", { name: "Remove Lesson outline" }));
    await openAdvanced(user);
    await user.click(await screen.findByRole("button", { name: "Make main agent" }));
    const dialog = await screen.findByRole("dialog", { name: "Make Zine Editor the main agent?" });
    await user.click(within(dialog).getByRole("button", { name: "Make main agent" }));

    expect(await screen.findByText("Main agent")).toBeInTheDocument();
    // The skills the server added are in the draft; the removed one stays removed.
    expect(await screen.findAllByRole("button", { name: /^Remove / })).not.toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Remove Lesson outline" })).toBeNull();
    // The removal is still unsaved.
    expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();
  });

  it("an agent with direct chat off has no button", async () => {
    const user = userEvent.setup();
    const server = startMockServer();
    setActiveSpaceId(SPACE.polvera);
    await server.fetch(`/api/agents/${AGENT.polZine}`, {
      method: "PATCH",
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      body: JSON.stringify({ directChat: false }),
    });
    const res = await server.fetch(`/api/agents/${AGENT.polZine}/main`, {
      method: "POST",
      headers: { "x-space-id": SPACE.polvera },
    });
    expect(res.status).toBe(409);
    // The same mock, changed above.
    mountApp(`/agents/${AGENT.polZine}/edit`);
    await openAdvanced(user);
    expect(screen.queryByRole("button", { name: "Make main agent" })).toBeNull();
    expect(screen.queryByText("Main agent")).toBeNull();
  });

  it("the lead avatar follows the main agent", async () => {
    const server = startMockServer();
    setActiveSpaceId(SPACE.polvera);
    const queryClient = createQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useLeadAgent(), { wrapper });
    await waitFor(() => expect(result.current?.id).toBe(AGENT.polLesson));
    await server.fetch(`/api/agents/${AGENT.polZine}/main`, {
      method: "POST",
      headers: { "x-space-id": SPACE.polvera },
    });
    await queryClient.invalidateQueries();
    await waitFor(() => expect(result.current?.id).toBe(AGENT.polZine));
  });

  /** `useLeadAgent` beside the agent mutations, on a fresh mock and query client. */
  function leadWithMutations() {
    const server = startMockServer();
    setActiveSpaceId(SPACE.polvera);
    const queryClient = createQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const hook = renderHook(
      () => ({ lead: useLeadAgent(), update: useUpdateAgent(), remove: useDeleteAgent() }),
      { wrapper },
    );
    return { server, queryClient, ...hook };
  }

  it("the lead avatar follows an edit that moves the main agent, with no other refetch", async () => {
    const { result } = leadWithMutations();
    await waitFor(() => expect(result.current.lead?.id).toBe(AGENT.polLesson));
    // The main agent only by the fallback rule: Can lead off leaves the demo with none.
    await act(() =>
      result.current.update.mutateAsync({ id: AGENT.polLesson, patch: { canLead: false } }),
    );
    await waitFor(() => expect(result.current.lead).toBeNull());
  });

  it("the lead avatar leaves a stored main agent whose direct chat is turned off", async () => {
    const { server, queryClient, result } = leadWithMutations();
    await server.fetch(`/api/agents/${AGENT.polZine}/main`, {
      method: "POST",
      headers: { "x-space-id": SPACE.polvera },
    });
    await queryClient.invalidateQueries();
    await waitFor(() => expect(result.current.lead?.id).toBe(AGENT.polZine));
    await act(() =>
      result.current.update.mutateAsync({ id: AGENT.polZine, patch: { directChat: false } }),
    );
    // Back to the oldest agent with Can lead and direct chat.
    await waitFor(() => expect(result.current.lead?.id).toBe(AGENT.polLesson));
  });

  it("the lead avatar follows when the stored main agent is deleted", async () => {
    const { server, queryClient, result } = leadWithMutations();
    await server.fetch(`/api/agents/${AGENT.polZine}/main`, {
      method: "POST",
      headers: { "x-space-id": SPACE.polvera },
    });
    await queryClient.invalidateQueries();
    await waitFor(() => expect(result.current.lead?.id).toBe(AGENT.polZine));
    await act(() => result.current.remove.mutateAsync(AGENT.polZine));
    await waitFor(() => expect(result.current.lead?.id).toBe(AGENT.polLesson));
  });
});
