// The space's own files: hooks and fetchers against the mock (`mock/domains/spaceFiles.ts`).
import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ApiError } from "../src/api/client";
import { createQueryClient } from "../src/api/queryClient";
import {
  deleteSpacePath,
  getSpaceFile,
  getSpaceRoots,
  getSpaceTree,
  saveSpaceFile,
  useSpaceFile,
  useSpaceRoots,
  useSpaceTree,
} from "../src/api/spaceFiles";
import { type MockServer } from "../src/mock";
import { SPACE } from "../src/mock/fixtures/ids";
import { T, type SpaceRow } from "../src/mock/types";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { startMockServer } from "./helpers";

let server: MockServer;
beforeEach(() => {
  server = startMockServer();
  setActiveSpaceId(SPACE.polvera);
});
afterEach(() => {
  server.dispose();
  setActiveSpaceId(null);
});

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={createQueryClient()}>{children}</QueryClientProvider>
);

const refusal = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ApiError);
    return e as ApiError;
  }
  throw new Error("expected a refusal");
};

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

describe("roots", () => {
  it("lists shared first, then live agents by name with their names, nothing else", async () => {
    const { roots } = await getSpaceRoots();
    expect(roots[0]).toMatchObject({ handle: "shared", kind: "shared", label: "Shared knowledge" });
    const agents = roots.filter((r) => r.kind === "agent");
    expect(agents.map((r) => r.label)).toEqual([...agents.map((r) => r.label)].sort());
    expect(agents.length).toBeGreaterThan(0);
    for (const a of agents) expect(a.avatarSeed).toBeTruthy();
    expect(roots.slice(1).every((r) => r.kind === "agent")).toBe(true);
    expect(roots.some((r) => r.handle.startsWith("former-"))).toBe(false);
  });

  it("the hook answers", async () => {
    const { result } = renderHook(() => useSpaceRoots(), { wrapper });
    await waitFor(() => expect(result.current.data?.roots[0]?.handle).toBe("shared"));
  });
});

describe("tree and file", () => {
  it("shared holds INDEX.md and a notes folder, folders first", async () => {
    const tree = await getSpaceTree("shared");
    expect(tree.root.handle).toBe("shared");
    expect(tree.entries.map((e) => [e.name, e.kind])).toEqual([
      ["archive", "folder"],
      ["notes", "folder"],
      ["INDEX.md", "file"],
    ]);
    const notes = await getSpaceTree("shared/notes");
    expect(notes.entries.map((e) => e.path)).toContain("shared/notes/house-style.md");
  });

  it("an agent has MEMORY.md with a list and a table", async () => {
    const { roots } = await getSpaceRoots();
    const agent = roots.find((r) => r.kind === "agent")!;
    const file = await getSpaceFile(`${agent.handle}/MEMORY.md`);
    expect(file.content.kind).toBe("text");
    const body = file.content.kind === "text" ? file.content.text : "";
    expect(body).toContain("- Prefers");
    expect(body).toContain("| Topic | Where |");
  });

  it("an agent's MEMORY.md past 500 lines says where it is cut; a short one and a nested one do not", async () => {
    const long = await getSpaceFile("researcher/MEMORY.md");
    const body = long.content.kind === "text" ? long.content.text : "";
    const total = body.split("\n").length - 1;
    expect(total).toBeGreaterThan(500);
    expect(long.memoryCut).toEqual({
      maxLines: 500,
      maxBytes: 70 * 1024,
      by: "lines",
      loadedLines: 500,
      totalLines: total,
      totalBytes: new TextEncoder().encode(body).length,
    });
    expect(await getSpaceFile("zine-editor/MEMORY.md")).not.toHaveProperty("memoryCut");
    expect(await getSpaceFile("researcher/notes/todo.md")).not.toHaveProperty("memoryCut");
  });

  it("the binary-looking file says binary and is not editable", async () => {
    const file = await getSpaceFile("shared/notes/scan.pdf");
    expect(file.content).toEqual({ kind: "binary" });
    expect(file).toMatchObject({ editable: false, version: null, readOnlyReason: "binary" });
  });

  it("a text file is editable with its sha256; a redacted one is not", async () => {
    const file = await getSpaceFile("shared/notes/glossary.md");
    expect(file.editable).toBe(true);
    expect(file.version).toMatch(/^[0-9a-f]{64}$/);
    expect(file).not.toHaveProperty("readOnlyReason");
    const masked = await getSpaceFile("shared/notes/accounts.md");
    expect(masked).toMatchObject({ editable: false, version: null, readOnlyReason: "redacted" });
    expect(masked.content.kind).toBe("text");
  });

  it("the hook is lazy until enabled", async () => {
    const { result, rerender } = renderHook(({ on }) => useSpaceTree("shared", on), {
      wrapper,
      initialProps: { on: false },
    });
    expect(result.current.fetchStatus).toBe("idle");
    rerender({ on: true });
    await waitFor(() => expect(result.current.data?.entries.length).toBe(3));
  });

  it("the file hook reads one file", async () => {
    const { result } = renderHook(() => useSpaceFile("shared/INDEX.md"), { wrapper });
    await waitFor(() => expect(result.current.data?.bytes).toBeGreaterThan(0));
  });
});

describe("save and delete", () => {
  it("a save with the version it started from writes and answers the new version", async () => {
    const before = await getSpaceFile("shared/notes/glossary.md");
    const after = await saveSpaceFile({
      path: before.path,
      text: "# Glossary\n\nNew words.\n",
      version: before.version!,
    });
    expect(after.content).toEqual({ kind: "text", text: "# Glossary\n\nNew words.\n" });
    expect(after.version).not.toBe(before.version);
    expect((await getSpaceFile(before.path)).version).toBe(after.version);
  });

  it("a save from an old version is a 409 conflict and writes nothing", async () => {
    const before = await getSpaceFile("shared/INDEX.md");
    await saveSpaceFile({ path: before.path, text: "agent wrote this", version: before.version! });
    const e = await refusal(
      saveSpaceFile({ path: before.path, text: "mine", version: before.version! }),
    );
    expect([e.status, e.code]).toEqual([409, "conflict"]);
    expect(e.details).toEqual({ reason: "conflict" });
    expect(e.message).toBe("The file changed since you opened it. Reload it and try again.");
    expect((await getSpaceFile(before.path)).content).toEqual({
      kind: "text",
      text: "agent wrote this",
    });
  });

  it("a redacted file refuses a save", async () => {
    const e = await refusal(
      saveSpaceFile({ path: "shared/notes/accounts.md", text: "x", version: "0".repeat(64) }),
    );
    expect([e.status, e.details]).toEqual([400, { reason: "redacted" }]);
  });

  it("a file with CRLF line endings is read only and refuses a save, as the API does", async () => {
    const before = await getSpaceFile("shared/notes/glossary.md");
    await saveSpaceFile({ path: before.path, text: "one\r\ntwo\r\n", version: before.version! });
    const crlf = await getSpaceFile(before.path);
    expect(crlf).toMatchObject({ editable: false, version: null, readOnlyReason: "line_endings" });
    const e = await refusal(
      saveSpaceFile({ path: before.path, text: "x", version: "0".repeat(64) }),
    );
    expect([e.status, e.details]).toEqual([400, { reason: "line_endings" }]);
  });

  it("new text with a NUL is refused, as the API does", async () => {
    const before = await getSpaceFile("shared/notes/glossary.md");
    const e = await refusal(
      saveSpaceFile({ path: before.path, text: "a\u0000b", version: before.version! }),
    );
    expect(e.status).toBe(400);
    expect((await getSpaceFile(before.path)).content).toEqual(before.content);
  });

  it("a binary file, a folder and a root refuse a save as the API does", async () => {
    const v = "0".repeat(64);
    const binary = await refusal(
      saveSpaceFile({ path: "shared/notes/scan.pdf", text: "x", version: v }),
    );
    expect([binary.status, binary.details]).toEqual([400, { reason: "binary" }]);
    const folder = await refusal(saveSpaceFile({ path: "shared/notes", text: "x", version: v }));
    expect([folder.status, folder.details]).toEqual([400, { reason: "not_a_file" }]);
    const root = await refusal(saveSpaceFile({ path: "shared", text: "x", version: v }));
    expect([root.status, root.details]).toEqual([400, { reason: "is_root" }]);
  });

  it("a member's save and delete are 403 and change nothing", async () => {
    const before = await getSpaceFile("shared/INDEX.md");
    server.db.table<SpaceRow>(T.spaces).update(SPACE.polvera, { role: "member" });
    const save = await refusal(
      saveSpaceFile({ path: before.path, text: "x", version: before.version! }),
    );
    expect([save.status, save.code]).toEqual([403, "forbidden"]);
    expect((await refusal(deleteSpacePath(before.path))).status).toBe(403);
    expect((await getSpaceFile(before.path)).version).toBe(before.version);
  });

  it("a folder holding a hidden file is 400 has_hidden and stays", async () => {
    const e = await refusal(deleteSpacePath("shared/archive"));
    expect([e.status, e.details]).toEqual([400, { reason: "has_hidden" }]);
    expect(e.message).toBe(
      "This folder holds hidden or protected files, so it cannot be deleted here.",
    );
    expect((await getSpaceTree("shared/archive")).entries.map((x) => x.name)).toEqual([
      "old-plan.md",
    ]);
  });

  it("deletes a file, then a folder and everything in it; a root is refused", async () => {
    expect(await deleteSpacePath("shared/INDEX.md")).toEqual({
      path: "shared/INDEX.md",
      kind: "file",
    });
    expect((await refusal(getSpaceFile("shared/INDEX.md"))).status).toBe(404);
    expect(await deleteSpacePath("shared/notes")).toEqual({ path: "shared/notes", kind: "folder" });
    expect((await refusal(getSpaceTree("shared/notes"))).status).toBe(404);
    const root = await refusal(deleteSpacePath("shared"));
    expect([root.status, root.details]).toEqual([400, { reason: "is_root" }]);
    expect((await refusal(deleteSpacePath("shared/nope.md"))).status).toBe(404);
  });
});

describe("refusals", () => {
  it.each(["shared/../x", "../shared", "shared/.hidden", ".git", "/shared"])(
    "%s is a 400",
    async (path) => {
      expect((await refusal(getSpaceTree(path))).status).toBe(400);
    },
  );
  it("an unknown handle is a 404", async () => {
    expect((await refusal(getSpaceTree("nobody"))).status).toBe(404);
  });
  it("another space's agent is a 404", async () => {
    expect((await refusal(getSpaceTree("builder"))).status).toBe(404);
  });
  it("a missing file is a 404, a folder as a file a 400, a file as a folder a 400", async () => {
    expect((await refusal(getSpaceFile("shared/nope.md"))).status).toBe(404);
    expect((await refusal(getSpaceFile("shared/notes"))).status).toBe(400);
    expect((await refusal(getSpaceTree("shared/INDEX.md"))).status).toBe(400);
  });
});

describe("no ids", () => {
  it("no body holds a uuid", async () => {
    const { roots } = await getSpaceRoots();
    const bodies: unknown[] = [roots];
    for (const r of roots) {
      const tree = await getSpaceTree(r.handle);
      bodies.push(tree);
      for (const e of tree.entries) if (e.kind === "file") bodies.push(await getSpaceFile(e.path));
    }
    expect(JSON.stringify(bodies)).not.toMatch(UUID);
  });
});
