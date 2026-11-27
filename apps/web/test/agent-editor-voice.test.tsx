// The agent editor's voice picker (issue #64), on the mock: shown only while the Voice calls
// plugin can reach ElevenLabs, searchable, saved as `voiceId` (null for the default voice), a
// sample that plays and stops, and the loading, error, empty and truncated states.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { spaceKey } from "../src/api/queryClient";
import { setDictationMock, setVoicesMock } from "../src/mock/domains/calls";
import { AGENT, SPACE } from "../src/mock/fixtures/ids";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { mountApp, renderApp, startMockServer } from "./helpers";

const polvera = { spaceId: SPACE.polvera };
const EDIT = `/agents/${AGENT.polZine}/edit`;

let play: ReturnType<typeof vi.fn>;
let pause: ReturnType<typeof vi.fn>;

beforeEach(() => {
  // jsdom plays nothing: the player's two calls are watched instead.
  play = vi.fn(() => Promise.resolve());
  pause = vi.fn();
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(play);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(pause);
});
afterEach(() => {
  setDictationMock("on");
  setVoicesMock("ok");
  vi.restoreAllMocks();
});

const voicePicker = () => screen.findByRole("combobox", { name: /^Voice/ });

async function savedVoice(server: ReturnType<typeof renderApp>["server"]) {
  const res = await server.fetch(`/api/agents/${AGENT.polZine}`, {
    headers: { "x-space-id": SPACE.polvera },
  });
  return ((await res.json()) as { voiceId?: string | null }).voiceId;
}

async function choose(user: ReturnType<typeof userEvent.setup>, search: string, option: string) {
  await user.click(await voicePicker());
  await user.type(screen.getByRole("textbox", { name: "Search voices" }), search);
  await user.click(screen.getByRole("option", { name: option }));
}

describe("agent editor: voice picker", () => {
  it.each(["off", "no_api_key"] as const)(
    "is not there at all while the plugin is %s",
    async (reason) => {
      setDictationMock(reason);
      const { queryClient } = renderApp(EDIT, polvera);
      await screen.findByRole("textbox", { name: "Instructions" });
      await waitFor(() =>
        expect(queryClient.getQueryData(spaceKey(SPACE.polvera, "dictation"))).toEqual({
          available: false,
          reason,
          calls: false,
        }),
      );
      // the look row stays; only the voice row goes
      expect(screen.getByRole("heading", { name: "Its look" })).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Its voice and look" })).toBeNull();
      expect(screen.queryByRole("combobox", { name: /^Voice/ })).toBeNull();
      expect(queryClient.getQueryData(spaceKey(SPACE.polvera, "calls", "voices"))).toBeUndefined();
    },
  );

  it("shows the default voice first, then the voices by name with their kind", async () => {
    const user = userEvent.setup();
    renderApp(EDIT, polvera);
    expect(await screen.findByRole("heading", { name: "Its voice and look" })).toBeInTheDocument();
    const picker = await voicePicker();
    expect(picker).toHaveTextContent("Default voice (Rachel)");
    expect(document.querySelector("select")).toBeNull();
    await user.click(picker);
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(13);
    expect(options[0]).toHaveAccessibleName("Default voice (Rachel)");
    expect(options[1]).toHaveAccessibleName("Adam");
    expect(options[1]).toHaveAccessibleDescription("Premade");
    expect(screen.getByRole("option", { name: "My voice" })).toHaveAccessibleDescription("Cloned");
    // The search narrows by kind too.
    await user.type(screen.getByRole("textbox", { name: "Search voices" }), "profess");
    // Charlotte, Matilda and Studio Sam.
    expect(screen.getAllByRole("option")).toHaveLength(3);
  });

  it("saves the chosen voice through the editor's save, and lists the change", async () => {
    const user = userEvent.setup();
    const { router, server } = renderApp(EDIT, polvera);
    await choose(user, "ada", "Adam");
    expect(await voicePicker()).toHaveTextContent("Adam");

    await user.click(await screen.findByRole("button", { name: /1 change/ }));
    const sheet = await screen.findByRole("dialog", { name: "What you changed" });
    expect(within(sheet).getByText("Voice")).toBeInTheDocument();
    expect(within(sheet).getByText("Default voice")).toBeInTheDocument();
    expect(within(sheet).getByText("Adam")).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Back to editing" }));

    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/agents/${AGENT.polZine}`));
    expect(await savedVoice(server)).toBe("mock_voice_adam");
  });

  it("the default voice saves as null", async () => {
    const user = userEvent.setup();
    const server = startMockServer();
    await server.fetch(`/api/agents/${AGENT.polZine}`, {
      method: "PATCH",
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      body: JSON.stringify({ voiceId: "mock_voice_bella" }),
    });
    setActiveSpaceId(SPACE.polvera);
    const { router } = mountApp(EDIT);
    expect(await voicePicker()).toHaveTextContent("Bella");
    await user.click(await voicePicker());
    await user.click(screen.getByRole("option", { name: "Default voice (Rachel)" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/agents/${AGENT.polZine}`));
    expect(await savedVoice(server)).toBeNull();
  });

  it("plays and stops the chosen voice's sample, and stops it when the voice changes or the screen goes", async () => {
    const user = userEvent.setup();
    const { unmount } = renderApp(EDIT, polvera);
    // The default voice's sample, from its own address.
    await user.click(await screen.findByRole("button", { name: "Play a sample of Rachel" }));
    expect(play).toHaveBeenCalledTimes(1);
    expect(document.querySelector("audio")?.getAttribute("src")).toMatch(
      /^data:audio\/wav;base64,/,
    );
    await user.click(screen.getByRole("button", { name: "Stop the sample of Rachel" }));
    expect(pause).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Play a sample of Rachel" })).toBeInTheDocument();

    // Playing, then another voice: the old one stops, the new one waits for Play.
    await user.click(screen.getByRole("button", { name: "Play a sample of Rachel" }));
    await choose(user, "josh", "Josh");
    expect(pause).toHaveBeenCalledTimes(2);
    expect(
      await screen.findByRole("button", { name: "Play a sample of Josh" }),
    ).toBeInTheDocument();
    expect(document.querySelectorAll("audio")).toHaveLength(1);

    // Playing, then the screen goes.
    await user.click(screen.getByRole("button", { name: "Play a sample of Josh" }));
    unmount();
    expect(pause).toHaveBeenCalledTimes(3);
  });

  it("says so when a sample cannot play, and when a voice has none", async () => {
    const user = userEvent.setup();
    play.mockImplementation(() => Promise.reject(new Error("NotAllowedError")));
    renderApp(EDIT, polvera);
    await user.click(await screen.findByRole("button", { name: "Play a sample of Rachel" }));
    expect(await screen.findByText("The sample could not play.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Play a sample of Rachel" })).toBeInTheDocument();
    await choose(user, "arn", "Arnold");
    expect(await screen.findByText("No sample for this voice.")).toBeInTheDocument();
  });

  it("an error says it in plain words, and Try again reads the voices again", async () => {
    const user = userEvent.setup();
    setVoicesMock("error");
    renderApp(EDIT, polvera);
    expect(await screen.findByText("Couldn't load the voices.")).toBeInTheDocument();
    expect(
      screen.getByText("ElevenLabs could not list the voices. Try again."),
    ).toBeInTheDocument();
    setVoicesMock("ok");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await voicePicker()).toHaveTextContent("Default voice (Rachel)");
  });

  it("says when the account has no voices", async () => {
    setVoicesMock("empty");
    renderApp(EDIT, polvera);
    expect(await screen.findByText("No voices in this ElevenLabs account.")).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: /^Voice/ })).toBeNull();
  });

  it("says when the list is cut short", async () => {
    setVoicesMock("truncated");
    renderApp(EDIT, polvera);
    await voicePicker();
    expect(screen.getByText(/Showing the first 12 voices\./)).toBeInTheDocument();
  });

  it("a new agent is created with the voice chosen", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/agents/new", polvera);
    await user.type(await screen.findByRole("textbox", { name: "Name" }), "Caller");
    await user.type(screen.getByRole("textbox", { name: "What is it for?" }), "Answers the phone");
    await choose(user, "mat", "Matilda");
    await user.click(screen.getByRole("button", { name: "Create Caller" }));
    await waitFor(async () => {
      const res = await server.fetch("/api/agents", { headers: { "x-space-id": SPACE.polvera } });
      const made = (
        (await res.json()) as { items: { name: string; voiceId?: string | null }[] }
      ).items.find((a) => a.name === "Caller");
      expect(made?.voiceId).toBe("mock_voice_matilda");
    });
  });
});
