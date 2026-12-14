import type { FolderDiskFileDto, FolderDiskTreeDto, FolderSourceDto } from "@polvo/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { getActiveSpaceId, useActiveSpaceId } from "../state/activeSpace";
import { apiBase, request } from "./client";
import { spaceKey } from "./queryClient";
import { isMockTransport, transportFetch } from "./transport";

/*
 * A folder as it is on disk (`GET /workspaces/:id/source`, `/disk/tree|file|raw`): git marks on
 * every entry. Read the source first; a folder that is not on disk answers 409 `not_on_disk` and
 * the screen falls back to the copy (`api/folders.ts`). Components import from here, not from the
 * api barrel.
 */

const ws = (id: string) => `/workspaces/${encodeURIComponent(id)}`;

/** How long a read of the disk stays fresh. A refocus reads again. */
export const FOLDER_DISK_STALE_MS = 5_000;

const refreshQuery = (refresh: boolean | undefined) => (refresh ? { refresh: "1" } : {});

/** Disk or copy for one folder, with git's summary. `refresh` skips the server's short cache. */
export const getFolderSource = (id: string, refresh?: boolean) =>
  request<FolderSourceDto>(`${ws(id)}/source`, { query: refreshQuery(refresh) });

/** One folder's entries on disk with git marks; `path` "" is the root. */
export const getDiskTree = (id: string, path: string, refresh?: boolean) =>
  request<FolderDiskTreeDto>(`${ws(id)}/disk/tree`, { query: { path, ...refreshQuery(refresh) } });

/** One file on disk: the working copy, or HEAD's version of a deleted one. */
export const getDiskFile = (id: string, path: string) =>
  request<FolderDiskFileDto>(`${ws(id)}/disk/file`, { query: { path } });

/** Where a picture on disk is served, with `?space=` because an `<img>` sends no headers. */
export function diskRawUrl(id: string, path: string): string {
  const qs = new URLSearchParams({ path });
  const space = getActiveSpaceId();
  if (space) qs.set("space", space);
  return `${apiBase()}${ws(id)}/disk/raw?${qs.toString()}`;
}

/** Keys under one folder's source and disk reads. */
const sourceKey = (spaceId: string | null, id: string) =>
  spaceKey(spaceId, "workspaces", id, "source");
const diskKey = (spaceId: string | null, id: string, ...rest: unknown[]) =>
  spaceKey(spaceId, "workspaces", id, "disk", ...rest);

/** Where a folder is read from now: disk or polvo's copy, and why. */
export function useFolderSource(id: string) {
  const spaceId = useActiveSpaceId();
  return useQuery({
    queryKey: sourceKey(spaceId, id),
    queryFn: () => getFolderSource(id),
    enabled: spaceId !== null && id !== "",
    staleTime: FOLDER_DISK_STALE_MS,
    refetchOnWindowFocus: true,
  });
}

/** A folder's entries on disk at `path`. Pass `enabled` false until the branch opens. */
export function useDiskTree(id: string, path: string, enabled = true) {
  const spaceId = useActiveSpaceId();
  return useQuery({
    queryKey: diskKey(spaceId, id, "tree", path),
    queryFn: () => getDiskTree(id, path),
    enabled: spaceId !== null && enabled && id !== "",
    staleTime: FOLDER_DISK_STALE_MS,
    refetchOnWindowFocus: true,
  });
}

/** One file on disk. */
export function useDiskFile(id: string, path: string) {
  const spaceId = useActiveSpaceId();
  return useQuery({
    queryKey: diskKey(spaceId, id, "file", path),
    queryFn: () => getDiskFile(id, path),
    enabled: spaceId !== null && id !== "" && path !== "",
    staleTime: FOLDER_DISK_STALE_MS,
    refetchOnWindowFocus: true,
  });
}

/**
 * The `src` of a picture on disk. The API serves it at `diskRawUrl`, which the `<img>` loads
 * itself. The mock answers inside the page, where an `<img>` cannot reach it: its picture comes
 * through the transport and is handed over as an object URL, freed when it changes. `src` is null
 * until there is one; `failed`: the mock had none.
 */
export function useDiskImage(id: string, path: string): { src: string | null; failed: boolean } {
  const url = diskRawUrl(id, path);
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

/**
 * Read one folder again now. On disk: the source and every disk listing already on screen, with
 * `refresh=1` so the server's short cache is skipped; open files are refetched too. In polvo's
 * copy: the copy's listings and files are marked stale and read again. A listing that cannot be
 * read (its folder is gone) is dropped from the cache instead of failing the others; a failed
 * source read fails the mutation, and `onError` says so.
 */
export function useRefreshFolder(id: string, onError?: (err: unknown) => void) {
  const qc = useQueryClient();
  const spaceId = useActiveSpaceId();
  return useMutation({
    mutationFn: async () => {
      const source = await getFolderSource(id, true);
      qc.setQueryData(sourceKey(spaceId, id), source);
      if (source.source !== "disk") {
        await Promise.all([
          qc.invalidateQueries({ queryKey: spaceKey(spaceId, "workspaces", id, "tree") }),
          qc.invalidateQueries({ queryKey: spaceKey(spaceId, "workspaces", id, "file") }),
        ]);
        return source;
      }
      const trees = qc.getQueryCache().findAll({ queryKey: diskKey(spaceId, id, "tree") });
      await Promise.allSettled(
        trees.map(async (q) => {
          const path = q.queryKey[q.queryKey.length - 1];
          if (typeof path !== "string") return;
          try {
            qc.setQueryData(q.queryKey, await getDiskTree(id, path, true));
          } catch {
            // ignore: a listing that cannot be read any more is dropped, so it is asked for afresh
            qc.removeQueries({ queryKey: q.queryKey, exact: true });
          }
        }),
      );
      await qc.invalidateQueries({ queryKey: diskKey(spaceId, id, "file") });
      return source;
    },
    onError,
  });
}
