import type { FolderFileDto, FolderTreeDto } from "@polvo/shared";
import { useQuery } from "@tanstack/react-query";
import { getActiveSpaceId, useActiveSpaceId } from "../state/activeSpace";
import { apiBase, request } from "./client";
import { spaceKey } from "./queryClient";
import { useRawFrame } from "./rawFrame";
import { useRawImage } from "./rawImage";

/* ---- a folder's files: its base branch, read only (`GET /workspaces/:id/tree|file|raw`) ---- */

const ws = (id: string) => `/workspaces/${encodeURIComponent(id)}`;

/** How long a read of a folder stays fresh. */
export const FOLDER_STALE_MS = 30_000;

/** One folder's entries; `path` "" is the root. */
export const getFolderTree = (id: string, path: string) =>
  request<FolderTreeDto>(`${ws(id)}/tree`, { query: { path } });

/** One file, as the API shows it (text, picture, too large, hidden, ...). */
export const getFolderFile = (id: string, path: string) =>
  request<FolderFileDto>(`${ws(id)}/file`, { query: { path } });

/** Where a picture, PDF or page of a folder is served, with `?space=`: an `<img>` or `<iframe>` sends no headers. */
export function folderRawUrl(id: string, path: string): string {
  const qs = new URLSearchParams({ path });
  const space = getActiveSpaceId();
  if (space) qs.set("space", space);
  return `${apiBase()}${ws(id)}/raw?${qs.toString()}`;
}

/** The query of one copy listing: the one definition the hook and the tree's batch read share. */
export const folderTreeQuery = (spaceId: string | null, id: string, path: string) => ({
  queryKey: spaceKey(spaceId, "workspaces", id, "tree", path),
  queryFn: () => getFolderTree(id, path),
  staleTime: FOLDER_STALE_MS,
});

/** A folder's entries at `path`. Pass `enabled` false until the branch opens. */
export function useFolderTree(id: string, path: string, enabled = true) {
  const spaceId = useActiveSpaceId();
  return useQuery({
    ...folderTreeQuery(spaceId, id, path),
    enabled: spaceId !== null && enabled && id !== "",
  });
}

/** One file of a folder. */
export function useFolderFile(id: string, path: string) {
  const spaceId = useActiveSpaceId();
  return useQuery({
    queryKey: spaceKey(spaceId, "workspaces", id, "file", path),
    queryFn: () => getFolderFile(id, path),
    enabled: spaceId !== null && id !== "" && path !== "",
    staleTime: FOLDER_STALE_MS,
  });
}

/** The `src` of a picture here (`useRawImage` at `folderRawUrl`). */
export function useFolderImage(id: string, path: string): { src: string | null; failed: boolean } {
  return useRawImage(folderRawUrl(id, path));
}

/** The `src` of a PDF or page preview here (`useRawFrame` at `folderRawUrl`). */
export function useFolderFrame(id: string, path: string): { src: string | null; failed: boolean } {
  return useRawFrame(folderRawUrl(id, path));
}
