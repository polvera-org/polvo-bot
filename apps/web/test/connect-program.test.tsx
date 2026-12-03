// The connect piece (components/programs): install, then sign in, one program at a time. The same
// piece is setup's Connect step and Settings > AI connection, so it is tested here on its own.
import { ToastProvider } from "@polvo/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { Plugin } from "../src/api";
import { createQueryClient } from "../src/api/queryClient";
import { ConnectProgram } from "../src/components/programs/ConnectProgram";
import { programState, programStatus, programsOf } from "../src/components/programs/usePrograms";
import { SPACE } from "../src/mock/fixtures/ids";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { startMockServer } from "./helpers";

const pretend = (server: ReturnType<typeof startMockServer>, scenario: string) =>
  server.fetch("/api/plugins/claude/demo", {
    method: "POST",
    headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
    body: JSON.stringify({ scenario }),
  });

async function mount(scenario: string, onReady = vi.fn()) {
  const server = startMockServer();
  setActiveSpaceId(SPACE.polvera);
  await pretend(server, scenario);
  const client = createQueryClient();
  client.setDefaultOptions({ queries: { retry: false } });
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <ConnectProgram pluginId="claude" onReady={onReady} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { server, onReady };
}

const plugin = (over: {
  enabled?: boolean;
  status?: "ok" | "unavailable";
  checks?: { id: string; state: "ok" | "problem" | "unknown" }[];
  config?: Record<string, unknown>;
}) =>
  ({
    id: "claude",
    name: "Claude Code",
    provides: ["harness", "ui"],
    state: { enabled: over.enabled ?? true, config: over.config ?? {}, secretsSet: [] },
    status: {
      enabled: over.enabled ?? true,
      requiredBy: [],
      health: {
        status: over.status ?? "ok",
        message: "",
        checks: (over.checks ?? []).map((c) => ({ ...c, label: c.id })),
        checkedAt: "",
      },
    },
  }) as unknown as Plugin;

describe("programs: where a program stands", () => {
  it("reads ready, not installed, needs sign-in and off from the plugin", () => {
    expect(programStatus(plugin({}))).toBe("ready");
    expect(programStatus(plugin({ enabled: false }))).toBe("off");
    expect(
      programStatus(plugin({ status: "unavailable", checks: [{ id: "installed", state: "problem" }] })),
    ).toBe("not-installed");
    // The real API says `signed-in`; a sign-in kept as a file can be missing while health is ok.
    expect(programStatus(plugin({ checks: [{ id: "signed-in", state: "problem" }] }))).toBe("sign-in");
    expect(programStatus(plugin({ status: "unavailable" }))).toBe("problem");
  });

  it("names a program that works without asking, and lists switched-on programs first", () => {
    expect(programState(plugin({ config: { approvals: "auto" } })).worksWithoutAsking).toBe(true);
    expect(programState(plugin({ config: { approvals: "ask" } })).worksWithoutAsking).toBe(false);
    expect(programState(plugin({ enabled: false, config: { approvals: "auto" } })).worksWithoutAsking).toBe(
      false,
    );
    // Degraded, or no health at all: still on, still approving on its own.
    const degraded = plugin({ config: { approvals: "auto" } });
    (degraded.status as { health: unknown }).health = { ...degraded.status.health, status: "degraded" };
    expect(programState(degraded)).toMatchObject({ status: "problem", worksWithoutAsking: true });
    const blind = plugin({ config: { approvals: "auto" } });
    (blind.status as { health: unknown }).health = null;
    expect(programState(blind)).toMatchObject({ status: "problem", worksWithoutAsking: true });
    const off = { ...plugin({ enabled: false }), id: "cursor" } as Plugin;
    const slack = { ...plugin({}), id: "slack", provides: ["ui"] } as unknown as Plugin;
    expect(programsOf([off, slack, plugin({})]).map((p) => p.plugin.id)).toEqual(["claude", "cursor"]);
  });
});

describe("programs: the connect piece", () => {
  it("not installed: Install first, the sign-in waits its turn", async () => {
    const { onReady } = await mount("not_installed");
    expect(await screen.findByRole("button", { name: "Install Claude Code" })).toBeInTheDocument();
    expect(screen.getByText("Log in with your Claude account.")).toBeInTheDocument();
    expect(screen.getByText("Once it is installed.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Log in with your Claude account/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Check again" })).toBeInTheDocument();
    expect(onReady).not.toHaveBeenCalled();
  });

  it("installed, not signed in: says it is installed and offers the sign-in", async () => {
    await mount("not_signed_in");
    expect(await screen.findByText("Installed")).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "Log in with your Claude account" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Install/ })).toBeNull();
  });

  it("ready: says so, and tells the host once", async () => {
    const { onReady } = await mount("ok");
    expect(await screen.findByText(/Claude Code is ready/)).toBeInTheDocument();
    await waitFor(() => expect(onReady).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
  });

  it("where the server cannot install or sign in, says what to do by hand", async () => {
    await mount("by_hand");
    expect(
      await screen.findByText("Claude Code is installed but not signed in."),
    ).toBeInTheDocument();
    expect(screen.getByText(/once in a terminal and sign in/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Install/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Log in with/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Check again" })).toBeInTheDocument();
  });

  it("a pasted key is saved write-only and never shown again", async () => {
    const user = userEvent.setup();
    await mount("not_signed_in");
    await user.click(await screen.findByRole("button", { name: /Paste a key instead/ }));
    const field = screen.getByLabelText(/Claude.*token/);
    expect(field).toHaveAttribute("type", "password");
    await user.type(field, "sk-ant-oat01-abcdef");
    await user.click(screen.getByRole("button", { name: "Save key" }));
    expect(await screen.findByText(/Claude Code is ready/)).toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain("sk-ant-oat01-abcdef");
  });

  it("carries no face: a key is pasted here", async () => {
    await mount("not_installed");
    await screen.findByRole("button", { name: "Install Claude Code" });
    expect(document.querySelector(".polvo-agent-avatar, .polvo-character")).toBeNull();
  });
});
