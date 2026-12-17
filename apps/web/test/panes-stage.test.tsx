// The stage route (multiplexing blueprint 2.5): the chat and file addresses go through `TabStage`,
// which reads them and draws the pane, as the routed screens did.
import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { AGENT, SPACE, threadOf, WORKSPACE } from "../src/mock/fixtures/ids";
import { spaceFileUrl } from "../src/routes/folders/spaceUrls";
import { fileUrl } from "../src/routes/folders/urls";
import { renderApp } from "./helpers";

/** The file's text is on screen (highlighting may split it into spans once its chunk loads). */
const fileShows = (text: string) =>
  waitFor(() => expect(document.querySelector(".file-screen")?.textContent).toContain(text));

const polvera = { spaceId: SPACE.polvera };
const BOOK = WORKSPACE.polBook;
const ZINE_CHAT = `/chat/${threadOf(AGENT.polZine)}`;

describe("the stage reads the address", () => {
  it("a chat, then a folder file with a dot in its name, then a space file, then the chat again", async () => {
    const { router } = renderApp(ZINE_CHAT, polvera);
    expect(await screen.findByPlaceholderText("Message Zine Editor")).toBeInTheDocument();

    await router.navigate(fileUrl(BOOK, "package.json"));
    await fileShows('"name": "polvera-book"');
    expect(screen.queryByPlaceholderText("Message Zine Editor")).toBeNull();
    await waitFor(() => expect(document.title).toBe("package.json · Polvo"));

    await router.navigate(spaceFileUrl("zine-editor/MEMORY.md"));
    expect(await screen.findByRole("heading", { name: "Memory" })).toBeInTheDocument();

    router.navigate(-2).catch(() => undefined);
    expect(await screen.findByPlaceholderText("Message Zine Editor")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(ZINE_CHAT);
    // Four screens mounted cold in one test (the chat, the code viewer's lazy highlighter, the
    // Markdown of a space file, the chat again): 1.5 to 2 s alone here, both on step 9 and with the
    // pane host (measured, no step that grew), up to 5 s on a loaded box.
  }, 15_000);

  it("a folder address that names no file says so", async () => {
    renderApp(`/folders/${BOOK}/bad%E0name`, polvera);
    expect(await screen.findByText("This isn't a file polvo can open.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to Folders" })).toHaveAttribute(
      "href",
      "/folders",
    );
  });

  it("a space address with only a handle says so", async () => {
    renderApp("/folders/space/zine-editor/", polvera);
    expect(await screen.findByText("This isn't a file polvo can open.")).toBeInTheDocument();
  });
});
