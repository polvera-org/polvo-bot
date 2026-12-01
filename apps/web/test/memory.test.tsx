import {
  memoryFolderSchema,
  runMemoryChangesSchema,
  runMemoryUndoResultSchema,
} from "@polvo/shared";
import { ToastProvider } from "@polvo/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError, memoryRefusalOf } from "../src/api";
import { createQueryClient } from "../src/api/queryClient";
import { folderTotal, formatBytes, memoryLine, refusalWords } from "../src/lib/memory";
import type { MockServer } from "../src/mock";
import { MEMORY, type AgentMemoryRow, type RunMemoryRow } from "../src/mock/domains/memory";
import { rid } from "../src/mock/fixtures/chat";
import { AGENT, SPACE, threadOf } from "../src/mock/fixtures/ids";
import { T, type RunRow, type SpaceRow } from "../src/mock/types";
import { MemorySheet } from "../src/routes/chat/Memory";
import { fileVerb } from "../src/routes/chat/words";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { user } from "./chat-helpers";
import { renderApp, startMockServer } from "./helpers";

/*
 * Agent memory in the web (agent memory design, phase 2): the quiet line under a turn whose run
 * changed its agent's memory, the sheet with the files and Undo, and the agent page's read-only
 * folder. On the mock (`mock/domains/memory.ts`, fixtures in `mock/fixtures/memory.ts`).
 */

const LESSON_RICH = rid(203, 0);
const LESSON_UNDONE = rid(203, 1);
const SHOP_CONFLICT = rid(101, 0);

afterEach(() => {
  setActiveSpaceId(null);
  vi.unstubAllEnvs();
});

describe("memory words", () => {
  it("says the line, sizes and totals plainly", () => {
    expect(memoryLine(2, false)).toBe("Memory: 2 files changed");
    expect(memoryLine(1, true)).toBe("Memory: 1 file changed · undone");
    expect(formatBytes(812)).toBe("812 B");
    expect(formatBytes(3482)).toBe("3.4 KB");
    expect(formatBytes(1_203_442)).toBe("1.1 MB");
    expect(folderTotal(1, 96)).toBe("1 file, 96 B");
  });

  it("reads each refusal of an undo, and nothing else", () => {
    const err = (details: unknown, status = 409) => new ApiError(status, "conflict", "x", details);
    expect(memoryRefusalOf(err({ reason: "memory_undone" }))).toEqual({ reason: "memory_undone" });
    expect(memoryRefusalOf(err({ reason: "memory_unchanged" }))).toEqual({
      reason: "memory_unchanged",
    });
    expect(memoryRefusalOf(err({ reason: "memory_conflict", files: ["MEMORY.md", 3] }))).toEqual({
      reason: "memory_conflict",
      files: ["MEMORY.md"],
    });
    expect(memoryRefusalOf(err({ reason: "busy" }))).toBeNull();
    expect(memoryRefusalOf(err({ reason: "memory_undone" }, 403))).toBeNull();
    expect(memoryRefusalOf(new Error("x"))).toBeNull();
    expect(refusalWords({ reason: "memory_conflict", files: ["MEMORY.md"] })).toBe(
      "The same lines were changed again later, so this can't be undone cleanly: MEMORY.md. Nothing was changed.",
    );
    expect(refusalWords({ reason: "memory_unchanged" })).toMatch(/nothing to undo/);
    // A file that became a link (or the other way round), in plain words.
    expect(fileVerb("type_changed")).toBe("Replaced");
  });
});

describe("the mock's memory routes", () => {
  const api = (server: MockServer, path: string, init: RequestInit = {}, space = SPACE.polvera) =>
    server.fetch(`/api${path}`, { ...init, headers: { "x-space-id": space } });

  it("answer in the shared shapes, 404 for a run with no change, 409 with each reason", async () => {
    const server = startMockServer();
    const changes = await api(server, `/runs/${LESSON_RICH}/memory`);
    expect(runMemoryChangesSchema.parse(await changes.json()).files.length).toBe(5);
    expect((await api(server, `/runs/${rid(203, 5)}/memory`)).status).toBe(404);

    const undone = await api(server, `/runs/${LESSON_UNDONE}/memory/undo`, { method: "POST" });
    expect(undone.status).toBe(409);
    expect(((await undone.json()) as { error: { details: unknown } }).error.details).toEqual({
      reason: "memory_undone",
    });
    const conflict = await api(
      server,
      `/runs/${SHOP_CONFLICT}/memory/undo`,
      { method: "POST" },
      SPACE.cobu,
    );
    expect(((await conflict.json()) as { error: { details: unknown } }).error.details).toEqual({
      reason: "memory_conflict",
      files: ["MEMORY.md"],
    });

    const ok = await api(server, `/runs/${LESSON_RICH}/memory/undo`, { method: "POST" });
    const res = runMemoryUndoResultSchema.parse(await ok.json());
    expect(res.run.memory).toEqual({ files: 7, undone: true });
    expect(server.db.table<RunRow>(T.runs).get(LESSON_RICH)?.memory?.undone).toBe(true);

    const folder = memoryFolderSchema.parse(
      await (await api(server, `/agents/${AGENT.polLesson}/memory`)).json(),
    );
    expect(folder.totalFiles).toBe(4);
    const none = memoryFolderSchema.parse(
      await (await api(server, `/agents/${AGENT.polZine}/memory`)).json(),
    );
    expect(none).toMatchObject({ files: [], totalFiles: 0, totalBytes: 0 });
  });
});

/** The sheet alone, on the mock, open on `runId`. */
function sheet(runId: string, o: { undone?: boolean; canUndo?: boolean; space?: string } = {}) {
  const server = startMockServer();
  setActiveSpaceId(o.space ?? SPACE.polvera);
  const onUndone = vi.fn();
  const qc = createQueryClient();
  qc.setDefaultOptions({ queries: { ...qc.getDefaultOptions().queries, retry: false } });
  render(
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <MemorySheet
          open
          onClose={() => undefined}
          runId={runId}
          agentName="Lesson Writer"
          undone={o.undone ?? false}
          canUndo={o.canUndo ?? true}
          onUndone={onUndone}
        />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { server, onUndone };
}

const files = () => screen.findAllByTestId("diff-file");
const undoButton = () => screen.findByRole("button", { name: "Undo…" });

async function undo() {
  const u = user();
  await u.click(await undoButton());
  const confirm = await screen.findByRole("dialog", { name: "Undo this memory change?" });
  await u.click(within(confirm).getByRole("button", { name: "Undo the change" }));
}

describe("the memory sheet", () => {
  it("shows a skeleton, then the files with their counts and the first diff open", async () => {
    sheet(LESSON_RICH);
    expect(screen.getByText("Loading the memory change")).toBeInTheDocument();
    const rows = await files();
    expect(rows).toHaveLength(5);
    const dialog = screen.getByRole("dialog", { name: "Memory" });
    expect(dialog).toHaveTextContent("This run changed 7 files in Lesson Writer's memory.");
    // The first file with lines is open; its lines are the diff.
    expect(rows[0]).toHaveTextContent("Edited");
    expect(rows[0]).toHaveTextContent("+2 −1");
    const added = [...rows[0]!.querySelectorAll(".diff__line--add")].map((l) => l.textContent);
    expect(added.some((t) => t?.includes("three beats at most"))).toBe(true);
    // git's header lines are not lines added or removed.
    const removed = [...rows[0]!.querySelectorAll(".diff__line--del")].map((l) => l.textContent);
    expect(added.some((t) => t?.startsWith("+++ "))).toBe(false);
    expect(removed.some((t) => t?.startsWith("--- "))).toBe(false);
    expect(removed.some((t) => t?.includes("about 20 minutes"))).toBe(true);
    expect(rows[1]).toHaveTextContent("New");
    expect(rows[1]!.querySelector("pre")).toBeNull();
    // Not every file is listed: it says so.
    expect(screen.getByTestId("memory-truncated")).toHaveTextContent(
      "Showing 5 of 7 files. Some large files are not shown.",
    );
  });

  it("says why a binary, a private and a too-large file show no lines", async () => {
    const u = user();
    sheet(LESSON_RICH);
    const rows = await files();
    const [binary, hidden, large] = [rows[2]!, rows[3]!, rows[4]!];
    // No counts for a picture or a private file.
    expect(binary.querySelector(".diff-file__count")).toBeNull();
    expect(hidden.querySelector(".diff-file__count")).toBeNull();
    await u.click(within(binary).getByRole("button"));
    expect(binary).toHaveTextContent("Not a text file, so there are no lines to show.");
    await u.click(within(hidden).getByRole("button"));
    expect(hidden).toHaveTextContent(
      "A private file (keys or logins). What is in it is not shown.",
    );
    expect(hidden).not.toHaveTextContent("never kept");
    await u.click(within(large).getByRole("button"));
    expect(large).toHaveTextContent("Too large to show here.");
  });

  it("undoes the change after asking, and tells the turn", async () => {
    const { server, onUndone } = sheet(LESSON_RICH);
    await undo();
    await waitFor(() => expect(onUndone).toHaveBeenCalled());
    expect(await screen.findByText("Undone. 5 files put back as before.")).toBeInTheDocument();
    expect(server.db.table<RunMemoryRow>(MEMORY.runs).get(LESSON_RICH)?.undoSha).not.toBeNull();
    // Read again: undone, and no Undo any more.
    expect(await screen.findByTestId("memory-undone")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Undo…" })).toBeNull());
  });

  it("says plainly when the change was undone already", async () => {
    const { server, onUndone } = sheet(LESSON_RICH);
    await undoButton();
    // Someone else undid it after the sheet was read.
    server.db.table<RunMemoryRow>(MEMORY.runs).update(LESSON_RICH, { undoSha: "f".repeat(40) });
    await undo();
    expect(await screen.findByTestId("memory-refused")).toHaveTextContent(
      "This change was undone already.",
    );
    expect(onUndone).toHaveBeenCalled();
  });

  it("names the files when the undo would conflict", async () => {
    sheet(SHOP_CONFLICT, { space: SPACE.cobu });
    await undo();
    expect(await screen.findByTestId("memory-refused")).toHaveTextContent(
      "can't be undone cleanly: MEMORY.md. Nothing was changed.",
    );
  });

  it("says when the memory is already as it was", async () => {
    const { server } = sheet(LESSON_RICH);
    server.db.table<RunMemoryRow>(MEMORY.runs).update(LESSON_RICH, { unchanged: true });
    await undo();
    expect(await screen.findByTestId("memory-refused")).toHaveTextContent(
      "The memory is already as it was before this run. There is nothing to undo.",
    );
  });

  it("passes on the server's sentence when only the owner may undo", async () => {
    const { server } = sheet(LESSON_RICH);
    const real = server.fetch;
    server.fetch = (url, init) =>
      url.includes("/memory/undo")
        ? Promise.resolve(
            new Response(
              JSON.stringify({
                error: {
                  code: "forbidden",
                  message: "Only the space's owner can undo an agent's memory.",
                },
              }),
              { status: 403, headers: { "content-type": "application/json" } },
            ),
          )
        : real(url, init);
    await undo();
    expect(await screen.findByTestId("memory-refused")).toHaveTextContent(
      "Only the space's owner can undo an agent's memory.",
    );
  });

  it("says a change was undone, with no Undo", async () => {
    sheet(LESSON_UNDONE, { undone: true });
    expect(await screen.findByTestId("memory-undone")).toHaveTextContent("You undid this change.");
    await files();
    expect(screen.queryByRole("button", { name: "Undo…" })).toBeNull();
  });

  it("hides Undo from a member of the space", async () => {
    const server = startMockServer();
    server.db.table<SpaceRow>(T.spaces).update(SPACE.polvera, { role: "member" });
    setActiveSpaceId(SPACE.polvera);
    const qc = createQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <ToastProvider>
          <MemorySheet
            open
            onClose={() => undefined}
            runId={LESSON_RICH}
            agentName="Lesson Writer"
            undone={false}
            canUndo
            onUndone={() => undefined}
          />
        </ToastProvider>
      </QueryClientProvider>,
    );
    await files();
    // The spaces are read too: wait for the role before saying the button is gone.
    await waitFor(() => expect(qc.getQueryData(["spaces"])).toBeDefined());
    expect(screen.queryByRole("button", { name: "Undo…" })).toBeNull();
  });

  it("offers no Undo where nothing may change", async () => {
    sheet(LESSON_RICH, { canUndo: false });
    await files();
    expect(screen.queryByRole("button", { name: "Undo…" })).toBeNull();
  });
});

describe("the memory line in a chat", () => {
  it("stands under the turn whose run changed memory, and opens the sheet", async () => {
    const u = user();
    renderApp(`/chat/${threadOf(AGENT.cobuShop)}`, { spaceId: SPACE.cobu, resume: false });
    const line = await screen.findByTestId("memory-line", {}, { timeout: 3000 });
    expect(line).toHaveTextContent("Memory: 1 file changed");
    expect(screen.getAllByTestId("memory-line")).toHaveLength(1);
    await u.click(line);
    const dialog = await screen.findByRole("dialog", { name: "Memory" });
    expect(await within(dialog).findAllByTestId("diff-file")).toHaveLength(1);
  });

  it("says undone once it is, and after an undo", async () => {
    const u = user();
    renderApp(`/chat/${threadOf(AGENT.polLesson)}`, { spaceId: SPACE.polvera, resume: false });
    await waitFor(
      () => expect(screen.getAllByTestId("memory-line").length).toBeGreaterThanOrEqual(2),
      { timeout: 3000 },
    );
    const lines = () => screen.getAllByTestId("memory-line").map((l) => l.textContent ?? "");
    expect(lines().some((t) => t.startsWith("Memory: 1 file changed · undone"))).toBe(true);
    const fresh = screen
      .getAllByTestId("memory-line")
      .find((l) => l.textContent?.startsWith("Memory: 7 files changed."))!;
    await u.click(fresh);
    await undo();
    await waitFor(() => expect(fresh).toHaveTextContent("Memory: 7 files changed · undone"));
  });
});

describe("the agent page's memory", () => {
  it("lists the files with sizes and the total", async () => {
    renderApp(`/agents/${AGENT.polLesson}`, { spaceId: SPACE.polvera });
    const section = await screen.findByTestId("agent-memory", {}, { timeout: 3000 });
    expect(within(section).getByRole("heading", { name: "Memory" })).toBeInTheDocument();
    const list = await within(section).findByRole("list", { name: "Files in its memory" });
    const items = within(list).getAllByRole("listitem");
    expect(items.map((i) => i.querySelector(".agent-memory__path")?.textContent)).toEqual([
      "MEMORY.md",
      "notes/diagram.png",
      "notes/style.md",
      "notes/transcript.md",
    ]);
    expect(items[0]).toHaveTextContent("1.8 KB");
    expect(within(section).getByTestId("agent-memory-total")).toHaveTextContent(
      "4 files, 1.2 MB in all.",
    );
    expect(within(section).queryByTestId("agent-memory-truncated")).toBeNull();
    // Read-only: no button changes a file.
    expect(within(section).queryByRole("button")).toBeNull();
  });

  it("says when the list is cut", async () => {
    const { server } = renderApp(`/agents/${AGENT.polLesson}`, { spaceId: SPACE.polvera });
    server.db.table<AgentMemoryRow>(MEMORY.folders).update(AGENT.polLesson, { truncated: true });
    expect(
      await screen.findByTestId("agent-memory-truncated", {}, { timeout: 3000 }),
    ).toHaveTextContent("Not every file is listed");
  });

  it("has an empty state", async () => {
    renderApp(`/agents/${AGENT.polZine}`, { spaceId: SPACE.polvera });
    const section = await screen.findByTestId("agent-memory", {}, { timeout: 3000 });
    expect(
      await within(section).findByText("Nothing yet. It writes here what it wants to remember."),
    ).toBeInTheDocument();
  });
});
