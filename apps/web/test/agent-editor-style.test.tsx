// The agent editor's style row (issue #64), on the mock: a choice of the character styles this
// build has, the agent drawn in the chosen one at avatar size, saved as `characterStyle` with the
// look cleared (null for the octopus), and there whether the Voice calls plugin is on or not.
// `dither` is a stand-in registered here: the real one needs WebGL and a 2 MB mesh.
import { registerStyle, type CharacterStyle } from "@polvo/ui";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { setDictationMock } from "../src/mock/domains/calls";
import { AGENT, SPACE } from "../src/mock/fixtures/ids";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { mountApp, renderApp, startMockServer } from "./helpers";

const polvera = { spaceId: SPACE.polvera };
const EDIT = `/agents/${AGENT.polZine}/edit`;

const fakeDither: CharacterStyle = {
  id: "dither",
  name: "Portrait",
  defaultLook: (seed) => ({ style: "dither", version: 1, data: { seed } }),
  avatar: (look, size) => ({
    kind: "image",
    url: `data:image/png;base64,${btoa(`${typeof look.data.seed === "string" ? look.data.seed : ""}@${size}`)}`,
    width: size,
    height: size,
  }),
  mount: () => ({
    setState: () => undefined,
    express: () => undefined,
    setLevel: () => undefined,
    resize: () => undefined,
    dispose: () => undefined,
  }),
};

beforeAll(() => registerStyle(fakeDither));
afterEach(() => setDictationMock("on"));

type Saved = { name: string; characterStyle?: string | null; characterLook?: unknown };

async function saved(server: ReturnType<typeof startMockServer>): Promise<Saved> {
  const res = await server.fetch(`/api/agents/${AGENT.polZine}`, {
    headers: { "x-space-id": SPACE.polvera },
  });
  return (await res.json()) as Saved;
}

const styles = () => screen.findByRole("radiogroup", { name: "Drawn as" });
const preview = () =>
  document.querySelector<HTMLImageElement>(".agent-editor__style img.polvo-agent-avatar__picture");

describe("agent editor: style row", () => {
  it("offers the styles, previews the chosen one and saves it with the look cleared", async () => {
    const user = userEvent.setup();
    const server = startMockServer();
    await server.fetch(`/api/agents/${AGENT.polZine}`, {
      method: "PATCH",
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      body: JSON.stringify({
        characterLook: { style: "polvo", version: 1, data: { color: "sky" } },
      }),
    });
    setActiveSpaceId(SPACE.polvera);
    const { router } = mountApp(EDIT);
    const group = await styles();
    const octopus = within(group).getByRole("radio", { name: "Polvo" });
    expect(octopus).toBeChecked();
    expect(preview()).toBeNull();
    expect(document.querySelector(".agent-editor__style svg.polvo-character")).not.toBeNull();

    await user.click(within(group).getByRole("radio", { name: "Portrait" }));
    expect(within(group).getByRole("radio", { name: "Portrait" })).toBeChecked();
    await waitFor(() => expect(preview()).not.toBeNull());
    const [seed, size] = atob(preview()!.src.split(",")[1]!).split("@");
    expect(size).toBe("64");
    expect(seed).toBeTruthy();

    await user.click(await screen.findByRole("button", { name: /1 change/ }));
    const sheet = await screen.findByRole("dialog", { name: "What you changed" });
    expect(within(sheet).getByText("Drawn as")).toBeInTheDocument();
    expect(within(sheet).getByText("Portrait")).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Back to editing" }));

    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/agents/${AGENT.polZine}`));
    const after = await saved(server);
    expect(after.characterStyle).toBe("dither");
    expect(after.characterLook).toBeNull();
  });

  it("saves the octopus as null", async () => {
    const user = userEvent.setup();
    const server = startMockServer();
    await server.fetch(`/api/agents/${AGENT.polZine}`, {
      method: "PATCH",
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      body: JSON.stringify({ characterStyle: "dither" }),
    });
    setActiveSpaceId(SPACE.polvera);
    const { router } = mountApp(EDIT);
    const group = await styles();
    expect(within(group).getByRole("radio", { name: "Portrait" })).toBeChecked();
    await user.click(within(group).getByRole("radio", { name: "Polvo" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/agents/${AGENT.polZine}`));
    expect((await saved(server)).characterStyle).toBeNull();
  });

  it("is there while the Voice calls plugin is off, under its own title", async () => {
    setDictationMock("off");
    renderApp(EDIT, polvera);
    expect(await styles()).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Its look" })).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: /^Voice/ })).toBeNull();
  });

  it("creates a new agent in the chosen style, and the octopus as null", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/agents/new", polvera);
    await user.type(await screen.findByRole("textbox", { name: "Name" }), "Painter");
    await user.type(screen.getByRole("textbox", { name: "What is it for?" }), "Paints portraits");
    await user.click(within(await styles()).getByRole("radio", { name: "Portrait" }));
    await user.click(screen.getByRole("button", { name: "Create Painter" }));
    await waitFor(async () => {
      const res = await server.fetch("/api/agents", { headers: { "x-space-id": SPACE.polvera } });
      const items = ((await res.json()) as { items: Saved[] }).items;
      const made = items.find((a) => a.name === "Painter");
      expect(made?.characterStyle).toBe("dither");
      expect(made?.characterLook).toBeNull();
      // the agents already there are still the octopus
      expect(items.filter((a) => a.name !== "Painter").every((a) => !a.characterStyle)).toBe(true);
    });
  });
});
