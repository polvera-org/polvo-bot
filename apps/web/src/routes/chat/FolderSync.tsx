import { ArrowsClockwiseIcon } from "@phosphor-icons/react/dist/csr/ArrowsClockwise";
import type { FolderFreshness, SessionSyncResult } from "@polvo/shared";
import { Button, Icon, useToast } from "@polvo/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { errorMessage } from "../../api";
import { getSessionFreshness, syncSession } from "../../api/chat";
import { spaceKey } from "../../api/queryClient";
import { useActiveSpaceId } from "../../state/activeSpace";

/** How often the hint asks again while the chat is open. */
const FRESHNESS_MS = 60_000;

/** "polvo-bot is 12 commits behind dev". */
export function behindWords(f: Pick<FolderFreshness, "name" | "baseBranch" | "behind">): string {
  const n = f.behind ?? 0;
  return `${f.name} is ${n} ${n === 1 ? "commit" : "commits"} behind ${f.baseBranch}`;
}

/**
 * What a sync means, in a sentence the owner can act on. A failed fetch is said too: the sync ran
 * against what Polvo already had, so "up to date" would not be true.
 */
export function syncWords(
  name: string,
  r: SessionSyncResult,
): { title: string; ok: boolean; description?: string } {
  const words = statusWords(name, r);
  if (!r.fetchError) return words;
  const fetch = `Couldn't fetch the latest changes: ${r.fetchError}`;
  if (!words.ok) return { ...words, description: `${fetch}.` };
  return {
    title: fetch,
    ok: false,
    description: `${name} is synced to what Polvo already had.`,
  };
}

/** "README.md", "a.ts and b.ts", "a.ts, b.ts, c.ts and 2 more". */
export function fileList(paths: string[], max = 3): string {
  const shown = paths.slice(0, max);
  const more = paths.length - shown.length;
  if (more > 0) return `${shown.join(", ")} and ${more} more`;
  if (shown.length <= 1) return shown[0] ?? "some files";
  return `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}`;
}

function statusWords(name: string, r: SessionSyncResult): { title: string; ok: boolean } {
  switch (r.status) {
    case "synced":
    case "current":
      if (r.merged)
        return { title: `${name} is up to date. Its kept changes stay, with the base merged in.`, ok: true };
      return { title: `${name} is up to date`, ok: true };
    case "conflicts":
      return {
        title: `${name} can't be synced: ${fileList(r.conflicts ?? [])} changed in the base too. Ask the agent to bring the folder up to date, or discard the changes.`,
        ok: false,
      };
    case "unsaved":
      return { title: `Keep or discard the changes in ${name} first, then sync.`, ok: false };
    case "kept_changes":
      return {
        title: `${name} has kept changes that are not sent yet. Open a pull request or discard them, then sync.`,
        ok: false,
      };
    case "diverged":
      return {
        title: `The base of ${name} was rewritten. Start a new conversation to work from it.`,
        ok: false,
      };
  }
}

/**
 * A quiet line above the composer while a folder's copy is behind its base branch, with
 * "Fetch and sync". Nothing shows when every folder is current or the chat has no git folder.
 */
export function FolderSync({ sessionId, busy }: { sessionId: string | null; busy: boolean }) {
  const spaceId = useActiveSpaceId();
  const qc = useQueryClient();
  const { toast } = useToast();
  const key = spaceKey(spaceId, "sessions", sessionId ?? "", "freshness");
  const fresh = useQuery({
    queryKey: key,
    queryFn: () => getSessionFreshness(sessionId!),
    enabled: spaceId !== null && sessionId !== null,
    refetchInterval: FRESHNESS_MS,
    staleTime: FRESHNESS_MS / 2,
    retry: false,
  });
  const sync = useMutation({
    mutationFn: (f: FolderFreshness) => syncSession(sessionId!, f.workspaceId),
    onSuccess: (r, f) => {
      const words = syncWords(f.name, r);
      toast({
        title: words.title,
        ...(words.description ? { description: words.description } : {}),
        variant: words.ok ? "success" : "info",
      });
      void qc.invalidateQueries({ queryKey: key });
    },
    onError: (err) => toast({ title: errorMessage(err, "Couldn't sync. Try again."), variant: "danger" }),
  });
  const behind = (fresh.data?.items ?? []).filter((f) => (f.behind ?? 0) > 0);
  if (!sessionId || behind.length === 0) return null;
  return (
    <div className="folder-sync" role="status">
      {behind.map((f) => (
        <div key={f.workspaceId} className="folder-sync__row">
          <span className="folder-sync__words">{behindWords(f)}</span>
          <Button
            variant="ghost"
            size="sm"
            leadingIcon={<Icon icon={ArrowsClockwiseIcon} />}
            loading={sync.isPending && sync.variables?.workspaceId === f.workspaceId}
            disabled={busy || sync.isPending}
            title={busy ? "Wait until the agent is done." : undefined}
            onClick={() => sync.mutate(f)}
          >
            Fetch and sync
          </Button>
        </div>
      ))}
    </div>
  );
}
