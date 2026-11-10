/**
 * What you were typing, kept per thread on this device, so switching chats or reloading never
 * loses it. Text only: an attached picture is uploaded when picked and not kept across reloads.
 */
const PREFIX = "polvo.draft.";
const key = (threadId: string) => `${PREFIX}${threadId}`;

export function readDraft(threadId: string): string {
  try {
    return localStorage.getItem(key(threadId)) ?? "";
  } catch {
    return "";
  }
}

/** Empty or blank text removes the draft. */
export function writeDraft(threadId: string, text: string): void {
  try {
    if (text.trim() === "") localStorage.removeItem(key(threadId));
    else localStorage.setItem(key(threadId), text);
  } catch {
    /* storage unavailable: the draft lives only in memory */
  }
}

export const clearDraft = (threadId: string): void => writeDraft(threadId, "");
