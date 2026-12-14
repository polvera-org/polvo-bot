import type { SpaceFilesFileDto, SpaceFilesRootsDto, SpaceFilesTreeDto } from "@polvo/shared";
import { useQuery } from "@tanstack/react-query";

import { useActiveSpaceId } from "../state/activeSpace";
import { request } from "./client";
import { spaceKey } from "./queryClient";

/*
 * The space's own polvo files, read only: shared knowledge and each agent's memory
 * (`GET /space-files/roots|tree|file`). A root is a handle, never an id. Components import from
 * here, not from the api barrel.
 */

/** How long a read stays fresh. A refocus reads again. */
export const SPACE_FILES_STALE_MS = 5_000;

/** The roots: shared knowledge, then agents by name, then a former agent. */
export const getSpaceRoots = () => request<SpaceFilesRootsDto>("/space-files/roots");

/** One folder's entries; `path` is `<handle>[/<folder>]`. */
export const getSpaceTree = (path: string) =>
  request<SpaceFilesTreeDto>("/space-files/tree", { query: { path } });

/** One file; `path` is `<handle>/<file>`. */
export const getSpaceFile = (path: string) =>
  request<SpaceFilesFileDto>("/space-files/file", { query: { path } });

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
    queryKey: spaceKey(spaceId, "spaceFiles", "file", path),
    queryFn: () => getSpaceFile(path),
    enabled: spaceId !== null && path !== "",
    staleTime: SPACE_FILES_STALE_MS,
    refetchOnWindowFocus: true,
  });
}
