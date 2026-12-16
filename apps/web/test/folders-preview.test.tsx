// Files previews (#716): an .html page runs in a sandboxed frame beside its source, a PDF opens in
// the browser's own viewer, on disk, from polvo's copy and in the space's own files. Markdown and
// pictures are untouched (their tests are in folders-viewer.test.tsx).
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SPACE, WORKSPACE } from "../src/mock/fixtures/ids";
import { FileViewer } from "../src/routes/folders/FileViewer";
import { spaceFileUrl } from "../src/routes/folders/spaceUrls";
import { renderApp } from "./helpers";

const BOOK = WORKSPACE.polBook; // on disk
const SHOP = WORKSPACE.cobuSite; // polvo's copy

const open = (url: string, spaceId: string = SPACE.polvera) => renderApp(url, { spaceId });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  vi.stubGlobal(
    "URL",
    Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => undefined }),
  );
});

/** The page frame: its sandbox must grant scripts and nothing more. */
async function pageFrame(name: string) {
  const frame = await screen.findByTitle(`${name}, preview`);
  expect(frame.tagName).toBe("IFRAME");
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
  expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
  expect(frame.getAttribute("src")).toBeTruthy();
  return frame;
}

/** The PDF frame (the tab's label carries the same title, so find the frame itself). */
async function pdfFrame(): Promise<HTMLIFrameElement> {
  return waitFor(() => {
    const frame = document.querySelector<HTMLIFrameElement>('iframe[title="handbook.pdf"]');
    if (!frame) throw new Error("no PDF frame yet");
    return frame;
  });
}

describe("HTML preview", () => {
  it("on disk: Preview first, in a frame with allow-scripts only; Source shows the text", async () => {
    const user = userEvent.setup();
    open(`/folders/${BOOK}/docs/index.html`);
    await pageFrame("index.html");
    expect(screen.getByRole("radio", { name: "Preview" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    await user.click(screen.getByRole("radio", { name: "Source" }));
    expect(screen.queryByTitle("index.html, preview")).toBeNull();
    const source = screen.getByRole("region", { name: "index.html, source" });
    expect(source.textContent).toContain("The script ran.");
    await user.click(screen.getByRole("radio", { name: "Preview" }));
    await pageFrame("index.html");
  });

  it("from polvo's copy", async () => {
    open(`/folders/${SHOP}/site/index.html`, SPACE.cobu);
    await pageFrame("index.html");
  });

  it("in the space's own files", async () => {
    open(spaceFileUrl("shared/notes/isolation-check.html"));
    await pageFrame("isolation-check.html");
  });

  it("without a frame to draw it in, an .html file is its source, with no toggle", () => {
    render(
      <FileViewer path="a/page.html" bytes={10} content={{ kind: "text", text: "<p>hi</p>" }} />,
    );
    expect(screen.getByRole("region", { name: "page.html" }).textContent).toContain("<p>hi</p>");
    expect(screen.queryByRole("radio", { name: "Preview" })).toBeNull();
  });

  it("an SVG or a markdown file never gets a page preview", () => {
    const frame = vi.fn(() => <iframe title="no" />);
    render(
      <FileViewer
        path="logo.svg"
        bytes={10}
        content={{ kind: "text", text: "<svg/>" }}
        renderFrame={frame}
      />,
    );
    render(
      <FileViewer
        path="notes.md"
        bytes={4}
        content={{ kind: "text", text: "# Hi" }}
        renderFrame={frame}
      />,
    );
    expect(frame).not.toHaveBeenCalled();
    expect(screen.queryByRole("radio", { name: "Preview" })).toBeNull();
  });
});

describe("PDF preview", () => {
  it("on disk: the browser's own viewer in a frame that is not sandboxed", async () => {
    open(`/folders/${BOOK}/docs/handbook.pdf`);
    const frame = await pdfFrame();
    expect(frame.tagName).toBe("IFRAME");
    expect(frame.hasAttribute("sandbox")).toBe(false);
    expect(frame.getAttribute("src")).toBeTruthy();
  });

  it("from polvo's copy", async () => {
    open(`/folders/${SHOP}/docs/handbook.pdf`, SPACE.cobu);
    expect((await pdfFrame()).tagName).toBe("IFRAME");
  });

  it("a browser with no PDF viewer gets Open and Download instead", async () => {
    vi.stubGlobal(
      "navigator",
      Object.assign(Object.create(navigator), { pdfViewerEnabled: false }),
    );
    open(`/folders/${BOOK}/docs/handbook.pdf`);
    expect(await screen.findByText("This browser can't show a PDF inside the page.")).toBeTruthy();
    expect(document.querySelector('iframe[title="handbook.pdf"]')).toBeNull();
    const download = screen.getByRole("link", { name: "Download" });
    expect(download.getAttribute("download")).toBe("handbook.pdf");
    expect(screen.getByRole("link", { name: "Open" }).getAttribute("target")).toBe("_blank");
  });

  it("without a frame to draw it in, a PDF is a plain notice", () => {
    render(<FileViewer path="a.pdf" bytes={2048} content={{ kind: "pdf" }} />);
    expect(screen.getByText("polvo can't show this PDF here.")).toBeTruthy();
  });
});

describe("pictures are untouched", () => {
  it("an image is still drawn with its size", async () => {
    open(`/folders/${BOOK}/assets/logo.png`);
    await waitFor(() => expect(screen.getByRole("img", { name: "logo.png" })).toBeTruthy());
    expect(screen.queryByRole("radio", { name: "Preview" })).toBeNull();
  });
});
