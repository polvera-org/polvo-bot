import type {
  SpaceFilesDeleteDto,
  SpaceFilesFileDto,
  SpaceFilesRootsDto,
  SpaceFilesTreeDto,
  SpaceFilesWriteBody,
} from "@polvo/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { getActiveSpaceId, useActiveSpaceId } from "../state/activeSpace";
import { apiBase, request } from "./client";
import { spaceKey } from "./queryClient";
import { useRawFrame } from "./rawFrame";

/*
 * The space's own polvo files: shared knowledge and each agent's memory
 * (`GET /space-files/roots|tree|file|raw`, `PUT|DELETE /space-files/file`). A root is a handle, never
 * an id. Components import from here, not from the api barrel.
 */

/** How long a read stays fresh. A refocus reads again. */
export const SPACE_FILES_STALE_MS = 5_000;

/** The roots: shared knowledge, then live agents by name. */
export const getSpaceRoots = () => request<SpaceFilesRootsDto>("/space-files/roots");

/** One folder's entries; `path` is `<handle>[/<folder>]`. */
export const getSpaceTree = (path: string) =>
  request<SpaceFilesTreeDto>("/space-files/tree", { query: { path } });

/** One file; `path` is `<handle>/<file>`. */
export const getSpaceFile = (path: string) =>
  request<SpaceFilesFileDto>("/space-files/file", { query: { path } });

/** Where an .html page here is served for its preview, with `?space=`: an `<iframe>` sends no headers. */
export function spaceFilesRawUrl(path: string): string {
  const qs = new URLSearchParams({ path });
  const space = getActiveSpaceId();
  if (space) qs.set("space", space);
  return `${apiBase()}/space-files/raw?${qs.toString()}`;
}

/** The `src` of an .html page's preview here (`useRawFrame` at `spaceFilesRawUrl`). */
export function useSpaceFrame(path: string): { src: string | null; failed: boolean } {
  return useRawFrame(spaceFilesRawUrl(path));
}

/**
 * Replace a text file's contents. `version` is the one the edit started from; a file that changed
 * since answers 409 `conflict` and nothing is written.
 */
export const saveSpaceFile = (body: SpaceFilesWriteBody) =>
  request<SpaceFilesFileDto>("/space-files/file", { method: "PUT", body });

/** Delete a file, or a folder and everything in it. A root itself is refused. */
export const deleteSpacePath = (path: string) =>
  request<SpaceFilesDeleteDto>("/space-files/file", { method: "DELETE", query: { path } });

/** The folder `path` is in: `<handle>` for a file at a root's top. */
export const parentOfSpacePath = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

const fileKey = (spaceId: string | null, path: string) =>
  spaceKey(spaceId, "spaceFiles", "file", path);
const treeKey = (spaceId: string | null, path: string) =>
  spaceKey(spaceId, "spaceFiles", "tree", path);

/** Save a file: the answer becomes the file's cached read, and its folder is read again. */
export function useSaveSpaceFile() {
  const qc = useQueryClient();
  const spaceId = useActiveSpaceId();
  return useMutation({
    mutationFn: saveSpaceFile,
    onSuccess: (file) => {
      qc.setQueryData(fileKey(spaceId, file.path), file);
      void qc.invalidateQueries({ queryKey: treeKey(spaceId, parentOfSpacePath(file.path)) });
    },
  });
}

/**
 * Delete a file or a folder: its cached reads (and everything under a folder) are dropped, and
 * the folder it was in and the roots are read again.
 */
export function useDeleteSpacePath() {
  const qc = useQueryClient();
  const spaceId = useActiveSpaceId();
  return useMutation({
    mutationFn: deleteSpacePath,
    onSuccess: (gone) => {
      const under = (key: readonly unknown[]) => {
        const p = key[key.length - 1];
        return typeof p === "string" && (p === gone.path || p.startsWith(`${gone.path}/`));
      };
      for (const kind of ["file", "tree"] as const) {
        qc.removeQueries({
          queryKey: spaceKey(spaceId, "spaceFiles", kind),
          predicate: (q) => under(q.queryKey),
        });
      }
      void qc.invalidateQueries({ queryKey: treeKey(spaceId, parentOfSpacePath(gone.path)) });
      void qc.invalidateQueries({ queryKey: spaceKey(spaceId, "spaceFiles", "roots") });
    },
  });
}

/** The space's roots. */
export function useSpaceRoots() {
  const spaceId = useActiveSpaceId();
  return useQuery({
    queryKey: spaceKey(spaceId, "spaceFiles", "roots"),
    queryFn: getSpaceRoots,
    enabled: spaceId !== null,
    staleTime: SPACE_FILES_STALE_MS,
    refetchOnWindowFocus: true,
  });
}

/** The query of one space listing: the one definition the hook and the tree's batch read share. */
export const spaceTreeQuery = (spaceId: string | null, path: string) => ({
  queryKey: spaceKey(spaceId, "spaceFiles", "tree", path),
  queryFn: () => getSpaceTree(path),
  staleTime: SPACE_FILES_STALE_MS,
  refetchOnWindowFocus: true,
});

/** A folder's entries at `path`. Pass `enabled` false until the branch opens. */
export function useSpaceTree(path: string, enabled = true) {
  const spaceId = useActiveSpaceId();
  return useQuery({
    ...spaceTreeQuery(spaceId, path),
    enabled: spaceId !== null && enabled && path !== "",
  });
}

/** One file. */
export function useSpaceFile(path: string) {
  const spaceId = useActiveSpaceId();
  return useQuery({
    queryKey: fileKey(spaceId, path),
    queryFn: () => getSpaceFile(path),
    enabled: spaceId !== null && path !== "",
    staleTime: SPACE_FILES_STALE_MS,
    refetchOnWindowFocus: true,
  });
}
