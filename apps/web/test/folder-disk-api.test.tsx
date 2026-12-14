// The folders tab's live disk data: hooks and fetchers against the mock's disk folders.
import { FOLDER_LIST_MAX } from "@polvo/shared";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  diskRawUrl,
  getDiskFile,
  getDiskTree,
  getFolderSource,
  useDiskFile,
  useDiskImage,
  useDiskTree,
  useFolderSource,
  useRefreshFolder,
} from "../src/api/folderDisk";
import { ApiError } from "../src/api/client";
import { createQueryClient } from "../src/api/queryClient";
import { type MockServer } from "../src/mock";
import { DISK_FIXTURE_IDS } from "../src/mock/fixtures/folderDisk";
import { SPACE } from "../src/mock/fixtures/ids";
import { spaceKey } from "../src/api/queryClient";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { startMockServer } from "./helpers";

const { book, zine, mavu } = DISK_FIXTURE_IDS;
let server: MockServer;
let client: QueryClient;
beforeEach(() => {
  server = startMockServer();
  setActiveSpaceId(SPACE.polvera);
  client = createQueryClient();
});
afterEach(() => {
  server.dispose();
  setActiveSpaceId(null);
});

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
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

describe("folder source", () => {
  it("a reachable path folder is on disk, with git", async () => {
    const s = await getFolderSource(book);
    expect(s.source).toBe("disk");
    expect(s.reason).toBeNull();
    expect(s.git).toMatchObject({
      branch: "main",
      upstream: "origin/main",
      ahead: 2,
      behind: 1,
      changed: 2,
      untracked: 1,
      conflicted: 1,
    });
  });

  it("a folder with no upstream says so", async () => {
    setActiveSpaceId(SPACE.mavu);
    const s = await getFolderSource(mavu);
    expect(s.source).toBe("disk");
    expect(s.git).toMatchObject({ upstream: null, ahead: null, behind: null, changed: 0 });
  });

  it("a missing path folder is the copy, with a reason", async () => {
    const s = await getFolderSource(zine);
    expect(s).toMatchObject({ source: "copy", git: null });
    expect(s.reason).toBe("polvo can't open this folder on disk right now.");
  });

  it("a clone is the copy, with a reason", async () => {
    setActiveSpaceId(SPACE.cobu);
    const s = await getFolderSource(DISK_FIXTURE_IDS.shop);
    expect(s).toMatchObject({ source: "copy", reason: "This folder comes from a git address." });
  });

  it("accepts refresh=1 and refuses refresh=yes, and another space's folder", async () => {
    expect((await getFolderSource(book, true)).source).toBe("disk");
    const res = await server.fetch(`/api/workspaces/${book}/source?refresh=yes`, {
      headers: { "x-space-id": SPACE.polvera },
    });
    expect(res.status).toBe(400);
    setActiveSpaceId(SPACE.mavu);
    expect((await refusal(getFolderSource(book))).status).toBe(404);
  });

  it("useFolderSource reads the source", async () => {
    const { result } = renderHook(() => useFolderSource(book), { wrapper });
    await waitFor(() => expect(result.current.data?.source).toBe("disk"));
  });
});

describe("disk tree", () => {
  it("lists the root with marks and rollups, folders first", async () => {
    const t = await getDiskTree(book, "");
    expect(t.git?.ahead).toBe(2);
    expect(t.entries.map((e) => e.name)).toEqual([
      "assets",
      "docs",
      "node_modules",
      "notes",
      "src",
      ".env",
      "README.md",
      "package.json",
    ]);
    const by = Object.fromEntries(t.entries.map((e) => [e.name, e]));
    expect(by["README.md"]).toMatchObject({ status: "modified", onDisk: true });
    expect(by["node_modules"]).toMatchObject({
      kind: "folder",
      status: "ignored",
      changesInside: 0,
    });
    expect(by["docs"]).toMatchObject({ kind: "folder", changesInside: 1 });
    expect(by["notes"]).toMatchObject({ changesInside: 1 });
    expect(by["src"]).toMatchObject({ changesInside: 1 });
    expect(by[".env"]).toMatchObject({ sensitive: true, status: "ignored" });
    expect(t.total).toBeLessThanOrEqual(FOLDER_LIST_MAX);
    expect(JSON.stringify(t)).not.toContain("~/work");
  });

  it("marks a deleted file and an untracked one", async () => {
    const docs = await getDiskTree(book, "docs");
    expect(docs.entries.find((e) => e.name === "old.md")).toMatchObject({
      status: "deleted",
      onDisk: false,
      bytes: null,
    });
    const src = await getDiskTree(book, "src");
    expect(src.entries.find((e) => e.name === "new.ts")?.status).toBe("untracked");
    const notes = await getDiskTree(book, "notes");
    expect(notes.entries[0]?.status).toBe("conflicted");
  });

  it("refuses a bad path, a missing folder, a file, and the copy", async () => {
    expect((await refusal(getDiskTree(book, "../x"))).status).toBe(400);
    expect((await refusal(getDiskTree(book, "nope"))).status).toBe(404);
    expect((await refusal(getDiskTree(book, "README.md"))).status).toBe(409);
    expect((await refusal(getDiskTree(zine, ""))).status).toBe(409);
  });

  it("useDiskTree waits for enabled", async () => {
    const { result, rerender } = renderHook(({ on }) => useDiskTree(book, "", on), {
      wrapper,
      initialProps: { on: false },
    });
    expect(result.current.fetchStatus).toBe("idle");
    rerender({ on: true });
    await waitFor(() => expect(result.current.data?.entries.length).toBeGreaterThan(0));
  });
});

describe("not_on_disk", () => {
  it("answers 409 not_on_disk on every disk route for a copy folder", async () => {
    for (const path of ["tree", "file?path=a", "raw?path=a"]) {
      const res = await server.fetch(`/api/workspaces/${zine}/disk/${path}`, {
        headers: { "x-space-id": SPACE.polvera },
      });
      expect(res.status).toBe(409);
      expect(JSON.stringify(await res.json())).toContain("not_on_disk");
    }
    expect((await refusal(getDiskFile(zine, "a"))).status).toBe(409);
  });
});

describe("disk file", () => {
  it("shows the working copy of a modified file", async () => {
    const f = await getDiskFile(book, "README.md");
    expect(f).toMatchObject({ status: "modified", fromHead: false });
    expect(f.content.kind).toBe("text");
  });

  it("shows HEAD's version of a deleted file", async () => {
    const f = await getDiskFile(book, "docs/old.md");
    expect(f).toMatchObject({ status: "deleted", fromHead: true });
    expect(f.content).toMatchObject({ kind: "text" });
    expect(f.content.kind === "text" && f.content.text).toContain("Old guide");
  });

  it("hides .env and refuses a folder or a missing file", async () => {
    expect((await getDiskFile(book, ".env")).content).toEqual({ kind: "hidden" });
    expect((await refusal(getDiskFile(book, "docs"))).status).toBe(409);
    expect((await refusal(getDiskFile(book, "nope.md"))).status).toBe(404);
  });

  it("useDiskFile reads it", async () => {
    const { result } = renderHook(() => useDiskFile(book, "notes/merge.md"), { wrapper });
    await waitFor(() => expect(result.current.data?.status).toBe("conflicted"));
  });
});

describe("disk image", () => {
  it("serves a picture's bytes with nosniff, and refuses text", async () => {
    const res = await server.fetch(`/api/workspaces/${book}/disk/raw?path=assets/logo.png`, {
      headers: { "x-space-id": SPACE.polvera },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const bad = await server.fetch(`/api/workspaces/${book}/disk/raw?path=README.md`, {
      headers: { "x-space-id": SPACE.polvera },
    });
    expect(bad.status).toBe(404);
    expect(diskRawUrl(book, "a b.png")).toContain("/disk/raw?path=a+b.png");
  });

  it("useDiskImage hands over a src through the mock", async () => {
    if (!Reflect.has(URL, "createObjectURL")) {
      Object.assign(URL, { createObjectURL: () => "blob:fake", revokeObjectURL: () => undefined });
    }
    const { result } = renderHook(() => useDiskImage(book, "assets/logo.png"));
    await waitFor(() => expect(result.current.src).not.toBeNull());
    expect(result.current.failed).toBe(false);
    const gone = renderHook(() => useDiskImage(book, "README.md"));
    await waitFor(() => expect(gone.result.current.failed).toBe(true));
  });
});

describe("refresh", () => {
  it("refetches the source and the cached listings with refresh=1", async () => {
    const tree = renderHook(() => useDiskTree(book, ""), { wrapper });
    const src = renderHook(() => useFolderSource(book), { wrapper });
    await waitFor(() => expect(tree.result.current.data).toBeDefined());
    await waitFor(() => expect(src.result.current.data).toBeDefined());
    const before = src.result.current.data!.checkedAt;
    const urls: string[] = [];
    const orig = server.fetch.bind(server);
    server.fetch = (input: string, init?: RequestInit) => {
      urls.push(input);
      return orig(input, init);
    };
    await new Promise((r) => setTimeout(r, 5));
    const { result } = renderHook(() => useRefreshFolder(book), { wrapper });
    await act(async () => {
      await result.current.mutateAsync();
    });
    expect(urls.some((u) => u.includes("/source") && u.includes("refresh=1"))).toBe(true);
    expect(urls.some((u) => u.includes("/disk/tree") && u.includes("refresh=1"))).toBe(true);
    expect(src.result.current.data!.checkedAt >= before).toBe(true);
  });

  it("in polvo's copy, marks the copy's listings and files stale so they are read again", async () => {
    const tree = renderHook(() => useFolderSource(zine), { wrapper });
    await waitFor(() => expect(tree.result.current.data?.source).toBe("copy"));
    const treeKey = spaceKey(SPACE.polvera, "workspaces", zine, "tree", "");
    const fileKey = spaceKey(SPACE.polvera, "workspaces", zine, "file", "a.md");
    client.setQueryData(treeKey, { stale: "yes" });
    client.setQueryData(fileKey, { stale: "yes" });
    const { result } = renderHook(() => useRefreshFolder(zine), { wrapper });
    await act(async () => {
      await result.current.mutateAsync();
    });
    expect(client.getQueryState(treeKey)?.isInvalidated).toBe(true);
    expect(client.getQueryState(fileKey)?.isInvalidated).toBe(true);
  });

  it("a listing that cannot be read is dropped, the others still refresh, and a failed source says so", async () => {
    const root = renderHook(() => useDiskTree(book, ""), { wrapper });
    await waitFor(() => expect(root.result.current.data).toBeDefined());
    const goneKey = spaceKey(SPACE.polvera, "workspaces", book, "disk", "tree", "no-such-folder");
    client.setQueryData(goneKey, { stale: "yes" });
    const onError = vi.fn();
    const { result } = renderHook(() => useRefreshFolder(book, onError), { wrapper });
    await act(async () => {
      await result.current.mutateAsync();
    });
    expect(client.getQueryData(goneKey)).toBeUndefined();
    expect(root.result.current.data).toBeDefined();
    expect(onError).not.toHaveBeenCalled();

    setActiveSpaceId(SPACE.mavu); // another space: the folder is not there, the source read fails
    const failing = renderHook(() => useRefreshFolder(book, onError), { wrapper });
    await act(async () => {
      await failing.result.current.mutateAsync().catch(() => undefined);
    });
    expect(onError).toHaveBeenCalledTimes(1);
  });
});
