// AgentAvatar with a character style: the octopus for none or `polvo`, the style's still picture
// otherwise, and the octopus while a lazy style loads or when it cannot.
import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  AgentAvatar,
  registerStyle,
  type CharacterLook,
  type CharacterStyle,
} from "../src/index.js";

/** A style that draws a picture naming its look's seed and the size, so the test can see both. */
function fakeStyle(id: string): CharacterStyle {
  return {
    id,
    name: "Fake",
    defaultLook: (seed) => ({ style: id, version: 1, data: { seed } }),
    avatar: (look: CharacterLook, size) => ({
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
}

const pictureOf = (el: Element) => el.querySelector("img.polvo-agent-avatar__picture");

describe("AgentAvatar with a character style", () => {
  it("draws the octopus for no style, polvo and a style this build does not have", () => {
    // `dither` (Portrait) was removed; agents saved with it are drawn as the octopus
    for (const style of [undefined, null, "polvo", "no-such-style", "dither"]) {
      const { container, unmount } = render(<AgentAvatar seed="Scout" characterStyle={style} />);
      expect(container.querySelector("svg.polvo-character")).not.toBeNull();
      expect(pictureOf(container)).toBeNull();
      unmount();
    }
  });

  it("draws another style's still picture, from the seed or its stored look", () => {
    registerStyle(fakeStyle("fake-still"));
    const { container, rerender } = render(
      <AgentAvatar seed="Scout" size={40} name="Scout" characterStyle="fake-still" />,
    );
    const img = pictureOf(container)!;
    expect(atob(img.getAttribute("src")!.split(",")[1]!)).toBe("Scout@40");
    expect(container.querySelector("svg")).toBeNull();
    expect(screen.getByRole("img", { name: "Scout" })).toHaveAttribute("data-style", "fake-still");
    rerender(
      <AgentAvatar
        seed="Scout"
        size={40}
        characterStyle="fake-still"
        characterLook={{ style: "fake-still", version: 1, data: { seed: "stored" } }}
      />,
    );
    expect(atob(pictureOf(container)!.getAttribute("src")!.split(",")[1]!)).toBe("stored@40");
    // a look saved for another style is not this one's: the seed draws
    rerender(
      <AgentAvatar
        seed="Scout"
        size={40}
        characterStyle="fake-still"
        characterLook={{ style: "polvo", version: 1, data: { seed: "other" } }}
      />,
    );
    expect(atob(pictureOf(container)!.getAttribute("src")!.split(",")[1]!)).toBe("Scout@40");
  });

  it("shows the octopus while a lazy style loads, then its picture", async () => {
    let land: (s: CharacterStyle) => void = () => undefined;
    registerStyle({
      id: "fake-lazy-pic",
      name: "Lazy",
      load: () => new Promise<CharacterStyle>((resolve) => (land = resolve)),
    });
    const { container } = render(<AgentAvatar seed="Scout" characterStyle="fake-lazy-pic" />);
    expect(container.querySelector("svg.polvo-character")).not.toBeNull();
    land(fakeStyle("fake-lazy-pic"));
    await waitFor(() => expect(pictureOf(container)).not.toBeNull());
  });

  it("keeps the octopus when a style cannot load", async () => {
    let tried = false;
    registerStyle({
      id: "fake-offline",
      name: "Offline",
      load: () => {
        tried = true;
        return Promise.reject(new Error("offline"));
      },
    });
    const { container } = render(<AgentAvatar seed="Scout" characterStyle="fake-offline" />);
    await waitFor(() => expect(tried).toBe(true));
    expect(container.querySelector("svg.polvo-character")).not.toBeNull();
    expect(pictureOf(container)).toBeNull();
  });
});
