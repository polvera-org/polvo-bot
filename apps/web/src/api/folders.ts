import type { FolderFileDto, FolderTreeDto } from "@polvo/shared";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { getActiveSpaceId, useActiveSpaceId } from "../state/activeSpace";
import { apiBase, request } from "./client";
import { spaceKey } from "./queryClient";
import { isMockTransport, transportFetch } from "./transport";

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

/** Where a picture of a folder is served, with `?space=` because an `<img>` sends no headers. */
export function folderRawUrl(id: string, path: string): string {
  const qs = new URLSearchParams({ path });
  const space = getActiveSpaceId();
  if (space) qs.set("space", space);
  return `${apiBase()}${ws(id)}/raw?${qs.toString()}`;
}

/** A folder's entries at `path`. Pass `enabled` false until the branch opens. */
export function useFolderTree(id: string, path: string, enabled = true) {
  const spaceId = useActiveSpaceId();
  return useQuery({
    queryKey: spaceKey(spaceId, "workspaces", id, "tree", path),
    queryFn: () => getFolderTree(id, path),
    enabled: spaceId !== null && enabled && id !== "",
    staleTime: FOLDER_STALE_MS,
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

/**
 * The `src` of a picture in a folder. The API serves it at `folderRawUrl`, which the `<img>` loads
 * itself. The mock answers inside the page, where an `<img>` cannot reach it: its picture comes
 * through the transport and is handed over as an object URL, freed when it changes. `src` is null
 * until there is one; `failed`: the mock had none.
 */
export function useFolderImage(id: string, path: string): { src: string | null; failed: boolean } {
  const url = folderRawUrl(id, path);
  const mock = isMockTransport();
  const [loaded, setLoaded] = useState<{ url: string; src: string | null } | null>(null);
  useEffect(() => {
    if (!mock) return;
    let gone = false;
    let made: string | null = null;
    const space = getActiveSpaceId();
    transportFetch(url, { headers: space ? { "x-space-id": space } : {} })
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (gone) return;
        made = blob ? URL.createObjectURL(blob) : null;
        setLoaded({ url, src: made });
      })
      .catch(() => {
        if (!gone) setLoaded({ url, src: null });
      });
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [mock, url]);
  if (!mock) return { src: url, failed: false };
  const now = loaded?.url === url ? loaded : null;
  return { src: now?.src ?? null, failed: now !== null && now.src === null };
}
