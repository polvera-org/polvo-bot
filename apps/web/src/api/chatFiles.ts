import type { ChatFileDto } from "@polvo/shared";
import { useQuery } from "@tanstack/react-query";

import { getActiveSpaceId, useActiveSpaceId } from "../state/activeSpace";
import { apiBase, request } from "./client";
import { spaceKey } from "./queryClient";

/*
 * Files delivered to a chat (#717): `GET /threads/:id/attachments/:aid` (the bytes: a picture
 * inline, anything else as a download) and `.../file` (what the Files screen shows). Components
 * import from here, not from the api barrel.
 */

const base = (threadId: string, id: string) =>
  `/threads/${encodeURIComponent(threadId)}/attachments/${encodeURIComponent(id)}`;

/**
 * Where a chat file's bytes are served, with `?space=` because a link or an `<img>` sends no
 * headers. `download`: always as a download, a picture too.
 */
export function chatFileContentUrl(
  threadId: string,
  id: string,
  o: { download?: boolean } = {},
): string {
  const qs = new URLSearchParams();
  const space = getActiveSpaceId();
  if (space) qs.set("space", space);
  if (o.download) qs.set("download", "1");
  const q = qs.toString();
  return `${apiBase()}${base(threadId, id)}${q ? `?${q}` : ""}`;
}

/** One chat file as the Files screen shows it. */
export const getChatFile = (threadId: string, id: string) =>
  request<ChatFileDto>(`${base(threadId, id)}/file`);

/** A delivered file never changes: read once per screen. */
export function useChatFile(threadId: string, id: string) {
  const spaceId = useActiveSpaceId();
  return useQuery({
    queryKey: spaceKey(spaceId, "chatFiles", threadId, id),
    queryFn: () => getChatFile(threadId, id),
    enabled: spaceId !== null,
    staleTime: Infinity,
  });
}
