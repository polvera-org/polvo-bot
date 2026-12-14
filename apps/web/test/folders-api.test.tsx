// The folders tab's data: hooks and fetchers against the mock's trees (`mock/domains/folders.ts`).
import { FOLDER_LIST_MAX } from "@polvo/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ApiError,
  folderRawUrl,
  getFolderFile,
  getFolderTree,
  useFolderFile,
  useFolderImage,
  useFolderTree,
} from "../src/api";
import { createQueryClient } from "../src/api/queryClient";
import { type MockServer } from "../src/mock";
import { SPACE, WORKSPACE } from "../src/mock/fixtures/ids";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { startMockServer } from "./helpers";

const BOOK = WORKSPACE.polBook;
const inSpace = { headers: { "x-space-id": SPACE.polvera } };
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
const contentOf = async (path: string) => (await getFolderFile(BOOK, path)).content;

describe("folder tree", () => {
  it("lists the root, folders first, by name, and marks .env sensitive", async () => {
    const tree = await getFolderTree(BOOK, "");
    expect(tree.workspaceId).toBe(BOOK);
    expect(tree.ref).toMatchObject({ branch: "main", stale: null });
    const names = tree.entries.map((e) => e.name);
    const firstFile = tree.entries.findIndex((e) => e.kind !== "folder");
    expect(tree.entries.slice(0, firstFile).every((e) => e.kind === "folder")).toBe(true);
    expect(names.slice(0, firstFile)).toEqual([...names.slice(0, firstFile)].sort());
    expect(tree.entries.find((e) => e.name === ".env")).toMatchObject({ kind: "file", sensitive: true });
    expect(tree.entries.find((e) => e.name === "latest")?.kind).toBe("link");
    expect((await getFolderTree(BOOK, "vendor")).entries[0]).toMatchObject({ kind: "submodule" });
  });

  it("cuts a long folder at the cap and says so", async () => {
    const tree = await getFolderTree(BOOK, "assets/icons");
    expect(tree.entries).toHaveLength(FOLDER_LIST_MAX);
    expect(tree.total).toBe(600);
    expect(tree.truncated).toBe(true);
  });

  it("goes six levels down", async () => {
    const deep = await getFolderTree(BOOK, "packages/app/src/features/editor/plugins");
    expect(deep.entries.map((e) => e.name)).toEqual(["index.ts"]);
  });

  it("is read by the hook only when enabled", async () => {
    const off = renderHook(() => useFolderTree(BOOK, "", false), { wrapper });
    expect(off.result.current.fetchStatus).toBe("idle");
    const on = renderHook(() => useFolderTree(BOOK, "src"), { wrapper });
    await waitFor(() => expect(on.result.current.data?.entries.map((e) => e.name)).toEqual(["index.ts", "styles.css"]));
  });
});

describe("folder file", () => {
  it("reads text, with its headings and a table", async () => {
    const c = await contentOf("README.md");
    expect(c.kind === "text" && c.text).toContain("| Chapter | Pages | Status |");
    expect((await contentOf("empty.txt"))).toEqual({ kind: "text", text: "" });
  });

  it("answers each kind of content", async () => {
    expect(await contentOf("assets/cover.png")).toEqual({ kind: "image", mime: "image/png" });
    expect(await contentOf("fonts/body.woff2")).toEqual({ kind: "binary" });
    expect(await contentOf("data/big.csv")).toMatchObject({ kind: "too_large" });
    expect(await contentOf(".env")).toEqual({ kind: "hidden" });
    expect(await contentOf("latest")).toEqual({ kind: "link" });
    expect(await contentOf("vendor/engine")).toEqual({ kind: "submodule" });
  });

  it("is read by the hook", async () => {
    const { result } = renderHook(() => useFolderFile(BOOK, "src/index.ts"), { wrapper });
    await waitFor(() => expect(result.current.data?.content.kind).toBe("text"));
  });

  it("serves a picture's bytes at the raw url, and only a picture", async () => {
    const res = await server.fetch(folderRawUrl(BOOK, "assets/cover.png"), inSpace);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(8);
    const text = await server.fetch(folderRawUrl(BOOK, "README.md"), inSpace);
    expect(text.status).toBe(404);
    expect(folderRawUrl(BOOK, "a b.png")).toContain(`space=${SPACE.polvera}`);
  });

  it("hands a picture to an <img> as an object URL on the mock", async () => {
    Object.assign(URL, {
      createObjectURL: () => "blob:fake",
      revokeObjectURL: () => undefined,
    });
    const { result } = renderHook(() => useFolderImage(BOOK, "assets/cover.png"));
    await waitFor(() => expect(result.current.src).not.toBeNull());
    const gone = renderHook(() => useFolderImage(BOOK, "README.md"));
    await waitFor(() => expect(gone.result.current.failed).toBe(true));
  });
});

describe("refusals", () => {
  it("refuses a path that is not allowed with 400", async () => {
    for (const bad of ["../x", "/etc", "a//b", "-x", "a\\b", "a/./b"]) {
      expect(await refusal(getFolderFile(BOOK, bad))).toMatchObject({ status: 400 });
      expect(await refusal(getFolderTree(BOOK, bad))).toMatchObject({ status: 400 });
    }
  });

  it("answers 404 for a missing path and for a folder of another space", async () => {
    expect(await refusal(getFolderFile(BOOK, "gone.md"))).toMatchObject({ status: 404 });
    expect(await refusal(getFolderTree(BOOK, "nope"))).toMatchObject({ status: 404 });
    expect(await refusal(getFolderTree(WORKSPACE.cobuSite, ""))).toMatchObject({ status: 404 });
  });

  it("answers 409 for a file asked as a folder and the other way", async () => {
    expect((await refusal(getFolderTree(BOOK, "README.md"))).details).toMatchObject({ reason: "not_a_folder" });
    expect((await refusal(getFolderFile(BOOK, "src"))).details).toMatchObject({ reason: "not_a_file" });
  });

  it("answers 409 not_ready for a folder that is missing or still copying", async () => {
    const zine = "00000004-0000-4000-8000-000000000202";
    expect(await refusal(getFolderTree(zine, ""))).toMatchObject({ status: 409 });
    setActiveSpaceId(SPACE.mavu);
    const err = await refusal(getFolderTree(WORKSPACE.mavuDocs, ""));
    expect(err).toMatchObject({ status: 409 });
    expect(err.details).toMatchObject({ reason: "not_ready" });
  });

  it("gives the other folders a README and a source file", async () => {
    setActiveSpaceId(SPACE.mavu);
    const tree = await getFolderTree(WORKSPACE.mavuApp, "");
    expect(tree.entries.map((e) => e.name)).toEqual(["src", "README.md"]);
  });
});
