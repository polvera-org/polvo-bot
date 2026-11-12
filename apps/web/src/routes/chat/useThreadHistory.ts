import { useCallback, useEffect, useRef, useState } from "react";

import { getThreadTranscript, useInvalidateSpace, useThreadTranscript } from "../../api";
import { mergeOlder, mergeTail, type History } from "./history";

export interface ThreadHistory {
  /** The newest page as the server sent it: thread, run in flight, session, approvals. */
  tail: ReturnType<typeof useThreadTranscript>;
  /** Everything read so far, oldest first. Null until the newest page is in. */
  history: History | null;
  /** There are earlier messages not read yet. */
  hasOlder: boolean;
  loadingOlder: boolean;
  /** The last attempt to read earlier messages failed. */
  olderFailed: boolean;
  loadOlder: () => void;
}

/**
 * A thread's scroll, read newest page first. The newest page comes from the query cache (so a
 * thread you were just in opens at once) and is refetched whenever something happens; earlier
 * pages are fetched when the owner scrolls up, and kept for as long as the screen is open.
 */
export function useThreadHistory(threadId: string): ThreadHistory {
  const tail = useThreadTranscript(threadId);
  const [held, setHeld] = useState<History | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderFailed, setOlderFailed] = useState(false);
  const busy = useRef(false);

  // Each new newest page is folded into what is held, during render, so it shows at once.
  const page = tail.data;
  const [merged, setMerged] = useState<typeof page>(undefined);
  if (page && page !== merged) {
    setMerged(page);
    setHeld(mergeTail(held, page));
  }
  const history = held;

  // News about a lead's children came in (a report, a decision, a pull request): its children
  // and the review queue (the dock's count) are read again now, not at their next poll.
  const invalidate = useInvalidateSpace();
  // `undefined`: no page yet. The first page's note is not news: what it says is already read.
  const newestNote = page
    ? (page.items.findLast((i) => i.kind === "child_note")?.id ?? null)
    : undefined;
  const seenNote = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (newestNote === undefined || newestNote === seenNote.current) return;
    const first = seenNote.current === undefined;
    seenNote.current = newestNote;
    if (first || newestNote === null) return;
    void invalidate("children");
    void invalidate("review");
  }, [newestNote, invalidate]);
  const cursor = history?.prevCursor ?? null;

  const loadOlder = useCallback(() => {
    if (!cursor || busy.current) return;
    busy.current = true;
    setLoadingOlder(true);
    getThreadTranscript(threadId, { before: cursor })
      .then(
        (older) => {
          setHeld((h) => (h ? mergeOlder(h, older) : h));
          setOlderFailed(false);
        },
        () => setOlderFailed(true),
      )
      .finally(() => {
        busy.current = false;
        setLoadingOlder(false);
      });
  }, [threadId, cursor]);

  return {
    tail,
    history,
    hasOlder: Boolean(history?.prevCursor),
    loadingOlder,
    olderFailed,
    loadOlder,
  };
}
