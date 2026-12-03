// The agent editor and character styles (issue #137), on the mock. The octopus is the only style,
// so the editor has no style picker and never writes `characterStyle` or `characterLook`. An agent
// saved earlier with the removed `dither` style (Portrait) keeps those fields as they are and is
// drawn as the octopus, here and everywhere.
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { setDictationMock } from "../src/mock/domains/calls";
import { AGENT, SPACE } from "../src/mock/fixtures/ids";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { mountApp, renderApp, startMockServer, warmMarkdownEditor } from "./helpers";

beforeAll(warmMarkdownEditor);

const polvera = { spaceId: SPACE.polvera };
const EDIT = `/agents/${AGENT.polZine}/edit`;
const DITHER_LOOK = { style: "dither", version: 1, data: { seed: "zine", face: 3 } };

afterEach(() => setDictationMock("on"));

type Saved = { name: string; job: string; characterStyle?: string | null; characterLook?: unknown };

async function saved(server: ReturnType<typeof startMockServer>): Promise<Saved> {
  const res = await server.fetch(`/api/agents/${AGENT.polZine}`, {
    headers: { "x-space-id": SPACE.polvera },
  });
  return (await res.json()) as Saved;
}

describe("agent editor: no style picker", () => {
  it.each(["on", "off"] as const)(
    "has no Drawn as control and no look section with the Voice calls plugin %s",
    async (plugin) => {
      setDictationMock(plugin);
      renderApp(EDIT, polvera);
      await screen.findByRole("textbox", { name: "Instructions" });
      expect(screen.queryByRole("radiogroup", { name: "Drawn as" })).toBeNull();
      expect(screen.queryByText("Drawn as")).toBeNull();
      expect(screen.queryByRole("heading", { name: "Its look" })).toBeNull();
      expect(screen.queryByRole("heading", { name: "Its voice and look" })).toBeNull();
      expect(document.querySelector(".agent-editor__style")).toBeNull();
    },
  );

  it("draws an agent saved as dither as the octopus, and a save leaves its stored style alone", async () => {
    const user = userEvent.setup();
    const server = startMockServer();
    await server.fetch(`/api/agents/${AGENT.polZine}`, {
      method: "PATCH",
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      body: JSON.stringify({ characterStyle: "dither", characterLook: DITHER_LOOK }),
    });
    setActiveSpaceId(SPACE.polvera);
    const { router } = mountApp(EDIT);
    const job = await screen.findByRole("textbox", { name: "What is it for?" });
    expect(document.querySelector(".agent-editor__hero svg.polvo-character")).not.toBeNull();
    expect(document.querySelector("img.polvo-agent-avatar__picture")).toBeNull();

    await user.clear(job);
    await user.type(job, "Makes the zine");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/agents/${AGENT.polZine}`));
    const after = await saved(server);
    expect(after.job).toBe("Makes the zine");
    expect(after.characterStyle).toBe("dither");
    expect(after.characterLook).toEqual(DITHER_LOOK);
  });

  it("creates a new agent with no style of its own", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/agents/new", polvera);
    await user.type(await screen.findByRole("textbox", { name: "Name" }), "Painter");
    await user.type(screen.getByRole("textbox", { name: "What is it for?" }), "Paints portraits");
    await user.click(screen.getByRole("button", { name: "Create Painter" }));
    await waitFor(async () => {
      const res = await server.fetch("/api/agents", { headers: { "x-space-id": SPACE.polvera } });
      const made = ((await res.json()) as { items: Saved[] }).items.find(
        (a) => a.name === "Painter",
      );
      expect(made).toBeDefined();
      expect(made?.characterStyle ?? null).toBeNull();
      expect(made?.characterLook ?? null).toBeNull();
    });
  });
});
