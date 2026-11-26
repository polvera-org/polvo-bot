import { ArrowsClockwiseIcon } from "@phosphor-icons/react/dist/csr/ArrowsClockwise";
import type { FolderFreshness, SessionSyncResult } from "@polvo/shared";
import { Button, Icon, useToast } from "@polvo/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

import { errorMessage, useInvalidateSpace } from "../../api";
import { syncSession, useSessionFreshness } from "../../api/chat";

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

/** "README.md and src/a.ts changed in dev too, so shop-site can't be synced by itself." */
export function conflictWords(
  f: Pick<FolderFreshness, "name" | "baseBranch">,
  files: string[],
): string {
  return `${fileList(files)} changed in ${f.baseBranch} too, so ${f.name} can't be synced by itself. Nothing was changed.`;
}

/** The most files the message to the agent names; the rest are counted. */
const RESOLVE_FILES = 20;

/**
 * What "Ask <agent> to resolve" sends into the conversation, as if the owner had typed it: merge
 * the base branch into the conversation's branch and settle the files the sync named.
 */
export function resolveMessage(
  f: Pick<FolderFreshness, "name" | "baseBranch">,
  files: string[],
): string {
  return `Fetch and sync could not bring ${f.name} up to date: merging ${f.baseBranch} into your branch conflicts in ${fileList(files, RESOLVE_FILES)}. Merge the latest ${f.baseBranch} into your branch, resolve the conflicts in those files so that both sides' changes are kept where they can be, check that it still builds, and tell me what you decided in each file.`;
}

/** "Ask Shop Assistant to resolve". */
export const resolveLabel = (agentName: string): string => `Ask ${agentName} to resolve`;

/** What "Fetch and sync" does, said under it in the Changes sheet. */
export const SYNC_NOTE =
  "Fetch and sync brings in what the base branch gained. Kept changes stay, with the base merged in.";

/**
 * In the Changes sheet, while a folder's copy is behind its base branch: how far, and "Fetch and
 * sync". Nothing shows when every folder is current or the chat has no git folder. The status
 * line under the message box says the same count and opens the sheet.
 *
 * A sync is a plain merge, tried first without touching the copy. When it would conflict nothing
 * has moved: the files are named here, with one button that asks the agent, in the conversation,
 * to merge the base in and resolve them (`onAsk` sends the message and closes the sheet).
 */
export function FolderSync({
  sessionId,
  busy,
  agentName = "the agent",
  onAsk = null,
}: {
  sessionId: string | null;
  busy: boolean;
  agentName?: string;
  /** Send this message into the conversation. Null: not from here. */
  onAsk?: ((text: string) => void) | null;
}) {
  const invalidate = useInvalidateSpace();
  const { toast } = useToast();
  const fresh = useSessionFreshness(sessionId);
  /** The files the last sync of each folder said would conflict. */
  const [conflicts, setConflicts] = useState<Record<string, string[]>>({});
  const sync = useMutation({
    mutationFn: (f: FolderFreshness) => syncSession(sessionId!, f.workspaceId),
    onSuccess: (r, f) => {
      const files = r.status === "conflicts" ? (r.conflicts ?? []) : [];
      setConflicts((c) => ({ ...c, [f.workspaceId]: files }));
      void invalidate("sessions", sessionId ?? "", "freshness");
      // Said in the sheet, with the way out beside it: no toast on top of that.
      if (files.length > 0 && !r.fetchError) return;
      const words = syncWords(f.name, r);
      toast({
        title: words.title,
        ...(words.description ? { description: words.description } : {}),
        variant: words.ok ? "success" : "info",
      });
    },
    onError: (err) => toast({ title: errorMessage(err, "Couldn't sync. Try again."), variant: "danger" }),
  });
  const behind = (fresh.data?.items ?? []).filter((f) => (f.behind ?? 0) > 0);
  if (!sessionId || behind.length === 0) return null;
  return (
    <div className="folder-sync" role="status" data-testid="folder-sync">
      {behind.map((f) => {
        const files = conflicts[f.workspaceId] ?? [];
        return (
          <div key={f.workspaceId} className="folder-sync__folder">
            <div className="folder-sync__row">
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
            {files.length > 0 ? (
              <div className="folder-sync__row folder-sync__conflicts" data-testid="sync-conflicts">
                <span className="folder-sync__words">{conflictWords(f, files)}</span>
                {onAsk ? (
                  <Button
                    size="sm"
                    variant="sky"
                    disabled={busy}
                    title={busy ? "Wait until the agent is done." : undefined}
                    onClick={() => onAsk(resolveMessage(f, files))}
                  >
                    {resolveLabel(agentName)}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}
      <p className="sheet-note">{SYNC_NOTE}</p>
    </div>
  );
}
