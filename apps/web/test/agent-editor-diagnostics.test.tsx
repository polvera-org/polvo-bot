import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, expect, it, vi } from "vitest";

import { AGENT, SPACE } from "../src/mock/fixtures/ids";
import { T, type AgentRow, type SpaceRow } from "../src/mock/types";
import { draftKey } from "../src/routes/agents/editor/draftStore";
import { blankForm, formFromAgent } from "../src/routes/agents/editor/form";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { mountApp, startMockServer, warmMarkdownEditor } from "./helpers";

beforeAll(warmMarkdownEditor);

const label = "Can read Polvo's diagnostics";
const newPath = "/agents/new?focus=advanced";
const agentPath = `/agents/${AGENT.polZine}`;
const editPath = `${agentPath}/edit?focus=advanced`;

function setup(role: SpaceRow["role"] = "owner") {
  const server = startMockServer();
  server.db.table<SpaceRow>(T.spaces).update(SPACE.polvera, { role });
  setActiveSpaceId(SPACE.polvera);
  const fetch = server.fetch;
  return { server, fetch, user: userEvent.setup(), requests: vi.spyOn(server, "fetch") };
}

function sentBody(init?: RequestInit): Record<string, unknown> {
  if (typeof init?.body !== "string") throw new Error("Expected a JSON request body");
  return JSON.parse(init.body) as Record<string, unknown>;
}

it.each([false, true])("creates an agent with diagnostics set to %s", async (enabled) => {
  const { server, user, requests } = setup();
  mountApp(newPath);
  await user.type(await screen.findByRole("textbox", { name: "Name" }), "Observer");
  await user.type(screen.getByRole("textbox", { name: "What is it for?" }), "Checks runs");
  const toggle = await screen.findByRole("switch", { name: label, checked: false });
  if (enabled) await user.click(toggle);
  await user.click(screen.getByRole("button", { name: "Create Observer" }));
  await screen.findByRole("button", { name: "Say hello" });
  const post = requests.mock.calls.find(
    ([path, init]) => path === "/api/agents" && init?.method === "POST",
  );
  expect(sentBody(post?.[1]).canReadDiagnostics).toBe(enabled);
  expect(
    server.db
      .table<AgentRow>(T.agents)
      .all()
      .find((a) => a.name === "Observer"),
  ).toHaveProperty("canReadDiagnostics", enabled);
});

it("restores the diagnostics draft and saves both grant and revoke", async () => {
  const { server, user, requests } = setup();
  const first = mountApp(editPath);
  await user.click(await screen.findByRole("switch", { name: label, checked: false }));
  fireEvent(window, new Event("pagehide"));
  first.unmount();

  const second = mountApp(editPath);
  const on = await screen.findByRole("switch", { name: label, checked: true });
  expect(on).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Review 1 change" }));
  expect(await screen.findByRole("heading", { name: label })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Back to editing" }));
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(second.router.state.location.pathname).toBe(agentPath));
  second.unmount();

  const third = mountApp(editPath);
  await user.click(await screen.findByRole("switch", { name: label, checked: true }));
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(third.router.state.location.pathname).toBe(agentPath));
  const patches = requests.mock.calls
    .filter(([, init]) => init?.method === "PATCH")
    .map(([, init]) => sentBody(init));
  expect(patches).toEqual([{ canReadDiagnostics: true }, { canReadDiagnostics: false }]);
  expect(server.db.table<AgentRow>(T.agents).get(AGENT.polZine)?.canReadDiagnostics).toBe(false);
});

it("keeps the stored grant when a member saves an unrelated edit from a draft", async () => {
  const { server, user, requests } = setup("member");
  const saved = server.db
    .table<AgentRow>(T.agents)
    .update(AGENT.polZine, { canReadDiagnostics: true })!;
  localStorage.setItem(
    draftKey(SPACE.polvera, saved.id),
    JSON.stringify({
      baseUpdatedAt: saved.updatedAt,
      form: { ...formFromAgent(saved), job: "Reviews notes", canReadDiagnostics: false },
    }),
  );
  const { router } = mountApp(editPath);
  expect(await screen.findByDisplayValue("Reviews notes")).toBeInTheDocument();
  expect(screen.getByText("What it may use")).toBeInTheDocument();
  expect(screen.queryByRole("switch", { name: label })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(router.state.location.pathname).toBe(agentPath));
  const patch = requests.mock.calls.find(([, init]) => init?.method === "PATCH");
  expect(sentBody(patch?.[1])).toEqual({ job: "Reviews notes" });
  expect(server.db.table<AgentRow>(T.agents).get(saved.id)?.canReadDiagnostics).toBe(true);
});

it("omits a diagnostics grant from a member's create draft", async () => {
  const { user, requests } = setup("member");
  localStorage.setItem(
    draftKey(SPACE.polvera, null),
    JSON.stringify({
      form: { ...blankForm(), name: "Observer", job: "Checks runs", canReadDiagnostics: true },
    }),
  );
  mountApp(newPath);
  await user.click(await screen.findByRole("button", { name: "Create Observer" }));
  await screen.findByRole("button", { name: "Say hello" });
  const post = requests.mock.calls.find(
    ([path, init]) => path === "/api/agents" && init?.method === "POST",
  );
  expect(sentBody(post?.[1])).not.toHaveProperty("canReadDiagnostics");
});

it.each(["missing", "error", "loading"])(
  "omits a true draft grant when capability is %s",
  async (state) => {
    const { fetch, user, requests } = setup();
    let finishOptions: (() => void) | undefined;
    const pending = new Promise<void>((resolve) => {
      finishOptions = resolve;
    });
    requests.mockImplementation(async (path, init) => {
      if (path !== "/api/agent-editor/options") return fetch(path, init);
      if (state === "error") return new Response(null, { status: 503 });
      if (state === "loading") await pending;
      const response = await fetch(path, init);
      const options = (await response.json()) as Record<string, unknown>;
      delete options.canManageDiagnostics;
      return Response.json(options);
    });
    localStorage.setItem(
      draftKey(SPACE.polvera, null),
      JSON.stringify({
        form: { ...blankForm(), name: "Observer", job: "Checks runs", canReadDiagnostics: true },
      }),
    );
    try {
      mountApp(newPath);
      expect(await screen.findByText("What it may use")).toBeInTheDocument();
      if (state === "missing") await screen.findByRole("switch", { name: "Read files" });
      expect(screen.queryByRole("switch", { name: label })).toBeNull();
      await user.click(screen.getByRole("button", { name: "Create Observer" }));
      await screen.findByRole("button", { name: "Say hello" });
      const post = requests.mock.calls.find(
        ([path, init]) => path === "/api/agents" && init?.method === "POST",
      );
      expect(sentBody(post?.[1])).not.toHaveProperty("canReadDiagnostics");
    } finally {
      finishOptions?.();
    }
  },
);

it("keeps an enabled grant when restoring a draft from before the switch existed", async () => {
  const { server, user, requests } = setup();
  const saved = server.db
    .table<AgentRow>(T.agents)
    .update(AGENT.polZine, { canReadDiagnostics: true })!;
  const form: Partial<ReturnType<typeof formFromAgent>> = {
    ...formFromAgent(saved),
    job: "Reviews notes",
  };
  delete form.canReadDiagnostics;
  localStorage.setItem(
    draftKey(SPACE.polvera, saved.id),
    JSON.stringify({
      baseUpdatedAt: saved.updatedAt,
      form,
    }),
  );
  const { router } = mountApp(editPath);
  expect(await screen.findByRole("switch", { name: label, checked: true })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(router.state.location.pathname).toBe(agentPath));
  const patch = requests.mock.calls.find(([, init]) => init?.method === "PATCH");
  expect(sentBody(patch?.[1])).toEqual({ job: "Reviews notes" });
});

it("the mock refuses member grant changes and accepts an unchanged grant", async () => {
  const { server } = setup("member");
  const send = (path: string, method: string, body: object) =>
    server.fetch(`/api${path}`, {
      method,
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  expect(
    (await send("/agents", "POST", { name: "Observer", canReadDiagnostics: true })).status,
  ).toBe(403);
  expect((await send(agentPath, "PATCH", { canReadDiagnostics: true })).status).toBe(403);
  expect(
    (await send(agentPath, "PATCH", { canReadDiagnostics: false, job: "Reviews notes" })).status,
  ).toBe(200);
  server.db.table<AgentRow>(T.agents).update(AGENT.polZine, { canReadDiagnostics: true });
  expect((await send(agentPath, "PATCH", { canReadDiagnostics: false })).status).toBe(403);
});
