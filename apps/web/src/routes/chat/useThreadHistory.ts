import { useCallback, useEffect, useRef, useState } from "react";

import {
  getThreadTranscript,
  useInvalidateSpace,
  useListedThread,
  useThreadTranscript,
  type Thread,
} from "../../api";
import { mergeOlder, mergeTail, type History } from "./history";

/**
 * What changes on a chat when a turn starts or ends in it: its state, its last message, its
 * activity time. The same chat read from the list and from its page has the same stamp.
 */
const stampOf = (t: Thread): string =>
  `${t.state}|${t.updatedAt}|${t.lastMessage?.at ?? ""}|${t.clearedAt ?? ""}`;

/** `a` was read before something `b` already holds happened. */
const olderThan = (a: Thread, b: Thread): boolean =>
  Date.parse(a.updatedAt) < Date.parse(b.updatedAt);

export interface ThreadHistory {
  /** The newest page as the server sent it: thread, run in flight, session, approvals. */
  tail: ReturnType<typeof useThreadTranscript>;
  /** Everything read so far, oldest first. Null until the newest page is in. */
  history: History | null;
  /** There are earlier messages not read yet. */
  hasOlder: boolean;
  loadingOlder: boolean;
  /**
   * The newest page could not be read the last time it was asked for: what is on screen may be
   * behind. It is asked for again at each reading of the chat list.
   */
  behind: boolean;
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

  // A turn this screen did not start (a child's report waking the lead, a routine, a message from
  // another tab or a channel): the chat list, read every few seconds, shows the chat moved before
  // this page does. The page is read again then, once per move; while it cannot be read, at every
  // reading of the list.
  const { thread: listed, readAt: listedAt } = useListedThread(threadId);
  const listedStamp = listed ? stampOf(listed) : null;
  const heldStamp = page ? stampOf(page.thread) : null;
  const behind = tail.isRefetchError;
  const listedNewer = listed && page ? !olderThan(listed, page.thread) : false;
  const askedFor = useRef<string | null>(null);
  const { refetch } = tail;
  useEffect(() => {
    if (listedStamp === null || heldStamp === null || !listedNewer) return;
    const moved = listedStamp !== heldStamp && listedStamp !== askedFor.current;
    if (!moved && !behind) return;
    askedFor.current = listedStamp;
    void refetch();
    // `listedAt`: every reading of the list, so a page that failed is asked for again.
  }, [listedStamp, heldStamp, listedNewer, behind, refetch, listedAt]);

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
    behind,
    hasOlder: Boolean(history?.prevCursor),
    loadingOlder,
    olderFailed,
    loadOlder,
  };
}
