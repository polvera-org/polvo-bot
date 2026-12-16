// Files an agent sends to its chat (#717): one card with a row per file; the row opens the file in
// Folders with the same viewer as any file there, and its icon downloads it without leaving the
// chat. A file opens only through the chat it was sent to.
import { screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { chatFileContentUrl } from "../src/api/chatFiles";
import { AGENT, SPACE, threadOf } from "../src/mock/fixtures/ids";
import { chatFileUrl, isChatFilesPath, parseChatFileUrl } from "../src/routes/folders/chatFileUrls";
import { idle, say, user } from "./chat-helpers";
import { renderApp } from "./helpers";

const T1 = "00000000-0000-4000-8000-000000000001";
const A1 = "00000000-0000-4000-8000-0000000000a1";

describe("chat file URLs", () => {
  it("round-trip two uuids, and nothing else is one", () => {
    expect(chatFileUrl(T1, A1)).toBe(`/folders/chat/${T1}/${A1}`);
    expect(parseChatFileUrl(chatFileUrl(T1, A1))).toEqual({ threadId: T1, attachmentId: A1 });
    for (const p of [
      `/folders/chat/${T1}`,
      `/folders/chat/${T1}/${A1}/x`,
      `/folders/chat/x/${A1}`,
      `/folders/space/${T1}/${A1}`,
      `/folders/${T1}/${A1}`,
    ])
      expect(parseChatFileUrl(p), p).toBeNull();
    expect(isChatFilesPath("/folders/chat")).toBe(true);
    expect(isChatFilesPath(`/folders/chat/${T1}/${A1}`)).toBe(true);
    expect(isChatFilesPath("/folders/chats")).toBe(false);
  });

  it("serve the bytes with the active space, and download=1 for the icon", () => {
    expect(chatFileContentUrl(T1, A1)).toMatch(
      new RegExp(`/threads/${T1}/attachments/${A1}(\\?space=[^&]+)?$`),
    );
    expect(chatFileContentUrl(T1, A1, { download: true })).toMatch(/[?&]download=1$/);
  });
});

// The mock's bytes reach links and pictures as object URLs, which jsdom lacks.
beforeEach(() => {
  vi.stubGlobal(
    "URL",
    Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => undefined }),
  );
});

/** The Shop Assistant's chat, after it sent its files. */
async function sent() {
  const u = user();
  const threadId = threadOf(AGENT.cobuShop);
  const app = renderApp(`/chat/${threadId}`, { spaceId: SPACE.cobu });
  await say(u, "Send me the files");
  await idle();
  const card = await screen.findByTestId("files-card");
  return { u, app, card, threadId };
}

describe("the files card", () => {
  it("lists each file with its type and size, a row that opens it in Folders and an icon that downloads it", async () => {
    const { card, threadId } = await sent();
    expect(within(card).getByRole("heading", { name: "Sent 4 files" })).toBeInTheDocument();
    const rows = within(card).getAllByRole("listitem");
    expect(rows.map((r) => r.querySelector(".chat-attachments__name")?.textContent)).toEqual([
      "readers-report.html",
      "brief.md",
      "Plan – March.pdf",
      "chart.png",
    ]);
    expect(rows.map((r) => r.querySelector(".chat-attachments__meta")?.textContent)).toEqual([
      expect.stringMatching(/^Web page · /),
      expect.stringMatching(/^Text · /),
      expect.stringMatching(/^PDF · /),
      expect.stringMatching(/^Picture · /),
    ]);
    for (const row of rows) {
      const open = within(row).getByRole("link", { name: /^(readers-report|brief|Plan|chart)/ });
      expect(open.getAttribute("href")).toMatch(
        new RegExp(`^/folders/chat/${threadId}/[0-9a-f-]{36}$`),
      );
      const name = row.querySelector(".chat-attachments__name")!.textContent;
      const down = within(row).getByRole("link", { name: `Download ${name}` });
      // A plain link the browser saves: no navigation, no script.
      expect(down).toHaveAttribute("download", name);
      expect(down.getAttribute("target")).toBeNull();
      await waitFor(() => expect(down).toHaveAttribute("href", "blob:x"));
    }
  });

  it("opens a file in Folders with the viewer, and leads back to the chat", async () => {
    const { u, app, card, threadId } = await sent();
    await u.click(within(card).getByRole("link", { name: /^readers-report\.html/ }));
    await waitFor(() => expect(app.router.state.location.pathname).toMatch(/^\/folders\/chat\//));
    const path = app.router.state.location.pathname;
    expect(parseChatFileUrl(path)?.threadId).toBe(threadId);
    // The page first, in a frame that grants scripts and nothing more; Source is the page as sent.
    const frame = await screen.findByTitle("readers-report.html, preview");
    expect(frame.tagName).toBe("IFRAME");
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    await waitFor(() => expect(frame).toHaveAttribute("src", "blob:x"));
    await u.click(screen.getByRole("radio", { name: "Source" }));
    expect(
      await screen.findByText(/Issue three is where the pages got shorter/),
    ).toBeInTheDocument();
    expect(screen.getByText("Sent in the chat")).toBeInTheDocument();
    const download = screen.getByRole("link", { name: "Download" });
    expect(download).toHaveAttribute("download", "readers-report.html");
    const crumbs = within(screen.getByRole("navigation", { name: "Path" }));
    expect(crumbs.getByRole("link")).toHaveAttribute("href", `/chat/${threadId}`);
  });

  it("shows a picture as a picture and a PDF in the browser's own viewer, each with Download", async () => {
    const { u, app, card } = await sent();
    const back = app.router.state.location.pathname;
    await u.click(within(card).getByRole("link", { name: /^chart\.png/ }));
    expect(await screen.findByRole("img", { name: "chart.png" })).toBeInTheDocument();
    await app.router.navigate(back);
    const again = await screen.findByTestId("files-card");
    await u.click(within(again).getByRole("link", { name: /^Plan – March\.pdf/ }));
    const pdf = await waitFor(() => {
      const frame = document.querySelector<HTMLIFrameElement>('iframe[title="Plan – March.pdf"]');
      if (!frame) throw new Error("no PDF frame yet");
      return frame;
    });
    expect(pdf.getAttribute("sandbox")).toBeNull();
    await waitFor(() => expect(pdf).toHaveAttribute("src", "blob:x"));
    expect(screen.getByRole("link", { name: "Download" })).toHaveAttribute(
      "download",
      "Plan – March.pdf",
    );
  });

  it("opens a file only through the chat it was sent to", async () => {
    const { card, app } = await sent();
    const href = within(card).getAllByRole("link")[0]!.getAttribute("href")!;
    const id = parseChatFileUrl(href)!.attachmentId;
    // Another chat of the same space: the file is not there.
    await app.router.navigate(chatFileUrl(threadOf(AGENT.cobuCopy), id));
    expect(await screen.findByText("This file is not in this chat any more.")).toBeInTheDocument();
  });
});
